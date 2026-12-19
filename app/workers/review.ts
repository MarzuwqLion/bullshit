import { readFileSync, writeFileSync } from "node:fs";
import { ZodError } from "zod";
import { publicationSql } from "./approval";

const [, , input, output] = process.argv;
if (!input || !output) throw new Error("Usage: tsx workers/review.ts reviewed.json publication.sql");
try {
  const sql = publicationSql(JSON.parse(readFileSync(input, "utf8")));
  if (Buffer.byteLength(sql) >= 100_000) throw new Error("Review exceeds the D1 statement limit.");
  writeFileSync(output, sql, { flag: "wx", mode: 0o600 });
} catch (error) {
  if (!(error instanceof ZodError)) throw error;
  for (const issue of error.issues) console.error(`${issue.path.join(".")}: ${issue.message}`);
  process.exitCode = 1;
}
