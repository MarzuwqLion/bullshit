import fs from "node:fs";
import path from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { z } from "zod";
import { resolveConfig } from "../functions/_lib/config";
import { PROMPT_VERSION } from "../functions/_lib/prompts";
import {
  blindTask,
  datasetSchema,
  evalDir,
  hash,
  protocol,
  readJson,
  type Submission,
  saveJson,
  select,
  submission,
  workload,
} from "./eval-contract";
import { importRun } from "./eval-import";
import { batch, replaySchema, runCase } from "./eval-pipeline";
import { compare, evaluate } from "./eval-score";

const str = { type: "string" } as const;
const flag = { type: "boolean" } as const;
const positive = z.coerce.number().positive().finite();
const integer = positive.int().max(2_147_483_647);
const local = (name: string) => path.join(evalDir, name);

async function main() {
  const { values: args } = parseArgs({
    options: {
      live: flag,
      replay: flag,
      fixtures: str,
      dataset: str,
      case: str,
      limit: str,
      symmetry: flag,
      export: str,
      import: { ...str, multiple: true },
      out: str,
      submission: str,
      baseline: str,
      "save-baseline": flag,
      strict: flag,
      "as-of": str,
      mode: str,
      "max-ms": str,
      "max-calls": str,
      "max-usd": str,
      "reserve-usd": str,
    },
  });
  const imports = args.import ?? [];
  if (
    Number(!!imports.length) + Number(!!args.export) + Number(!!args.live) > 1 ||
    (args.live && args.replay) ||
    (args.fixtures && !args.replay)
  ) {
    throw Error("Choose one of --live, --export or --import; use --replay for fixture workloads");
  }
  if (!args.live && !args.replay && !imports.length && !args.export) {
    throw Error("Select --replay (offline), --export, --import or --live with explicit spending limits");
  }
  const dataset = select(
    datasetSchema.parse(readJson(args.dataset ?? local(args.replay ? "replay/cases.json" : "golden_cases.json"))),
    args.case,
    integer.optional().parse(args.limit),
    args.symmetry,
  );
  const fixtures = args.replay ? replaySchema.parse(readJson(args.fixtures ?? local("replay/ports.json"))) : null;
  const cases = workload(dataset);
  const settings = protocol.parse({
    as_of_date: args["as-of"] ?? (fixtures ? "2025-01-01" : new Date().toISOString().slice(0, 10)),
    mode: args.mode ?? "standard",
    evidence: fixtures ? `replay:${hash(fixtures)}` : "open-web",
    instructions:
      "Check each input independently. Extract atomic factual claims, assess each with sources " +
      "and direct citations, abstain when uncertain. Honor reference_date when provided. Return benchmark v1 predictions." +
      (fixtures ? " Use only the provided evidence for each case." : " Open-web search allowed."),
  });
  if (cases.some(c => c.reference_date && c.reference_date > settings.as_of_date)) {
    throw Error("A reference date exceeds the evaluation date");
  }
  const task = blindTask(dataset, settings);
  if (fixtures && cases.some(c => !Object.hasOwn(fixtures, c.id))) {
    throw Error("Replay requires fixtures for every selected input");
  }
  const evidence = fixtures
    ? Object.fromEntries(
        cases.map(c => [c.id, fixtures[c.id].atoms.flatMap(a => a.evidence.map(({ stance: _, ...item }) => item))]),
      )
    : undefined;
  if (args.export) {
    saveJson(args.export, { ...task, ...(evidence && { evidence }) });
    console.log(`Exported ${cases.length} unlabeled inputs: ${task.task_sha256}`);
    return;
  }
  const runs = imports.map(file => importRun(readJson(file)));
  const baseline = args.baseline ?? local(`reports/baselines/${task.task_sha256}.json`);
  const saved =
    (args.baseline || (!imports.length && fs.existsSync(baseline))) && !args["save-baseline"]
      ? z.object({ comparison_key: z.string(), run: submission }).parse(readJson(baseline))
      : null;
  const scoreRun = (run: Submission) => evaluate(dataset, settings, run, evidence);
  const previous = saved && scoreRun(saved.run);
  if (saved && saved.comparison_key !== previous?.comparison_key) {
    throw Error("Incompatible baseline; use the same methodology, labels, inputs and protocol");
  }
  if (runs.length && (args.submission || args["save-baseline"])) throw Error("Cannot save imports as pipeline runs");
  if (new Set(runs.map(r => r.run_id)).size !== runs.length) throw Error("Duplicate run_id");
  const stamp = new Date().toISOString();
  const runId = `eval-${stamp.replace(/[:.]/g, "-")}`;
  let budget: Record<string, unknown> | undefined;
  if (!runs.length) {
    const limits = args.live
      ? {
          maxMs: integer.parse(args["max-ms"]),
          maxCalls: integer.parse(args["max-calls"]),
          maxUsd: positive.parse(args["max-usd"]),
          reserveUsd: positive.parse(args["reserve-usd"]),
        }
      : undefined;
    const env = local("../.env");
    const config = resolveConfig(
      args.live
        ? {
            ...(fs.existsSync(env) ? parseEnv(fs.readFileSync(env, "utf8")) : {}),
            ...process.env,
          }
        : {},
    );
    if (args.live && !(config.openaiApiKey && config.tavilyApiKey && config.typesafeApiKey)) {
      throw Error("Missing OpenAI, Tavily or TypeSafe API key");
    }
    const batchResult = await batch(cases, c => runCase(c, config, settings, fixtures?.[c.id]), limits);
    budget = { ...limits, calls: batchResult.calls, reserved_usd: batchResult.reserved_usd };
    const run: Submission = submission.parse({
      provider: fixtures ? "synthetic-replay" : "Pages",
      model: config.pipelineVersion,
      task_sha256: task.task_sha256,
      recorded_at: stamp,
      run_id: runId,
      settings: {
        prompt: PROMPT_VERSION,
        atomizer: config.openaiModel,
        vision: config.openaiVisionModel,
        scorer: config.jevModel,
        temperature: config.jevTemperature,
        max_claims: config.maxClaims,
        reviewer: config.reviewModel || "none",
        max_results: config.tavilyMaxResults,
        checkability: config.checkabilityThreshold,
        sufficiency: config.evidenceSufficiencyThreshold,
        unverified_cap: config.unverifiedMaxScore,
        retries: config.providerMaxRetries,
      },
      predictions: batchResult.predictions,
    });
    if (args.submission) saveJson(args.submission, run);
    runs.push(run);
  }
  const reports = runs.map(scoreRun);
  const reference = previous ?? reports[0];
  const comparisons = reports.slice(saved ? 0 : 1).map(report => compare(reference, report));
  const file = args.out ?? local(`reports/${runId}.json`);
  saveJson(file, { budget, comparisons, reports });
  for (const r of reports) {
    const { pass, catastrophic, brier_score, brier_coverage, abstention } = r.metrics;
    const { wrongly_withheld, strong_sources, weak_sources, explanation_mismatch } = r.metrics;
    console.log(
      `${r.metadata.provider} ${r.metadata.model}: pass ${pass.n}/${pass.total}, ` +
        `catastrophic ${catastrophic.n}, abstention ${abstention.n}/${abstention.total}, ` +
        `Brier ${brier_score ?? "n/a"} (n=${brier_coverage.n}), symmetry ${r.symmetry.n}/${r.symmetry.total}`,
    );
    console.log(
      `  wrongly withheld ${wrongly_withheld.n}/${wrongly_withheld.total}, ` +
        `strong sources ${strong_sources.n}/${strong_sources.total}, weak sources ${weak_sources.n}/${weak_sources.total}, ` +
        `explanation mismatches ${explanation_mismatch.n}/${explanation_mismatch.total}`,
    );
    for (const row of r.results.filter(row => !row.passed)) console.log(row.id, row.failures.join(", "));
  }
  console.log("Results:", file, comparisons);
  if (args["save-baseline"]) {
    if (reports[0].all_requests.outage.n) throw Error("Refusing to baseline an incomplete or unavailable run");
    saveJson(baseline, { comparison_key: reference.comparison_key, run: runs[0] }, !args.baseline);
  }
  if (
    reports.some(
      r =>
        r.all_requests.catastrophic.n ||
        r.all_requests.outage.n ||
        ((args.strict || (args.replay && !imports.length)) &&
          (r.results.some(row => !row.passed) || r.pairs.some(pair => !pair.passed))),
    )
  )
    process.exitCode = 2;
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : "Benchmark failed");
  process.exitCode = 1;
});
