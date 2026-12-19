import { pathToFileURL } from "node:url";
import { z } from "zod";
import { readJson, saveJson } from "./eval-contract";

// Deliberate allowlist. Never copy cases, model outputs, input hashes, free-form
// settings, review records or holdout IDs into a release artifact.
const count = z.number().int().nonnegative();
const ratio = z.object({ n: count, total: count }).refine(x => x.n <= x.total);
const label = z.string().min(1).max(100);
const report = z.object({
  comparison_key: z.string().regex(/^[a-f0-9]{64}$/),
  methodology: label,
  dataset_version: label,
  protocol: z.object({ as_of_date: z.string().date(), mode: label, evidence: z.literal("open-web") }),
  metadata: z.object({ provider: label, model: label, recorded_at: z.string().datetime() }),
  metrics: z.object({
    pass: ratio,
    catastrophic: ratio,
    outage: ratio,
    abstention: ratio,
    claim_accuracy: ratio,
    citation_grounding: ratio,
    citation_relevance: ratio,
    citation_judged: ratio,
    brier_score: z.number().min(0).max(1).nullable(),
    brier_coverage: ratio,
    latency: z.object({ n: count, p50_ms: count.nullable(), p95_ms: count.nullable() }),
    cost: z.object({ n: count, total_usd: z.number().nonnegative().nullable() }),
  }),
  symmetry: ratio,
});

export function publicComparison(input: unknown) {
  const { reports } = z.object({ reports: z.array(report).min(2) }).parse(input);
  const first = reports[0];
  if (
    !first.metrics.pass.total ||
    reports.some(r => r.comparison_key !== first.comparison_key || r.metrics.pass.total !== first.metrics.pass.total)
  )
    throw Error("Incomparable or empty runs");
  if (new Set(reports.map(r => `${r.metadata.provider}/${r.metadata.model}`)).size < 2) {
    throw Error("A comparison needs distinct systems");
  }
  return {
    methodology: first.methodology,
    dataset_version: first.dataset_version,
    ...first.protocol,
    runs: reports.map(({ metadata, metrics, symmetry }) => ({ ...metadata, ...metrics, symmetry })),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw Error("Usage: tsx scripts/public-comparison.ts report.json release-candidate.json");
  saveJson(output, publicComparison(readJson(input)));
  console.log("Aggregate candidate created. Review public labels, dates and permissions before release.");
}
