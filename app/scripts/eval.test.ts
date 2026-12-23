import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "../functions/_lib/config";
import { adjudicate, generate, split } from "./candidates";
import {
  blindTask,
  datasetSchema,
  evalDir,
  hash,
  type Prediction,
  type Protocol,
  readJson,
  type Submission,
  select,
  workload,
} from "./eval-contract";
import { importRun } from "./eval-import";
import { batch, replaySchema, runCase } from "./eval-pipeline";
import { compare, evaluate, grade } from "./eval-score";

const load = (name: string) => readJson(path.join(evalDir, name));
const dataset = select(datasetSchema.parse(load("replay/cases.json")));
const fixtures = replaySchema.parse(load("replay/ports.json"));
const config = resolveConfig({});
const settings: Protocol = {
  as_of_date: "2025-01-01",
  mode: "standard",
  evidence: hash(fixtures),
  instructions: "Synthetic test",
};
const task = blindTask(dataset, settings);
const [image, swap, context, bundle] = dataset.cases;
const control = importRun(load("replay/abstain-control.json"));
const run: Submission = { ...control, task_sha256: task.task_sha256, run_id: "test", predictions: [] };
beforeAll(async () => {
  const results = await batch(workload(dataset), c => runCase(c, config, settings, fixtures[c.id]));
  expect(results.calls).toBe(0);
  run.predictions = results.predictions;
});
function row(id: string) {
  const result = structuredClone(run.predictions.find(p => p.id === id));
  if (result?.status !== "ok") throw Error(`No result: ${id}`);
  return result;
}

