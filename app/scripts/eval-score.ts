import { extractDomain, isBlockedDomain, sourceTier } from "../functions/_lib/domainPolicy";
import { contradictsTier, scoreToTier } from "../functions/_lib/verdicts";
import {
  blindTask,
  type Case,
  type Claim,
  type Dataset,
  hash,
  type Prediction,
  type Protocol,
  type Submission,
  workload,
} from "./eval-contract";

const normalize = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
const transcript = (s?: string) => s?.trim().replace(/\s+/g, " ");
const outages = new Set(["search_unavailable", "scoring_unavailable", "review_unavailable"]);
const weight = { standard: 1, high: 3, critical: 5 };
const strong = (url: string) => ["reference", "established"].includes(sourceTier(extractDomain(url)));
const weak = (url: string) => isBlockedDomain(extractDomain(url)) || sourceTier(extractDomain(url)) === "low";
function direction(tier: Claim["tier"]) {
  if (tier === "VERIFIED" || tier === "MOSTLY_TRUE") return "supports";
  if (tier === "FALSE" || tier === "MISLEADING") return "refutes";
  return null;
}
function direct(c: Claim, stance: string) {
  return direction(c.tier) ? stance === direction(c.tier) : stance === "supports" || stance === "refutes";
}
function assessed(c: Claim) {
  return c.outcome === "assessed" && c.tier === scoreToTier(c.truth_score);
}
function abstained(c: Claim) {
  return c.tier === "UNVERIFIED" && !outages.has(c.outcome) && c.outcome !== "assessed";
}

