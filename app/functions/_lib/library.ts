import {
  type ClaimSummary,
  claimId,
  originsSchema,
  relationsSchema,
  scopeSchema,
  sourcesSchema,
  variantsSchema,
} from "./librarySchemas";

export interface RecheckJob {
  id: string;
  version: number;
}

export interface LibraryEnv {
  CLAIMS_DB?: Pick<D1Database, "prepare">;
  CLAIMS_INDEX?: Pick<Vectorize, "queryById" | "upsert" | "deleteByIds">;
  AI?: Pick<Ai, "run">;
  EVIDENCE_BUCKET?: Pick<R2Bucket, "put" | "delete">;
  RECHECK_QUEUE?: Pick<Queue<RecheckJob>, "sendBatch">;
}

interface HistoryRow extends ClaimSummary {
  version: number;
  expires_on: string;
  expired: number;
  approved_at: string;
  reasoning: string;
  sources: string;
  scope: string;
  variants: string;
  origins: string;
  relations: string;
}

export async function searchClaims({ CLAIMS_DB: db }: LibraryEnv, query: string) {
  if (!db) return [];
  // Literal substring matching, including '%' and '_'. Never embed user queries.
  const { results } = await db
    .prepare(`
    SELECT id, text, tier, as_of_date FROM library_current
    WHERE instr(lower(text), lower(?)) OR EXISTS (
      SELECT 1 FROM json_each(variants) WHERE instr(lower(value), lower(?))
    ) ORDER BY as_of_date DESC, id LIMIT 25
  `)
    .bind(query, query)
    .all<ClaimSummary>();
  return results;
}

async function neighbors(index: LibraryEnv["CLAIMS_INDEX"], id: string): Promise<string[]> {
  if (!index) return [];
  try {
    const { matches } = await index.queryById(id, { topK: 6 });
    return matches
      .filter(m => m.id !== id && m.score >= 0.75 && claimId.safeParse(m.id).success)
      .map(m => m.id)
      .slice(0, 5);
  } catch {
    return []; // Optional discovery must not affect the published record.
  }
}

export async function getClaim(env: LibraryEnv, id: string) {
  const db = env.CLAIMS_DB;
  if (!db || !claimId.safeParse(id).success) return null;
  const { results } = await db
    .prepare(`
    SELECT *, expires_on <= date('now') AS expired FROM library_history
    WHERE id = ? ORDER BY version DESC
  `)
    .bind(id)
    .all<HistoryRow>();
  const latest = results[0];
  if (!latest) return null;

  const relations = relationsSchema.parse(JSON.parse(latest.relations));
  const similar = latest.expired ? [] : await neighbors(env.CLAIMS_INDEX, id);
  const ids = [...relations.map(r => r.id), ...similar];
  // Treat every reference (including stale vectors) as untrusted until re-read.
  const links = ids.length
    ? (
        await db
          .prepare(`
    SELECT id, text FROM library_current WHERE id IN (SELECT value FROM json_each(?))
  `)
          .bind(JSON.stringify(ids))
          .all<{ id: string; text: string }>()
      ).results
    : [];
  const textById = new Map(links.map(row => [row.id, row.text]));
  const history = results.map(row => ({
    version: row.version,
    tier: row.tier,
    as_of_date: row.as_of_date,
    expires_on: row.expires_on,
    approved_at: row.approved_at,
    reasoning: row.reasoning,
    sources: sourcesSchema.parse(JSON.parse(row.sources)),
    origins: originsSchema.parse(JSON.parse(row.origins)),
  }));
  return {
    id,
    text: latest.text,
    ...history[0],
    expired: Boolean(latest.expired),
    scope: scopeSchema.parse(JSON.parse(latest.scope)),
    variants: variantsSchema.parse(JSON.parse(latest.variants)),
    relations: relations.filter(r => textById.has(r.id)).map(r => ({ ...r, text: textById.get(r.id)! })),
    similar: similar
      .filter(key => textById.has(key) && !relations.some(r => r.id === key))
      .map(key => ({ id: key, text: textById.get(key)! })),
    history,
  };
}

export type PublicClaim = NonNullable<Awaited<ReturnType<typeof getClaim>>>;
