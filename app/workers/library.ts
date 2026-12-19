import { type AppEnv, resolveConfig } from "../functions/_lib/config";
import { extractFromText } from "../functions/_lib/ingestion";
import type { LibraryEnv, RecheckJob } from "../functions/_lib/library";
import { claimId, sourcesSchema } from "../functions/_lib/librarySchemas";
import { runVerificationPipeline } from "../functions/_lib/workflow";

type Env = LibraryEnv & AppEnv;
type Database = NonNullable<LibraryEnv["CLAIMS_DB"]>;

async function syncIndex(db: Database, { AI, CLAIMS_INDEX: index }: Env) {
  if (!index) return;
  const removed = await db
    .prepare(`
    SELECT id FROM library_indexed WHERE id NOT IN (SELECT id FROM library_current) LIMIT 20
  `)
    .all<{ id: string }>();
  if (removed.results.length) {
    const ids = removed.results.map(row => row.id);
    await index.deleteByIds(ids);
    await db
      .prepare("DELETE FROM library_indexed WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(ids))
      .run();
  }
  if (!AI) return;
  // Text is immutable for an ID. Only current, human-approved text is embedded.
  const { results } = await db
    .prepare(`
    SELECT id, text FROM library_current WHERE id NOT IN (SELECT id FROM library_indexed) LIMIT 20
  `)
    .all<{ id: string; text: string }>();
  if (!results.length) return;
  const embeddings = await AI.run("@cf/baai/bge-small-en-v1.5", { text: results.map(row => row.text) });
  const data = "data" in embeddings ? embeddings.data : undefined;
  if (!data || data.length !== results.length) throw new Error("Embedding batch unavailable.");
  await index.upsert(results.map(({ id }, i) => ({ id, values: data[i] })));
  await db
    .prepare("INSERT OR IGNORE INTO library_indexed SELECT value FROM json_each(?)")
    .bind(JSON.stringify(results.map(row => row.id)))
    .run();
}

function artifactKey(row: RecheckJob) {
  return `approved/${row.id}/${row.version}.json`;
}

async function syncArchive(db: Database, { EVIDENCE_BUCKET: bucket }: Env) {
  if (!bucket) return;
  const removed = await db
    .prepare(`
    SELECT id, version FROM library_archived JOIN library_withdrawals USING (id) LIMIT 5
  `)
    .all<RecheckJob>();
  for (const row of removed.results) {
    await bucket.delete(artifactKey(row));
    await db.prepare("DELETE FROM library_archived WHERE id = ? AND version = ?").bind(row.id, row.version).run();
  }
  const { results } = await db
    .prepare(`
    SELECT h.id, h.version, h.as_of_date, h.sources FROM library_history h
    JOIN library_versions v USING (id, version) LEFT JOIN library_archived a USING (id, version)
    WHERE v.archive_permitted = 1 AND a.id IS NULL LIMIT 5
  `)
    .all<RecheckJob & { as_of_date: string; sources: string }>();
  for (const row of results) {
    // Snapshot permitted citation metadata only. Never fetch/copy pages or uploads.
    const sources = sourcesSchema.parse(JSON.parse(row.sources));
    await bucket.put(artifactKey(row), JSON.stringify({ ...row, sources }), {
      httpMetadata: { contentType: "application/json" },
    });
    await db.prepare("INSERT OR IGNORE INTO library_archived VALUES (?, ?)").bind(row.id, row.version).run();
  }
}

async function enqueue(db: Database, { RECHECK_QUEUE: queue }: Env) {
  if (!queue) return;
  const { results } = await db.prepare("SELECT id, version FROM library_due LIMIT 20").all<RecheckJob>();
  if (results.length) await queue.sendBatch(results.map(body => ({ body })));
}

export async function recheck(env: Env, job: RecheckJob, verify = runVerificationPipeline) {
  const db = env.CLAIMS_DB;
  if (!db) throw new Error("Recheck database unavailable.");
  if (!claimId.safeParse(job?.id).success || !Number.isSafeInteger(job.version)) return;
  const text = await db
    .prepare("SELECT text FROM library_due WHERE id = ? AND version = ?")
    .bind(job.id, job.version)
    .first<string>("text");
  if (!text) return; // Duplicate, withdrawn or already superseded.

  // Never reuse a verdict. Run the complete graph on the approved statement;
  // discard the input, original quotes and raw snippets before staging a draft.
  const { report } = await verify(extractFromText(text), resolveConfig(env));
  const candidate = JSON.stringify({
    as_of_date: report.as_of_date,
    pipeline_metadata: report.pipeline_metadata,
    claims: report.claims.map(({ text, tier, outcome, reasoning, sources }) => ({
      text,
      tier,
      outcome,
      reasoning,
      sources: sources.map(({ url, title, stance, published_date, origin_group, related_urls }) => ({
        url,
        title,
        stance,
        published_date,
        origin_group,
        related_urls,
      })),
    })),
  });
  // Recheck eligibility after network I/O. A reviewer may have acted meanwhile.
  await db
    .prepare(`
    INSERT OR IGNORE INTO library_drafts (id, version, candidate)
    SELECT id, version, ? FROM library_due WHERE id = ? AND version = ?
  `)
    .bind(candidate, job.id, job.version)
    .run();
}

export default {
  async scheduled(_event, env) {
    const db = env.CLAIMS_DB;
    if (!db) return;
    const tasks = await Promise.allSettled([
      db.prepare("DELETE FROM library_contributions WHERE submitted_at < datetime('now','-30 days')").run(),
      enqueue(db, env),
      syncIndex(db, env),
      syncArchive(db, env),
    ]);
    if (tasks.some(task => task.status === "rejected")) throw new Error("Library maintenance incomplete.");
  },
  async queue(batch, env) {
    for (const message of batch.messages) {
      try {
        await recheck(env, message.body);
        message.ack();
      } catch {
        message.retry();
      }
    }
  },
} satisfies ExportedHandler<Env, RecheckJob>;
