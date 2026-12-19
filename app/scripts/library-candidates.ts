import { pathToFileURL } from "node:url";
import { z } from "zod";
import { caseSchema, hash, readJson, saveJson } from "./eval-contract";

// Input is `wrangler d1 execute ... --file workers/regression.sql --json`.
// Keep this import separate from approval. A public verdict is a proposal,
// not an independently adjudicated benchmark label.
export function fromLibrary(input: unknown) {
  const [query] = z
    .tuple([
      z.object({
        success: z.literal(true),
        results: z.array(z.object({ candidate: z.string() }).strict()).nonempty(),
      }),
    ])
    .parse(input);
  const cases = query.results.map(row => caseSchema.parse(JSON.parse(row.candidate)));
  if (new Set(cases.map(c => c.id)).size !== cases.length) throw Error("Duplicate public claim version");
  return { version: `public-proposals-${hash(cases).slice(0, 12)}`, cases };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw Error("Usage: tsx scripts/library-candidates.ts export.json proposals.json");
  saveJson(output, fromLibrary(readJson(input)));
}