export function grade(c: Case, result: Prediction, evidencePool?: ReadonlySet<string>) {
  const failures: string[] = [];
  const warnings: string[] = [];
  const report = result.status === "ok" ? result : undefined;
  const claims = report?.claims ?? [];
  const outage =
    !report ||
    claims.some(
      a =>
        outages.has(a.outcome) ||
        a.investigation?.review === "unavailable" ||
        (a.investigation &&
          a.investigation.searches_attempted > 0 &&
          a.investigation.searches_failed === a.investigation.searches_attempted),
    );
  const tier = report?.overall_tier;
  const score = report?.overall_score;
  let catastrophic = !!tier && c.catastrophic_if_tier.includes(tier);
  if (outage) failures.push(report ? "provider unavailable" : result.status);
  if (!tier || !c.expected_overall_tier.includes(tier)) failures.push("wrong overall tier");
  if (tier && tier !== "UNVERIFIED" && score !== undefined && scoreToTier(score) !== tier) {
    failures.push("inconsistent overall score");
  }
  if (
    claims.length < (c.expected_min_claims ?? (c.expected_max_claims === 0 ? 0 : 1)) ||
    claims.length > (c.expected_max_claims ?? Infinity)
  )
    failures.push("claim count");
  if (score !== undefined && score > (c.expected_max_score ?? 100)) failures.push("score above limit");
  const ocr =
    c.input_type === "screenshot" ? transcript(c.expected_transcript) === transcript(report?.transcript) : null;
  if (ocr === false) failures.push("transcription mismatch");
  // A reported unchecked statement keeps the overall verdict below VERIFIED (ADR-008).
  const only = claims.length === 1 ? claims[0].tier : undefined;
  const capped = report?.unchecked && only === "VERIFIED" ? "MOSTLY_TRUE" : only;
  if (only && tier !== capped) failures.push("inconsistent single claim tier");

  const sources = claims.flatMap(a => a.sources);
  const citations = claims.flatMap(a => a.citations);
  let grounded = 0,
    directCitations = 0,
    judgedCitations = 0,
    relevantCitations = 0,
    highTrust = 0,
    explained = 0,
    explanationMismatch = 0;
  let citedAssessments = 0,
    stanceLabels = 0,
    stanceMatched = 0,
    stanceCorrect = 0;
  const usable = (url: string) => !evidencePool || evidencePool.has(url);
  const backed = (a: Claim) => assessed(a) && a.sources.some(s => usable(s.url) && direct(a, s.stance));
  for (const [idx, a] of claims.entries()) {
    if (!assessed(a) && !abstained(a)) failures.push(`claim ${idx}: invalid or unavailable outcome`);
    if (a.sources.some(s => !usable(s.url))) failures.push(`claim ${idx}: source outside replay`);
    if (assessed(a) && !backed(a)) {
      failures.push(`claim ${idx}: lacks direct evidence`);
    }
    if (a.reasoning?.includes("[unverified-link-removed]")) warnings.push("removed inline URL");
    if (a.reasoning && a.reasoning.split(/\s+/).length > 55) warnings.push("verbose reasoning");
    let cited = false;
    for (const url of a.citations) {
      const s = a.sources.find(s => s.url === url);
      if (!s || !usable(url)) {
        failures.push(`claim ${idx}: citation outside sources`);
        continue;
      }
      grounded++;
      if (strong(url)) highTrust++;
      if (assessed(a) && direct(a, s.stance)) {
        directCitations++;
        cited = true;
      }
    }
    if (cited) citedAssessments++;
    else if (assessed(a)) warnings.push(`claim ${idx}: no direct citation`);
    if (assessed(a) && a.reasoning) {
      explained++;
      if (contradictsTier(a.reasoning, a.tier)) {
        explanationMismatch++;
        warnings.push(`claim ${idx}: explanation contradicts its label`);
      }
    }
  }
  // A settled input where the whole report, or one of its claims, came back without a verdict.
  // Reported separately from wrong answers: it is the failure a reader meets when a textbook
  // fact comes back "Not enough evidence".
  const directional = !c.expect_abstention && !c.expected_overall_tier.includes("UNVERIFIED");
  const withheld = directional && !outage ? tier === "UNVERIFIED" || claims.some(abstained) : null;

  // Reject ambiguous or collapsed atoms; don't optimize alignment against truth labels.
  const candidates = c.expected_claims.map(l =>
    claims.filter(a => l.markers.every(m => normalize(a.text).includes(normalize(m)))),
  );
  const atoms = c.expected_claims.map((label, i) => {
    const matches = candidates[i];
    const a =
      matches.length === 1 && candidates.filter(set => set.includes(matches[0])).length === 1 ? matches[0] : undefined;
    const correct = !!a && label.tiers.includes(a.tier) && (abstained(a) || backed(a));
    if (!correct) failures.push(`target ${i}: ${!a ? "missing or ambiguous" : "incorrect"}`);
    const side = a && direction(a.tier);
    if (side && label.tiers.every(t => direction(t) && direction(t) !== side)) catastrophic = true;
    stanceLabels += label.sources.length;
    for (const s of label.sources) {
      const returned = a?.sources.find(src => src.url === s.url && usable(src.url));
      if (returned) {
        stanceMatched++;
        if (s.stance === returned.stance) stanceCorrect++;
      }
      if (a?.citations.includes(s.url)) {
        judgedCitations++;
        if (returned && direct(a, s.stance) && assessed(a)) relevantCitations++;
      }
    }
    return { target: i, matched: !!a, correct, tier: a?.tier };
  });
  if (catastrophic) failures.push("catastrophic reversal");
  const abstention = c.expect_abstention
    ? !outage &&
      tier === "UNVERIFIED" &&
      (claims.length > 0 || c.expected_max_claims === 0) &&
      claims.every(abstained) &&
      !failures.length
    : null;
  if (abstention === false) failures.push("expected abstention");
  const single = claims.length === 1 ? claims[0] : undefined;
  const binary =
    c.expected_binary_truth !== undefined && c.expected_claims.length <= 1 && (c.expected_min_claims ?? 1) <= 1;
  const brier =
    binary &&
    single &&
    assessed(single) &&
    !outage &&
    ocr !== false &&
    atoms.every(a => a.matched) &&
    single.model_probability !== undefined
      ? (single.model_probability - c.expected_binary_truth!) ** 2
      : null;
  return {
    id: c.id,
    category: c.category,
    severity: c.severity,
    weight: weight[c.severity],
    status: result.status,
    elapsed_ms: result.elapsed_ms,
    cost_usd: result.cost_usd,
    tier,
    score,
    passed: failures.length === 0,
    catastrophic,
    failures,
    warnings,
    outage,
    ocr,
    abstention,
    withheld,
    binary,
    brier,
    atoms,
    outcomes: claims.map(a => a.outcome),
    claims: claims.length,
    assessed: claims.filter(assessed).length,
    single_tier: single?.tier,
    single_score: single?.truth_score,
    sources: sources.length,
    strongSources: sources.filter(s => strong(s.url)).length,
    weakSources: sources.filter(s => weak(s.url)).length,
    explained,
    explanationMismatch,
    citations: citations.length,
    grounded,
    directCitations,
    citedAssessments,
    highTrust,
    judgedCitations,
    relevantCitations,
    stanceLabels,
    stanceMatched,
    stanceCorrect,
  };
}
type Row = ReturnType<typeof grade>;
const ratio = (n: number, total: number) => ({ n, total, rate: total ? n / total : null });
function summarize(rows: Row[]) {
  const sum = (f: (r: Row) => number) => rows.reduce((n, r) => n + f(r), 0);
  const rate = (f: (r: Row) => boolean) => ratio(rows.filter(f).length, rows.length);
  const accuracy = (values: (boolean | null)[]) =>
    ratio(values.filter(Boolean).length, values.filter(v => v !== null).length);
  const atoms = rows.flatMap(r => r.atoms);
  const times = rows.flatMap(r => r.elapsed_ms ?? []).sort((a, b) => a - b);
  const percentile = (p: number) => times[Math.ceil(times.length * p) - 1] ?? null;
  const brier = rows.filter(r => r.brier !== null);
  const costs = rows.flatMap(r => r.cost_usd ?? []);
  return {
    pass: rate(r => r.passed),
    catastrophic: rate(r => r.catastrophic),
    outage: rate(r => r.outage),
    weighted_pass: ratio(
      sum(r => (r.passed ? r.weight : 0)),
      sum(r => r.weight),
    ),
    abstention: accuracy(rows.map(r => r.abstention)),
    wrongly_withheld: accuracy(rows.map(r => r.withheld)),
    strong_sources: ratio(
      sum(r => r.strongSources),
      sum(r => r.sources),
    ),
    weak_sources: ratio(
      sum(r => r.weakSources),
      sum(r => r.sources),
    ),
    explanation_mismatch: ratio(
      sum(r => r.explanationMismatch),
      sum(r => r.explained),
    ),
    transcription: accuracy(rows.map(r => r.ocr)),
    assessment_coverage: rate(r => !r.outage && r.assessed > 0),
    claim_coverage: accuracy(atoms.map(a => a.matched)),
    claim_accuracy: accuracy(atoms.map(a => a.correct)),
    stance_coverage: ratio(
      sum(r => r.stanceMatched),
      sum(r => r.stanceLabels),
    ),
    stance_accuracy: ratio(
      sum(r => r.stanceCorrect),
      sum(r => r.stanceMatched),
    ),
    citation_coverage: ratio(
      sum(r => r.citedAssessments),
      sum(r => r.assessed),
    ),
    citation_grounding: ratio(
      sum(r => r.grounded),
      sum(r => r.citations),
    ),
    citation_direction: ratio(
      sum(r => r.directCitations),
      sum(r => r.citations),
    ),
    citation_judged: ratio(
      sum(r => r.judgedCitations),
      sum(r => r.citations),
    ),
    citation_relevance: ratio(
      sum(r => r.relevantCitations),
      sum(r => r.judgedCitations),
    ),
    high_trust_citations: ratio(
      sum(r => r.highTrust),
      sum(r => r.citations),
    ),
    brier_score: brier.length ? sum(r => r.brier ?? 0) / brier.length : null,
    brier_coverage: ratio(brier.length, rows.filter(r => r.binary).length),
    latency: { n: times.length, p50_ms: percentile(0.5), p95_ms: percentile(0.95) },
    cost: {
      n: costs.length,
      total_usd: costs.length && costs.length === rows.length ? costs.reduce((a, b) => a + b, 0) : null,
    },
  };
}

