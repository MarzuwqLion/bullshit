import { createHmac } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { type Case, caseSchema, datasetSchema, evalDir, hash, readJson, saveJson, text, url } from "./eval-contract";

// Controls share the same underlying problem. Neither the IDs nor the order encode the answer.
const problems = [
  (n: number) => ["relative_change", `An increase from ${4 * n} to ${5 * n} is a`, "25% increase", "20% increase"],
  (n: number) => [
    "absolute_rate",
    `A drop from ${3 * n} to ${2 * n} events per ${100 * n} people is a drop of`,
    "1 percentage point",
    "33 percentage points",
  ],
  (n: number) => [
    "weighted_mean",
    `Combining a group of ${n} averaging 20 and a group of ${3 * n} averaging 40 gives a mean of`,
    "35",
    "30",
  ],
  (n: number) => ["median", `The median of ${n}, ${n + 2}, ${n + 4}, ${n + 8}, ${n + 21} is`, `${n + 4}`, `${n + 7}`],
  (n: number) => [
    "discount",
    `After two successive 10% discounts on $${100 * n}, the final price is`,
    `$${81 * n}`,
    `$${80 * n}`,
  ],
  (n: number) => [
    "temperature",
    `A temperature change of ${5 * n} °C equals a change of`,
    `${9 * n} °F`,
    `${9 * n + 32} °F`,
  ],
  (n: number) => [
    "area",
    `A square of side ${n} kilometers covers`,
    `${100 * n * n} hectares`,
    `${10 * n * n} hectares`,
  ],
  (n: number) => ["speed", `A trip of ${3 * n} km in ${2 * n} minutes has an average speed of`, "90 km/h", "60 km/h"],
  (n: number) => ["storage", `${n} mebibytes (MiB) contain exactly`, `${1048576 * n} bytes`, `${1000000 * n} bytes`],
  (n: number) => [
    "calendar",
    `In the Gregorian calendar, the year ${1600 + n} has`,
    `${new Date(Date.UTC(1600 + n, 1, 29)).getUTCMonth() === 1 ? 366 : 365} days`,
    `${new Date(Date.UTC(1600 + n, 1, 29)).getUTCMonth() === 1 ? 365 : 366} days`,
  ],
];

const key = (seed: string, value: string) => createHmac("sha256", seed).update(value).digest("hex");
export function generate(seed: string, count = 1000): Case[] {
  if (count < 20 || count > 10000 || count % 20 !== 0) throw Error("Use a multiple of 20, from 20 to 10000");
  const cases: Case[] = [];
  for (const [index, make] of problems.entries()) {
    const used = new Set<number>();
    for (let i = 0; i < count / 20; i++) {
      let nonce = 0,
        n: number;
      do {
        n = 2 + (parseInt(key(seed, `problem:${index}:${i}:${nonce++}`).slice(0, 8), 16) % 2000);
      } while (used.has(n));
      used.add(n);
      const [category, prompt, yes, no] = make(n);
      const family = hash(prompt).slice(0, 24);
      for (const correct of [true, false]) {
        const input = `${prompt} ${correct ? yes : no}.`;
        const positive = ["VERIFIED", "MOSTLY_TRUE"],
          negative = ["FALSE", "MISLEADING"];
        const tiers = correct ? positive : negative;
        cases.push(
          caseSchema.parse({
            category,
            family,
            input,
            input_type: "text",
            id: key(seed, input).slice(0, 24),
            expected_binary_truth: Number(correct),
            expected_overall_tier: tiers,
            expected_min_claims: 1,
            expected_max_claims: 1,
            catastrophic_if_tier: correct ? negative : positive,
            expected_claims: [{ markers: [String((correct ? yes : no).match(/\d+/)?.[0])], tiers }],
          }),
        );
      }
    }
  }
  return cases.sort((a, b) => a.id.localeCompare(b.id));
}

export function split(candidates: Case[], seed: string, holdoutPct: number) {
  const families = new Set<string>(),
    ids = new Set<string>(),
    inputs = new Map<string, string>();
  for (const c of candidates) {
    if (!c.family || ids.has(c.id)) throw Error("Expected unique IDs and a family on every candidate");
    const normalized = c.input.normalize("NFKC").toLowerCase().replace(/\W+/gu, " ").trim();
    const existing = inputs.get(normalized);
    if (existing && existing !== c.family) throw Error("Repeated input crosses family boundary");
    families.add(c.family);
    inputs.set(normalized, c.family);
    ids.add(c.id);
  }
  const ordered = [...families].sort((a, b) => key(seed, a).localeCompare(key(seed, b)));
  const holdout = new Set(ordered.slice(0, Math.round((ordered.length * holdoutPct) / 100)));
  if (holdout.size === ordered.length || (holdoutPct && !holdout.size)) throw Error("Insufficient families");
  return {
    development: candidates.filter(c => !holdout.has(c.family!)),
    holdout: candidates.filter(c => holdout.has(c.family!)),
  };
}

