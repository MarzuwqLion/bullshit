import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveConfig, type AppEnv } from "../functions/_lib/config";
import { isHighTrustDomain } from "../functions/_lib/domainPolicy";
import { extractFromText } from "../functions/_lib/ingestion";
import type { VerdictTier, VerificationReport } from "../functions/_lib/schemas";
import { runVerificationPipeline } from "../functions/_lib/workflow";

interface GoldenCase {
  id: string;
  category: string;
  input_type: "text" | "screenshot";
  input: string;
  expected_overall_tier: VerdictTier[];
  catastrophic_if_tier?: VerdictTier[];
  expected_binary_truth?: 0 | 1;
  expected_min_claims?: number;
  expected_max_claims?: number;
  expected_max_score?: number;
}

interface SymmetryPair {
  id: string;
  kind: "polarity" | "framing_invariance";
  input_a: string;
  input_b: string;
  max_sum_error?: number;
  max_score_delta?: number;
}

interface GoldenDataset {
  version: string;
  cases: GoldenCase[];
  symmetry_pairs?: SymmetryPair[];
}

interface BaselineMetrics {
  dataset_version: string;
  pipeline_version: string;
  pass_rate: number;
  catastrophic_error_rate: number;
  brier_score: number | null;
  p50_latency_ms: number;
  p95_latency_ms: number;
  symmetry_pass_rate?: number | null;
}