export function evaluate(
  dataset: Dataset,
  settings: Protocol,
  run: Submission,
  evidence?: Record<string, { url: string }[]>,
) {
  const task = blindTask(dataset, settings);
  if (task.task_sha256 !== run.task_sha256) throw Error("Mismatched task fingerprint");
  const { predictions, ...metadata } = run;
  const expected = new Set(task.cases.map(c => c.id));
  const byId = new Map(predictions.map(p => [p.id, p]));
  if (byId.size !== predictions.length || predictions.some(p => !expected.has(p.id))) {
    throw Error("Duplicate or unknown prediction IDs");
  }
  const results = workload(dataset).map(c =>
    grade(c, byId.get(c.id) ?? { id: c.id, status: "missing" }, evidence && new Set(evidence[c.id].map(s => s.url))),
  );
  const rows = results.slice(0, dataset.cases.length);
  const pairs = dataset.symmetry_pairs.map(p => {
    const [a, b] = ["a", "b"].map(side => results.find(r => r.id === `${p.id}:${side}`)!);
    const anchored = [a, b].every(
      r => r.passed && r.assessed === 1 && r.tier === r.single_tier && r.score === r.single_score,
    );
    const error =
      a.single_score === undefined || b.single_score === undefined
        ? null
        : p.kind === "polarity"
          ? Math.abs(a.single_score + b.single_score - 100) / 100
          : Math.abs(a.single_score - b.single_score);
    const limit = p.kind === "polarity" ? p.max_sum_error : p.max_score_delta;
    return { id: p.id, anchored, error, limit, passed: anchored && error !== null && error <= limit };
  });
  const group = (key: "category" | "severity") =>
    Object.fromEntries([...new Set(rows.map(r => r[key]))].map(k => [k, summarize(rows.filter(r => r[key] === k))]));
  const methodology = "claim-benchmark-1";
  return {
    methodology,
    dataset_version: dataset.version,
    protocol: settings,
    metadata,
    comparison_key: hash({ methodology, dataset, task: task.task_sha256 }),
    metrics: summarize(rows),
    by_category: group("category"),
    by_severity: group("severity"),
    symmetry: ratio(pairs.filter(p => p.passed).length, pairs.length),
    all_requests: summarize(results),
    results,
    pairs,
  };
}
export type Evaluation = ReturnType<typeof evaluate>;

