import { reviewSchema } from "../functions/_lib/librarySchemas";

// Offline only. One statement so publication and consumption share a transaction.
// Encode strings as UTF-8 hex to keep reviewer content out of SQL syntax entirely.
function literal(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return `CAST(X'${Buffer.from(text, "utf8").toString("hex")}' AS TEXT)`;
}

export function publicationSql(input: unknown): string {
  const r = reviewSchema.parse(input);
  const fields = [
    r.id,
    r.text,
    r.scope,
    r.variants,
    r.relations,
    r.origins,
    r.as_of_date,
    r.expires_on,
    r.tier,
    r.reasoning,
    r.sources,
  ].map(literal);
  return `INSERT INTO library_versions
    (id, text, scope, variants, relations, origins, as_of_date, expires_on, tier, reasoning,
     sources, version, archive_permitted)
    VALUES (${fields.join(", ")}, ${r.version}, ${Number(r.archive_permitted)});`;
}