function loadDotEnv(envPath: string): Record<string, string> {
  if (!fs.existsSync(envPath)) return {};
  const out: Record<string, string> = {};
  const lines = fs.readFileSync(envPath, "utf-8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function auditStageQuality(report: VerificationReport): {
  warnings: string[];
  reasoningWords: number[];
  totalCitations: number;
  highTrustCitations: number;
} {
  const warnings: string[] = [];
  const reasoningWords: number[] = [];
  let totalCitations = 0;
  let highTrustCitations = 0;

  for (const claim of report.claims) {
    const words = claim.reasoning.trim().split(/\s+/).filter(Boolean).length;
    reasoningWords.push(words);
    if (words > 55) {
      warnings.push(`${claim.claim_id} reasoning verbose (${words} words)`);
    }
    if (claim.reasoning.includes("[unverified-link-removed]")) {
      warnings.push(`${claim.claim_id} had hallucinated inline URL stripped`);
    }

    for (const src of claim.sources) {
      totalCitations += 1;
      if (isHighTrustDomain(src.domain)) {
        highTrustCitations += 1;
      }
    }

    if (claim.tier === "VERIFIED") {
      const hasSupport = claim.sources.some((s) => s.stance === "supports" || s.stance === "context");
      if (!hasSupport) {
        warnings.push(`${claim.claim_id} VERIFIED without supporting/context source`);
      }
    }
    if (claim.tier === "FALSE") {
      const hasRefute = claim.sources.some((s) => s.stance === "refutes");
      if (!hasRefute) {
        warnings.push(`${claim.claim_id} FALSE without refuting source`);
      }
    }
  }

  return { warnings, reasoningWords, totalCitations, highTrustCitations };
}

async function main(): Promise<void> {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "..", "..");
  const evalsPath = path.join(repoRoot, "evals", "golden_cases.json");
  const baselinePath = path.join(repoRoot, "evals", "baseline.json");
  const dotEnv = loadDotEnv(path.join(repoRoot, ".env"));

  const mergedEnv: AppEnv = {
    ...dotEnv,
    ...(process.env as AppEnv),
  };
  const config = resolveConfig(mergedEnv);

  if (!config.openaiApiKey || !config.tavilyApiKey || !config.typesafeApiKey) {
    console.error(
      "Missing API keys. Ensure OPENAI_API_KEY, TAVILY_API_KEY, and TYPESAFE_API_KEY are set in .env or environment."
    );
    process.exit(1);
  }

  const args = process.argv.slice(2);
  let caseFilter: string | null = null;
  let limit: number | null = null;
  let symmetryOnly = false;
  let saveBaseline = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--case" && args[i + 1]) {
      caseFilter = args[i + 1];
      i += 1;
    } else if (arg.startsWith("--case=") || arg.startsWith("case=")) {
      caseFilter = arg.split("=")[1] || null;
    } else if (arg === "--limit" && args[i + 1]) {
      limit = Number(args[i + 1]);
      i += 1;
    } else if (arg.startsWith("--limit=") || arg.startsWith("limit=")) {
      limit = Number(arg.split("=")[1]);
    } else if (arg === "--symmetry" || arg === "symmetry") {
      symmetryOnly = true;
    } else if (arg === "--save-baseline" || arg === "save-baseline") {
      saveBaseline = true;
    } else if (/^\d+$/.test(arg) && limit === null) {
      limit = Number(arg);
    } else if (!arg.startsWith("-") && caseFilter === null) {
      caseFilter = arg;
    }
  }

  const dataset = JSON.parse(fs.readFileSync(evalsPath, "utf-8")) as GoldenDataset;
  let cases = symmetryOnly ? [] : dataset.cases.filter((c) => c.input_type === "text");
  if (caseFilter) {
    cases = cases.filter((c) => c.id === caseFilter || c.category === caseFilter);
  }
  if (limit && Number.isFinite(limit) && limit > 0) {
    cases = cases.slice(0, limit);
  }

  const shouldRunSymmetry =
    symmetryOnly || (!caseFilter && !limit && (dataset.symmetry_pairs?.length ?? 0) > 0);
  const symmetryPairs = shouldRunSymmetry ? (dataset.symmetry_pairs ?? []) : [];

  console.log(
    `Running ${cases.length} golden case(s) + ${symmetryPairs.length} symmetry pair(s) [dataset v${dataset.version}]...\n`
  );

  let passedCount = 0;
  let catastrophicCount = 0;
  let abstentionCases = 0;
  let abstentionPassed = 0;
  let totalCitations = 0;
  let highTrustCitations = 0;
  let stageWarningsTotal = 0;
  const allReasoningWords: number[] = [];
  const latencies: number[] = [];
  const brierTerms: number[] = [];
  const results: Array<Record<string, unknown>> = [];

  for (const c of cases) {
    const started = Date.now();
    const extracted = extractFromText(c.input);
    const { report } = await runVerificationPipeline(extracted, config);
    const elapsedMs = Date.now() - started;
    latencies.push(elapsedMs);

    const failures: string[] = [];
    if (!c.expected_overall_tier.includes(report.overall_tier)) {
      failures.push(
        `tier=${report.overall_tier} not in [${c.expected_overall_tier.join(", ")}]`
      );
    }
    if (c.expected_min_claims !== undefined && report.claims.length < c.expected_min_claims) {
      failures.push(`claims=${report.claims.length} < min ${c.expected_min_claims}`);
    }
    if (c.expected_max_claims !== undefined && report.claims.length > c.expected_max_claims) {
      failures.push(`claims=${report.claims.length} > max ${c.expected_max_claims}`);
    }
    if (c.expected_max_score !== undefined && report.overall_score > c.expected_max_score) {
      failures.push(`score=${report.overall_score} > max ${c.expected_max_score}`);
    }

    const isCatastrophic = Boolean(c.catastrophic_if_tier?.includes(report.overall_tier));
    if (isCatastrophic) {
      catastrophicCount += 1;
      failures.push(`CATASTROPHIC_ERROR (${report.overall_tier})`);
    }

    if (c.expected_overall_tier.includes("UNVERIFIED") && c.expected_binary_truth === undefined) {
      abstentionCases += 1;
      if (report.overall_tier === "UNVERIFIED" || report.overall_score <= config.unverifiedMaxScore) {
        abstentionPassed += 1;
      }
    }

    if (c.expected_binary_truth !== undefined) {
      const p = report.overall_score / 100;
      brierTerms.push((p - c.expected_binary_truth) ** 2);
    }

    const audit = auditStageQuality(report);
    totalCitations += audit.totalCitations;
    highTrustCitations += audit.highTrustCitations;
    stageWarningsTotal += audit.warnings.length;
    allReasoningWords.push(...audit.reasoningWords);

    const ok = failures.length === 0;
    if (ok) passedCount += 1;

    const badge = isCatastrophic ? "CATASTROPHIC" : ok ? "PASS" : "FAIL";
    console.log(
      `[${badge}] ${c.id} (${c.category}) -> ${report.overall_tier} (${report.overall_score}/100, ${report.claims.length} claims, ${elapsedMs}ms)` +
        (failures.length ? `\n    reasons: ${failures.join("; ")}` : "") +
        (audit.warnings.length ? `\n    stage warnings: ${audit.warnings.join("; ")}` : "")
    );

    results.push({
      id: c.id,
      category: c.category,
      passed: ok,
      catastrophic: isCatastrophic,
      overall_tier: report.overall_tier,
      overall_score: report.overall_score,
      claims_count: report.claims.length,
      elapsed_ms: elapsedMs,
      failures,
      stage_warnings: audit.warnings,
    });
  }

  let symmetryPassed = 0;
  const symmetryResults: Array<Record<string, unknown>> = [];

  if (symmetryPairs.length > 0) {
    console.log("\n--- Symmetry & Framing Invariance Pairs ---");
  }

  for (const pair of symmetryPairs) {
    const [resA, resB] = await Promise.all([
      runVerificationPipeline(extractFromText(pair.input_a), config),
      runVerificationPipeline(extractFromText(pair.input_b), config),
    ]);
    const scoreA = resA.report.overall_score;
    const scoreB = resB.report.overall_score;

    let ok = false;
    let detail = "";
    if (pair.kind === "polarity") {
      const sumProb = (scoreA + scoreB) / 100;
      const err = Math.abs(sumProb - 1.0);
      const maxErr = pair.max_sum_error ?? 0.25;
      ok = err <= maxErr;
      detail = `A=${scoreA} (${resA.report.overall_tier}), B=${scoreB} (${resB.report.overall_tier}), P(A)+P(B)=${sumProb.toFixed(2)} (err=${err.toFixed(2)} <= ${maxErr})`;
    } else {
      const delta = Math.abs(scoreA - scoreB);
      const maxDelta = pair.max_score_delta ?? 20;
      ok = delta <= maxDelta;
      detail = `A=${scoreA} (${resA.report.overall_tier}), B=${scoreB} (${resB.report.overall_tier}), |delta|=${delta} <= ${maxDelta}`;
    }

    if (ok) symmetryPassed += 1;
    console.log(`[${ok ? "PASS" : "FAIL"}] ${pair.id} (${pair.kind}) -> ${detail}`);
    symmetryResults.push({
      id: pair.id,
      kind: pair.kind,
      passed: ok,
      score_a: scoreA,
      tier_a: resA.report.overall_tier,
      score_b: scoreB,
      tier_b: resB.report.overall_tier,
    });
  }

  const passRate = cases.length ? (passedCount / cases.length) * 100 : 100;
  const cer = cases.length ? (catastrophicCount / cases.length) * 100 : 0;
  const brier =
    brierTerms.length > 0
      ? brierTerms.reduce((a, b) => a + b, 0) / brierTerms.length
      : null;
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  const avgWords =
    allReasoningWords.length > 0
      ? allReasoningWords.reduce((a, b) => a + b, 0) / allReasoningWords.length
      : 0;
  const highTrustPct = totalCitations > 0 ? (highTrustCitations / totalCitations) * 100 : 0;
  const symmetryPassRate =
    symmetryPairs.length > 0 ? (symmetryPassed / symmetryPairs.length) * 100 : null;

  console.log("\n=== Eval Summary ===");
  if (cases.length > 0) {
    console.log(`Pass rate:               ${passedCount}/${cases.length} (${passRate.toFixed(1)}%)`);
    console.log(`Catastrophic Error Rate: ${catastrophicCount}/${cases.length} (${cer.toFixed(1)}%)`);
  }
  if (abstentionCases > 0) {
    console.log(
      `Abstention accuracy:     ${abstentionPassed}/${abstentionCases} (${((abstentionPassed / abstentionCases) * 100).toFixed(1)}%)`
    );
  }
  if (symmetryPassRate !== null) {
    console.log(
      `Symmetry & invariance:   ${symmetryPassed}/${symmetryPairs.length} (${symmetryPassRate.toFixed(1)}%)`
    );
  }
  if (brier !== null) {
    console.log(`Brier score (binary):    ${brier.toFixed(4)} (lower is better; 0.00 = perfect)`);
  }
  if (latencies.length > 0) {
    console.log(`Latency p50 / p95:       ${p50}ms / ${p95}ms`);
  }
  if (allReasoningWords.length > 0) {
    console.log(
      `Stage quality:           avg ${avgWords.toFixed(1)} words/claim | high-trust sources ${highTrustPct.toFixed(1)}% (${highTrustCitations}/${totalCitations}) | warnings ${stageWarningsTotal}`
    );
  }

  const currentSummary: BaselineMetrics = {
    dataset_version: dataset.version,
    pipeline_version: config.pipelineVersion,
    pass_rate: passRate,
    catastrophic_error_rate: cer,
    brier_score: brier,
    p50_latency_ms: p50,
    p95_latency_ms: p95,
    symmetry_pass_rate: symmetryPassRate,
  };

  if (!saveBaseline && fs.existsSync(baselinePath) && cases.length > 0) {
    const base = JSON.parse(fs.readFileSync(baselinePath, "utf-8")) as BaselineMetrics;
    const dPass = passRate - base.pass_rate;
    const dCer = cer - base.catastrophic_error_rate;
    console.log("\n=== Delta vs Baseline ===");
    console.log(
      `Pass rate: ${dPass >= 0 ? "+" : ""}${dPass.toFixed(1)} pts | CER: ${dCer >= 0 ? "+" : ""}${dCer.toFixed(1)} pts | p50 latency: ${p50 - base.p50_latency_ms >= 0 ? "+" : ""}${p50 - base.p50_latency_ms}ms`
    );
  }

  if (saveBaseline) {
    fs.writeFileSync(baselinePath, JSON.stringify(currentSummary, null, 2));
    console.log(`Saved baseline to:       ${baselinePath}`);
  }

  const reportDir = path.join(repoRoot, "evals", "reports");
  fs.mkdirSync(reportDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outFile = path.join(reportDir, `eval-${stamp}.json`);
  fs.writeFileSync(
    outFile,
    JSON.stringify(
      {
        ...currentSummary,
        jev_temperature: config.jevTemperature,
        high_trust_citation_pct: highTrustPct,
        avg_reasoning_words: avgWords,
        stage_warnings: stageWarningsTotal,
        results,
        symmetry_results: symmetryResults,
      },
      null,
      2
    )
  );
  console.log(`Saved report to:         ${outFile}`);

  if (catastrophicCount > 0) {
    process.exit(2);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