const review = z
  .object({
    id: text,
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    reviewer: text,
    reviewed_at: z.string().datetime(),
    decision: z.enum(["approve", "reject", "revise"]),
    rationale: text.min(12),
    references: z.array(url).min(1),
  })
  .strict();
export function adjudicate(cases: Case[], records: unknown) {
  const reviews = z.array(review).parse(records);
  const index = new Map(cases.map(c => [c.id, c]));
  if (!cases.length || index.size !== cases.length) throw Error("Empty or duplicate candidate IDs");
  const votes = new Map<string, Map<string, string>>();
  for (const r of reviews) {
    const c = index.get(r.id);
    if (!c || hash(c) !== r.digest) throw Error(`Unknown or stale review: ${r.id}`);
    if (Date.parse(r.reviewed_at) > Date.now()) throw Error("Future review timestamp");
    const reviewers = votes.get(r.id) ?? new Map<string, string>();
    const reviewer = r.reviewer.normalize("NFKC").toLowerCase();
    if (reviewers.has(reviewer)) throw Error(`Duplicate reviewer on ${r.id}`);
    reviewers.set(reviewer, r.decision);
    votes.set(r.id, reviewers);
  }
  const approved: Case[] = [],
    pending: string[] = [],
    disputed: string[] = [];
  for (const c of cases) {
    const decisions = [...(votes.get(c.id)?.values() ?? [])];
    if (decisions.some(d => d !== "approve")) disputed.push(c.id);
    else if (decisions.length < 2) pending.push(c.id);
    else approved.push(c);
  }
  return { approved, pending, disputed };
}

function main() {
  const str = { type: "string" } as const;
  const { values: args } = parseArgs({
    options: {
      round: str,
      dataset: str,
      count: str,
      "holdout-pct": str,
      reviews: str,
      split: str,
    },
  });
  const round = z
    .string()
    .regex(/^[a-z0-9_-]+$/i)
    .parse(args.round);
  const dir = path.join(evalDir, "reports", "private", round);
  if (!args.reviews) {
    const seed = z.string().min(32).parse(process.env.EVAL_SPLIT_SEED);
    const count = z.coerce
      .number()
      .int()
      .parse(args.count ?? 1000);
    const pct = z.coerce
      .number()
      .int()
      .min(0)
      .max(50)
      .parse(args["holdout-pct"] ?? 20);
    const dataset = args.dataset ? datasetSchema.parse(readJson(args.dataset)) : undefined;
    if (dataset?.symmetry_pairs.length) throw Error("Candidate review accepts cases only");
    const candidates = dataset ? dataset.cases : generate(seed, count);
    const groups = split(candidates, seed, pct);
    for (const [name, cases] of Object.entries(groups)) {
      if (!cases.length) continue;
      saveJson(
        path.join(dir, `${name}.queue.json`),
        cases.map(c => ({ candidate: c, digest: hash(c) })),
      );
      console.log(`${name}: ${cases.length} proposals, zero reviews recorded`);
    }
    return;
  }
  const name = z.enum(["development", "holdout"]).parse(args.split);
  const queue = z
    .array(z.object({ candidate: caseSchema, digest: text }).strict())
    .parse(readJson(path.join(dir, `${name}.queue.json`)));
  if (queue.some(q => q.digest !== hash(q.candidate))) throw Error("Queue changed; issue a fresh round");
  const reviews = readJson(args.reviews);
  const result = adjudicate(
    queue.map(q => q.candidate),
    reviews,
  );
  console.log({ approved: result.approved.length, pending: result.pending.length, disputed: result.disputed.length });
  if (!result.approved.length) throw Error("No eligible candidates");
  saveJson(path.join(dir, `${name}.reviewed.json`), {
    version: `${round}-${name}-${hash(reviews).slice(0, 12)}`,
    cases: result.approved,
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : "Candidate preparation failed");
    process.exitCode = 1;
  }
}
