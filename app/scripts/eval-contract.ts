import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  InvestigationDetailsSchema,
  InvestigationModeSchema,
  SourceStanceSchema,
  VerdictTierSchema,
} from "../functions/_lib/schemas";

export const evalDir = fileURLToPath(new URL("../../evals/", import.meta.url));
export const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, "utf8"));
export const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function saveJson(file: string, value: unknown, replace = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, {
    flag: replace ? "w" : "wx",
    mode: 0o600,
  });
}

export const text = z.string().trim().min(1);
export const date = z.string().date();
export const url = text.url().regex(/^https?:\/\//i);
export const probability = z.number().min(0).max(1);
const count = z.number().int().nonnegative();
const score = count.max(100);
const tiers = z.array(VerdictTierSchema).min(1);
const id = text.regex(/^[a-zA-Z0-9_.:-]+$/);
const binary = z.union([z.literal(0), z.literal(1)]);
const label = z
  .object({
    // All markers must match the same atom, independent of its position in the report.
    markers: z.array(text).min(1),
    tiers,
    sources: z
      .array(
        z
          .object({
            url,
            stance: SourceStanceSchema.or(z.literal("irrelevant")),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();

export const caseSchema = z
  .object({
    id,
    category: text,
    family: text.optional(),
    input_type: z.enum(["text", "screenshot"]),
    input: text,
    expected_transcript: text.optional(),
    reference_date: date.optional(),
    expected_overall_tier: tiers,
    catastrophic_if_tier: z.array(VerdictTierSchema).default([]),
    expected_binary_truth: binary.optional(),
    expected_min_claims: count.optional(),
    expected_max_claims: count.optional(),
    expected_max_score: score.optional(),
    expect_abstention: z.boolean().default(false),
    expected_claims: z.array(label).default([]),
    severity: z.enum(["standard", "high", "critical"]).default("standard"),
  })
  .strict()
  .superRefine((c, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (
      c.input_type === "screenshot" &&
      (!c.expected_transcript || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(c.input))
    ) {
      issue("Screenshots require an image data URI and expected_transcript");
    }
    if (
      c.expect_abstention &&
      (!c.expected_overall_tier.includes("UNVERIFIED") || c.expected_binary_truth !== undefined)
    )
      issue("Invalid abstention target");
    if (c.expected_overall_tier.some(t => c.catastrophic_if_tier.includes(t))) issue("Conflicting tiers");
    if (Math.max(c.expected_min_claims ?? 0, c.expected_claims.length) > (c.expected_max_claims ?? Infinity)) {
      issue("Impossible claim count");
    }
    for (const l of c.expected_claims) {
      if (new Set(l.sources.map(s => s.url)).size !== l.sources.length) issue("Duplicate source label");
    }
  });
export type Case = z.infer<typeof caseSchema>;

const pair = z
  .object({
    id,
    kind: z.enum(["polarity", "framing_invariance"]),
    input_a: text,
    input_b: text,
    truth_a: binary,
    truth_b: binary,
    max_sum_error: probability.default(0.25),
    max_score_delta: score.default(20),
  })
  .strict()
  .refine(p => (p.kind === "polarity") === (p.truth_a !== p.truth_b), "Conflicting anchors");
export const datasetSchema = z
  .object({
    version: text,
    description: text.optional(),
    cases: z.array(caseSchema),
    symmetry_pairs: z.array(pair).default([]),
  })
  .strict();
export type Dataset = z.infer<typeof datasetSchema>;

export function select(dataset: Dataset, filter?: string, limit?: number, symmetry = false): Dataset {
  const cases = symmetry ? [] : dataset.cases.filter(c => !filter || [c.id, c.category].includes(filter));
  const pairs =
    symmetry || (!filter && !limit)
      ? dataset.symmetry_pairs.filter(p => !filter || [p.id, p.kind].includes(filter))
      : [];
  const selected = { ...dataset, cases: cases.slice(0, limit), symmetry_pairs: pairs.slice(0, limit) };
  const ids = [...workload(selected).map(c => c.id), ...selected.symmetry_pairs.map(p => p.id)];
  if (!ids.length || new Set(ids).size !== ids.length) throw Error("Empty selection or duplicate IDs");
  return selected;
}

export function workload(dataset: Dataset): Case[] {
  return [
    ...dataset.cases,
    ...dataset.symmetry_pairs.flatMap(p =>
      (["a", "b"] as const).map(side =>
        caseSchema.parse({
          id: `${p.id}:${side}`,
          category: p.kind,
          input_type: "text",
          input: p[`input_${side}`],
          expected_min_claims: 1,
          expected_max_claims: 1,
          expected_overall_tier: p[`truth_${side}`] ? ["VERIFIED", "MOSTLY_TRUE"] : ["FALSE", "MISLEADING"],
        }),
      ),
    ),
  ];
}

const outcome = z.enum([
  "assessed",
  "no_sources",
  "insufficient_evidence",
  "search_unavailable",
  "scoring_unavailable",
  "review_disagreement",
  "review_unavailable",
  "historical_gap",
]);
const claim = z
  .object({
    text,
    tier: VerdictTierSchema,
    truth_score: score,
    outcome,
    // Only an explicitly instrumented model forecast, never report.truth_probability.
    model_probability: probability.optional(),
    investigation: InvestigationDetailsSchema.optional(),
    sources: z.array(z.object({ url, stance: SourceStanceSchema }).strict()),
    citations: z.array(url),
    reasoning: text.optional(),
  })
  .strict()
  .refine(
    c =>
      new Set(c.sources.map(s => s.url)).size === c.sources.length && new Set(c.citations).size === c.citations.length,
    "Duplicate URL in claim",
  );
export type Claim = z.infer<typeof claim>;
const timing = { id, elapsed_ms: count.optional(), cost_usd: z.number().finite().nonnegative().optional() };
export const prediction = z.discriminatedUnion("status", [
  z
    .object({
      ...timing,
      status: z.literal("ok"),
      overall_tier: VerdictTierSchema,
      overall_score: score,
      claims: z.array(claim),
      // Factual statements the system reported as not checked. Other systems leave it out.
      unchecked: count.optional(),
      transcript: text.optional(),
    })
    .strict(),
  z.object({ ...timing, status: z.enum(["error", "timeout", "budget", "missing"]) }).strict(),
]);
export type Prediction = z.infer<typeof prediction>;
export const protocol = z
  .object({
    as_of_date: date,
    mode: InvestigationModeSchema,
    evidence: text,
    instructions: text,
  })
  .strict();
export type Protocol = z.infer<typeof protocol>;
export function blindTask(dataset: Dataset, settings: Protocol) {
  const cases = workload(dataset).map(c => ({
    id: c.id,
    input_type: c.input_type,
    input: c.input,
    reference_date: c.reference_date,
  }));
  const payload = { version: "task-1", protocol: settings, cases };
  return { ...payload, task_sha256: hash(payload) };
}
export const submission = z
  .object({
    task_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    provider: text,
    model: text,
    run_id: text,
    recorded_at: z.string().datetime(),
    // Reproducibility metadata: model revision, prompt/adapter version, decoding, tool settings.
    settings: z.record(z.union([text, z.boolean(), z.number().finite()])).refine(s => Object.keys(s).length > 0),
    predictions: z.array(prediction),
  })
  .strict();
export type Submission = z.infer<typeof submission>;
