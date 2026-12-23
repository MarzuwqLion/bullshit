import { z } from "zod";
import type { PipelineConfig } from "../functions/_lib/config";
import { extractFromImage, extractFromText } from "../functions/_lib/ingestion";
import { JevClient } from "../functions/_lib/jevClient";
import type { ProbabilisticScorerPort, VisionTranscriberPort } from "../functions/_lib/ports";
import { EvidenceItemSchema, VerificationOptionsSchema } from "../functions/_lib/schemas";
import { type PipelineDependencies, runVerificationPipeline } from "../functions/_lib/workflow";
import { type Case, type Prediction, type Protocol, prediction, probability, text } from "./eval-contract";

const replayAtom = z
  .object({
    text,
    checkability: probability.default(1),
    // A statement in the input that the replayed atomizer returns no claim for.
    skipped: z.boolean().default(false),
    evidence: z
      .array(
        EvidenceItemSchema.extend({
          stance: z.enum(["supports", "refutes", "context", "irrelevant"]),
        }),
      )
      .default([]),
    probability: probability.optional(),
    sufficiency: probability.optional(),
    cite: z.array(text).default([]),
    error: z.enum(["search", "scoring"]).optional(),
  })
  .strict();
export const replaySchema = z.record(
  z
    .object({
      transcript: text.optional(),
      atoms: z.array(replayAtom),
    })
    .strict(),
);
export type Replay = z.infer<typeof replaySchema>;

export function replayPorts(fixture: Replay[string]): PipelineDependencies & { vision: VisionTranscriberPort } {
  const find = (q: string) => {
    const atom = fixture.atoms.find(a => a.text === q);
    if (!atom) throw Error("Unexpected replay query");
    return atom;
  };
  return {
    vision: {
      async transcribeImage() {
        return fixture.transcript ?? "";
      },
    },
    atomizer: {
      async atomizeClaims() {
        return { claims: fixture.atoms.filter(a => !a.skipped).map(a => a.text) };
      },
    },
    retriever: {
      async search(q) {
        // Pages adds date and search-strategy suffixes. Match only one complete
        // atom, never accidentally borrowing evidence from a sibling claim.
        const matches = fixture.atoms.filter(a => q === a.text || q.startsWith(`${a.text} `));
        if (matches.length !== 1) throw Error("Ambiguous replay query");
        const [atom] = matches;
        if (atom.error === "search") throw Error("Simulated search failure");
        return atom.evidence.map(({ stance: _, ...s }) => s);
      },
    },
    scorer: {
      async scoreCheckability(claims) {
        return Object.fromEntries(claims.map((q, i) => [i, find(q).checkability]));
      },
      async evaluateClaim(q, evidence) {
        const atom = find(q);
        const { probability: p, sufficiency: s } = atom;
        if (atom.error === "scoring" || p === undefined || s === undefined) throw Error("No replay forecast");
        return {
          claim_truth: p,
          raw_claim_truth: p,
          evidence_sufficiency: s,
          raw_evidence_sufficiency: s,
          source_stances: Object.fromEntries(
            evidence.map(({ url }, i) => {
              const choice = atom.evidence.find(item => item.url === url)?.stance;
              if (!choice) throw Error("Unexpected replay URL");
              return [i, { choice, confidence: 1, probabilities: { [choice]: 1 } }];
            }),
          ),
        };
      },
    },
    explainer: {
      async generateExplanation(q) {
        return { reasoning: "Replayed explanation.", cited_urls: find(q).cite };
      },
    },
  };
}

export async function runCase(
  c: Case,
  config: PipelineConfig,
  settings: Protocol,
  fixture?: Replay[string],
): Promise<Prediction> {
  const ports = fixture && replayPorts(fixture);
  const options = VerificationOptionsSchema.parse({ mode: settings.mode, reference_date: c.reference_date });
  const [header, encoded] = c.input.split(",", 2);
  const input =
    c.input_type === "text"
      ? extractFromText(c.input)
      : await extractFromImage(Buffer.from(encoded, "base64"), header.slice(5, -7), config, ports?.vision);
  const delegate = ports?.scorer ?? new JevClient(config);
  const forecasts: { text: string; probability: number }[] = [];
  const scorer: ProbabilisticScorerPort = {
    scoreCheckability: claims => delegate.scoreCheckability(claims),
    async evaluateClaim(...args) {
      const assessment = await delegate.evaluateClaim(...args);
      forecasts.push({ text: args[0], probability: assessment.claim_truth });
      return assessment;
    },
  };
  const { report } = await runVerificationPipeline(
    input,
    config,
    { ...ports, asOfDate: settings.as_of_date, scorer },
    options,
  );
  if (report.mode !== options.mode || report.reference_date !== options.reference_date) {
    throw Error("Requested investigation options were not honored");
  }
  return prediction.parse({
    status: "ok",
    id: c.id,
    overall_score: report.overall_score,
    overall_tier: report.overall_tier,
    unchecked: report.unchecked_statements.length,
    transcript: c.input_type === "screenshot" ? report.extracted_text : undefined,
    claims: report.claims.map(a => ({
      text: a.text,
      tier: a.tier,
      truth_score: a.truth_score,
      outcome: a.outcome,
      reasoning: a.reasoning,
      investigation: a.investigation,
      // A second pass rescores the same claim; the last forecast is the one behind the verdict.
      model_probability:
        forecasts.length > 0 && forecasts.every(f => f.text === a.text) ? forecasts.at(-1)!.probability : undefined,
      sources: a.sources.map(({ url, stance }) => ({ url, stance })),
      citations: a.citations,
    })),
  });
}

// Applied only by the sequential CLI, at the HTTP boundary so retries and concurrent
// subqueries reserve budget too. An estimate cannot guarantee the provider's invoice.
export interface Limits {
  maxCalls: number;
  maxMs: number;
  maxUsd: number;
  reserveUsd: number;
}
export async function batch(cases: Case[], run: (c: Case) => Promise<Prediction>, limits?: Limits) {
  const original = globalThis.fetch;
  const started = performance.now();
  const remaining = () => (limits ? Math.floor(limits.maxMs - (performance.now() - started)) : Infinity);
  let calls = 0;
  let blocked = false;
  const exhausted = () =>
    limits && (calls >= limits.maxCalls || (calls + 1) * limits.reserveUsd > limits.maxUsd + Number.EPSILON);
  const predictions: Prediction[] = [];
  globalThis.fetch = async (input, init) => {
    const ms = remaining();
    if (!limits || exhausted() || ms <= 0) {
      blocked = true;
      throw Error("Request denied by evaluation budget");
    }
    calls++;
    const signal = AbortSignal.timeout(ms);
    return original(input, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
  };
  try {
    for (const c of cases) {
      if (remaining() <= 0 || exhausted() || blocked) {
        predictions.push({ id: c.id, status: remaining() <= 0 ? "timeout" : "budget" });
        continue;
      }
      const start = performance.now();
      let result: Prediction;
      try {
        result = await run(c);
      } catch (err) {
        if (!limits) throw err;
        result = { id: c.id, status: "error" };
      }
      if (remaining() <= 0 || blocked) {
        result = { id: c.id, status: remaining() <= 0 ? "timeout" : "budget" };
      }
      predictions.push({
        ...result,
        elapsed_ms: Math.round(performance.now() - start),
        cost_usd: limits ? undefined : 0,
      });
    }
  } finally {
    globalThis.fetch = original;
  }
  if (blocked && !limits) throw Error("Unexpected HTTP attempt during replay");
  return { predictions, calls, reserved_usd: calls * (limits?.reserveUsd ?? 0) };
}