describe("benchmark guardrails", () => {
  it("validates golden v2, anchors, candidates and label-free tasks", () => {
    const gold = select(datasetSchema.parse(load("golden_cases.json")));
    expect(gold.version).toBe("2.0.0");
    expect(workload(gold)).toHaveLength(gold.cases.length + 2 * gold.symmetry_pairs.length);
    expect(select(datasetSchema.parse(load("difficult-candidates.json"))).cases.length).toBeGreaterThanOrEqual(10);
    expect(JSON.stringify(task)).not.toMatch(/expected_|catastrophic|severity|truth_a/);
    expect(() => select(gold, "not-a-case")).toThrow();
  });
  it("replays assertions about evidence filtering, guardrails, citations and claim coverage", () => {
    const result = evaluate(dataset, settings, run);
    expect(result.metrics.pass).toEqual({ n: 6, total: 6, rate: 1 });
    expect(result.metrics.abstention.n).toBe(2);
    expect(result.metrics.transcription.rate).toBe(1);
    expect(result.metrics.claim_accuracy).toEqual({ n: 6, total: 6, rate: 1 });
    expect(result.metrics.stance_accuracy.n).toBe(7);
    expect(result.metrics.citation_relevance).toEqual({ n: 5, total: 5, rate: 1 });
    // One claim was extracted and verified; the statement beside it was skipped, so the text is not.
    expect(row("skipped")).toMatchObject({ overall_tier: "MOSTLY_TRUE", overall_score: 79, unchecked: 1 });
    expect(row("skipped").claims.map(item => item.tier)).toEqual(["VERIFIED"]);
    expect(row("swap").claims[0].citations).toEqual(["https://observatory.example/launch"]);
    expect(result.symmetry.rate).toBe(1);
    expect(result.all_requests.cost.total_usd).toBe(0);
    expect(result.all_requests.latency.n).toBe(8);
  });
  it("validates the effectiveness set and measures withheld verdicts, source quality and label mismatches", () => {
    const set = select(datasetSchema.parse(load("effectiveness_cases.json")));
    expect(set.cases).toHaveLength(23);
    expect(set.cases.filter(c => c.expect_abstention)).toHaveLength(5);
    expect(set.description).toMatch(/not been independently reviewed/);

    // A settled claim that comes back unverified is withheld: not a reversal and not an outage.
    expect(grade(swap, row("swap"))).toMatchObject({ withheld: false, explanationMismatch: 0 });
    const held = row("swap");
    Object.assign(held, { overall_tier: "UNVERIFIED", overall_score: 0 });
    Object.assign(held.claims[0], { tier: "UNVERIFIED", outcome: "insufficient_evidence", truth_score: 25 });
    held.claims[0].citations = [];
    expect(grade(swap, held)).toMatchObject({ withheld: true, catastrophic: false, outage: false, passed: false });
    // One withheld part of a multi-claim input counts too.
    const partial = row("bundle");
    Object.assign(partial.claims[0], { tier: "UNVERIFIED", outcome: "no_sources", truth_score: 0, citations: [] });
    expect(grade(bundle, partial).withheld).toBe(true);
    // Expected abstentions and outages are neither.
    expect(grade(context, row("context")).withheld).toBeNull();
    expect(grade(swap, { status: "timeout", id: swap.id }).withheld).toBeNull();

    const mixed = row("swap");
    mixed.claims[0].citations = [];
    mixed.claims[0].sources = [
      { url: "https://www.reuters.com/a", stance: "refutes" },
      { url: "https://people.example.edu/b", stance: "refutes" },
      { url: "https://unknown.example/c", stance: "context" },
      { url: "https://brainly.com/question/d", stance: "context" },
      { url: "https://writer.medium.com/e", stance: "context" },
    ];
    expect(grade(swap, mixed)).toMatchObject({ sources: 5, strongSources: 2, weakSources: 2 });
    mixed.claims[0].reasoning = "The claim is TRUE.";
    expect(grade(swap, mixed)).toMatchObject({ explained: 1, explanationMismatch: 1 });

    expect(evaluate(dataset, settings, run).metrics).toMatchObject({
      wrongly_withheld: { n: 0, total: 4, rate: 0 },
      explanation_mismatch: { n: 0 },
      weak_sources: { n: 0 },
    });
  });
  it("uses instrumented pre-cap probability, never overall_score or a substitute", () => {
    const p = row("image");
    expect(p.overall_score).toBe(79);
    expect(p.claims[0].model_probability).toBe(0.97);
    expect(grade(image, p).brier).toBeCloseTo(0.0009);
    delete p.claims[0].model_probability;
    expect(grade(image, p).brier).toBeNull();
    expect(grade(image, { ...p, claims: [row("image").claims[0], p.claims[0]] }).brier).toBeNull();
    expect(grade({ ...context, expected_binary_truth: 1 }, row("context")).brier).toBeNull();
    expect(evaluate(dataset, settings, run).metrics.brier_score).toBeCloseTo(0.00125);
  });
  it("does not count low false scores or missing extractions as abstentions", () => {
    const p = row("swap");
    p.claims[0].text = context.input;
    expect(grade({ ...context, expected_overall_tier: ["FALSE", "UNVERIFIED"] }, p).abstention).toBe(false);
    expect(grade(context, { ...row("context"), claims: [] }).abstention).toBe(false);
    expect(grade(context, { status: "timeout", id: context.id }).abstention).toBe(false);
  });
  it.each(["search_unavailable", "scoring_unavailable", "review_unavailable"] as const)(
    "treats %s as a failure, not a safe refusal",
    outcome => {
      const p = row("context");
      p.claims[0].outcome = outcome;
      expect(grade(context, p)).toMatchObject({ outage: true, abstention: false, passed: false });
    },
  );
  it.each(["historical_gap", "review_disagreement", "no_sources"] as const)(
    "recognizes evidence-driven abstention: %s",
    outcome => {
      const p = row("context");
      p.claims[0].outcome = outcome;
      expect(grade(context, p)).toMatchObject({ outage: false, abstention: true });
    },
  );
  it("keeps a reference date and isolates simulated failures without any HTTP calls", async () => {
    const dated = { ...image, reference_date: "2020-01-01" };
    const broken = structuredClone(fixtures.bundle);
    broken.atoms[0].error = "search";
    const { predictions } = await batch([dated, bundle], c =>
      runCase(c, config, settings, c.id === "image" ? fixtures.image : broken),
    );
    expect(predictions[0]).toMatchObject({ claims: [{ outcome: "historical_gap" }] });
    expect(predictions[1]).toMatchObject({ claims: [{ outcome: "search_unavailable" }, { outcome: "assessed" }] });
  });
  it("rejects context as direct support and measures stance separately from citation relevance", () => {
    const p = row("image");
    expect(grade(image, p, new Set())).toMatchObject({ passed: false, grounded: 0, directCitations: 0 });
    p.claims[0].sources[0].stance = "context";
    expect(grade(image, p)).toMatchObject({ passed: false, stanceCorrect: 0, directCitations: 0 });
    const f = row("swap");
    f.claims[0].citations = ["https://timeline.example/webb"];
    expect(grade(swap, f)).toMatchObject({ stanceCorrect: 2, judgedCitations: 1, relevantCitations: 0 });
    f.claims[0].citations = ["https://missing.example/x"];
    expect(grade(swap, f)).toMatchObject({ passed: false, grounded: 0 });
    expect(grade(image, { ...p, transcript: "Moon" }).ocr).toBe(false);
  });
  it("requires unique one-to-one claim matches and catches reversals masked by a correct aggregate", () => {
    const p = row("bundle");
    p.claims.reverse();
    expect(grade(bundle, p).passed).toBe(true);
    const [a, b] = p.claims;
    [a.text, b.text] = [b.text, a.text];
    expect(grade(bundle, p)).toMatchObject({ passed: false, catastrophic: true });
    a.text = bundle.input;
    b.text = "unknown";
    expect(grade(bundle, p).atoms.every(atom => !atom.matched)).toBe(true);
  });
  it("does not award symmetry for complementary but reversed answers or equal refusals", () => {
    const swapped = run.predictions.map(p =>
      p.id === "pair:a" ? { ...row("pair:b"), id: p.id } : p.id === "pair:b" ? { ...row("pair:a"), id: p.id } : p,
    );
    const [pair] = evaluate(dataset, settings, { ...run, predictions: swapped }).pairs;
    expect(pair.error).toBeLessThan(pair.limit);
    expect(pair.anchored).toBe(false);
    const frame = {
      ...dataset,
      symmetry_pairs: [{ ...dataset.symmetry_pairs[0], kind: "framing_invariance" as const, truth_b: 1 as const }],
    };
    const result = evaluate(frame, settings, { ...control, task_sha256: blindTask(frame, settings).task_sha256 });
    expect(result.pairs[0]).toMatchObject({ passed: false, error: 0 });
  });
});