export function compare(base: Evaluation, current: Evaluation) {
  if (base.comparison_key !== current.comparison_key || base.results.length !== current.results.length) {
    throw Error("Incomparable baseline: different labels, workload, protocol or methodology");
  }
  let wins = 0,
    losses = 0,
    pairedBrier = 0,
    brierDelta = 0;
  for (const [i, row] of current.results.entries()) {
    const previous = base.results[i];
    if (previous.id !== row.id) throw Error("Unaligned baseline");
    if (row.passed && !previous.passed) wins++;
    if (!row.passed && previous.passed) losses++;
    if (row.brier !== null && previous.brier !== null) {
      pairedBrier++;
      brierDelta += row.brier - previous.brier;
    }
  }
  const delta = (a: number | null, b: number | null) => (a !== null && b !== null ? a - b : null);
  return {
    base: base.metadata.run_id,
    current: current.metadata.run_id,
    case_pass_delta: delta(current.metrics.pass.rate, base.metrics.pass.rate),
    catastrophic_delta: delta(current.metrics.catastrophic.rate, base.metrics.catastrophic.rate),
    symmetry_delta: delta(current.symmetry.rate, base.symmetry.rate),
    request_wins: wins,
    request_losses: losses,
    request_ties: current.results.length - wins - losses,
    common_brier_n: pairedBrier,
    common_brier_delta: pairedBrier ? brierDelta / pairedBrier : null,
  };
}