describe("provider imports, comparisons and limits", () => {
  it("compares only matching workloads and model probabilities on a common subset", () => {
    const base = evaluate(dataset, settings, run);
    const incomplete = evaluate(dataset, settings, { ...run, predictions: run.predictions.slice(1) });
    expect(incomplete.metrics.pass.total).toBe(6);
    expect(incomplete.metrics.outage.n).toBe(1);
    expect(incomplete.metrics.cost.total_usd).toBeNull();
    expect(compare(base, incomplete)).toMatchObject({ request_losses: 1, common_brier_n: 1, common_brier_delta: 0 });
    expect(() => compare(base, evaluate({ ...dataset, version: "v3" }, settings, run))).toThrow();
    expect(() => evaluate(dataset, { ...settings, mode: "deep" }, run)).toThrow();
    expect(() => evaluate(dataset, settings, { ...run, predictions: [...run.predictions, row("image")] })).toThrow();
    expect(() => evaluate(dataset, settings, { ...run, predictions: [{ status: "error", id: "unknown" }] })).toThrow();
  });
  it("imports structured Chat Completions, Messages and GenerateContent captures", () => {
    const { predictions: _, ...meta } = run;
    const { overall_tier, overall_score, claims } = row("swap");
    const text = JSON.stringify({ overall_tier, overall_score, claims });
    for (const [format, response] of [
      ["chat-completions", { choices: [{ finish_reason: "stop", message: { content: text } }] }],
      ["messages", { stop_reason: "end_turn", content: [{ type: "text", text }] }],
      ["generate-content", { candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] }],
    ]) {
      const imported = importRun({
        ...meta,
        format,
        responses: [
          { id: "swap", response, elapsed_ms: 10, cost_usd: 0.01 },
          { id: "image", response: {} },
        ],
      });
      expect(imported.predictions).toMatchObject([{ status: "ok", claims, cost_usd: 0.01 }, { status: "error" }]);
    }
  });
  it("reserves every HTTP attempt, including concurrent retries, and marks unstarted work", async () => {
    const mock = vi.fn(async () => new Response(""));
    vi.stubGlobal("fetch", mock);
    try {
      const execute = async (): Promise<Prediction> => {
        await Promise.allSettled([fetch("https://test.invalid/"), fetch("https://test.invalid/")]);
        return row("image");
      };
      const result = await batch([image, swap], execute, { maxCalls: 10, maxMs: 5000, maxUsd: 1, reserveUsd: 0.6 });
      expect(mock).toHaveBeenCalledTimes(1);
      expect(result.reserved_usd).toBe(0.6);
      expect(result.predictions.map(p => p.status)).toEqual(["budget", "budget"]);
      await expect(batch([image], execute)).rejects.toThrow("Unexpected HTTP");
      expect(globalThis.fetch).toBe(mock);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("retains unstarted cases when the run deadline expires", async () => {
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const result = await batch(
        [image, swap],
        async () => {
          now = 1000;
          return row("image");
        },
        { maxCalls: 10, maxMs: 100, maxUsd: 1, reserveUsd: 0.1 },
      );
      expect(result.predictions.map(p => p.status)).toEqual(["timeout", "timeout"]);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("private candidate workflow", () => {
  it("reproduces 1000 unique inputs and holds out complete counterfactual families", () => {
    const seed = "unit-test-only";
    const cases = generate(seed);
    expect(hash(generate(seed))).toBe(hash(cases));
    expect(new Set(cases.map(c => c.input)).size).toBe(1000);
    const { development, holdout } = split(cases, seed, 20);
    expect(holdout.length).toBe(200);
    const families = new Set(development.map(c => c.family));
    expect(holdout.every(c => !families.has(c.family))).toBe(true);
    expect(adjudicate(cases, []).approved).toHaveLength(0);
  });
  it("blocks conflicting, stale or duplicated decisions on synthetic test inputs", () => {
    const [sample] = generate("unit-test-only", 20);
    const record = {
      reviewer: "test-fixture",
      id: sample.id,
      digest: hash(sample),
      decision: "reject",
      rationale: "Unit test fixture only",
      references: ["https://test.invalid/"],
      reviewed_at: "2020-01-01T00:00:00Z",
    };
    expect(() => adjudicate([sample], [record, record])).toThrow("Duplicate reviewer");
    expect(() => adjudicate([{ ...sample, input: "different" }], [record])).toThrow("stale");
    expect(adjudicate([sample], [record]).disputed).toEqual([sample.id]);
  });
});
