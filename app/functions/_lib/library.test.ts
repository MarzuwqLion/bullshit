import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fromLibrary } from "../../scripts/library-candidates";
import { publicationSql } from "../../workers/approval";
import worker, { recheck } from "../../workers/library";
import { onRequestGet as list } from "../api/claims";
import { onRequestGet as detail } from "../api/claims/[id]";
import { onRequestPost } from "../api/contributions";
import { onRequestGet as page } from "../claims/[id]";
import { getClaim, type LibraryEnv, searchClaims } from "./library";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const migration = readFileSync(new URL("../../migrations/0001_claim_library.sql", import.meta.url), "utf8");
const regression = readFileSync(new URL("../../workers/regression.sql", import.meta.url), "utf8");
let db: InstanceType<typeof DatabaseSync>;

// Run the same SQL and triggers as D1, with a small async adapter for its API.
const bindings = {
  prepare(sql: string) {
    const statement = db.prepare(sql);
    let args: SQLInputValue[] = [];
    return {
      bind(...values: SQLInputValue[]) {
        args = values;
        return this;
      },
      async run() {
        return statement.run(...args);
      },
      async all() {
        return { results: statement.all(...args) };
      },
      async first(column: string) {
        return statement.get(...args)?.[column] ?? null;
      },
    };
  },
};
const env: LibraryEnv = { CLAIMS_DB: bindings as unknown as D1Database };
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(migration);
});
afterEach(() => db.close());

const text = "The Moon orbits Earth.";
const input = { text, consent: true };
function post(payload: unknown, bindings: LibraryEnv = env, type = "application/json") {
  const request = new Request("https://example.org/api/contributions", {
    method: "POST",
    headers: { "content-type": type },
    body: JSON.stringify(payload),
  });
  return onRequestPost({ request, env: bindings } as Parameters<typeof onRequestPost>[0]);
}
function context(id: string, bindings: LibraryEnv = env) {
  return {
    request: new Request(`https://example.org/claims/${id}?q=Moon`),
    params: { id },
    env: bindings,
  } as Parameters<typeof page>[0];
}
function review(id: string) {
  return {
    approved_for_publication: true,
    id,
    version: 1,
    text,
    scope: { entities: ["Moon", "Earth"], geography: "Global", from: null, to: null },
    variants: ["Earth has a natural satellite."],
    origins: [{ title: "Lecture", url: "https://example.org/lecture", observed_on: "2020-01-01" }],
    as_of_date: "2020-01-01",
    expires_on: "2090-01-01",
    tier: "VERIFIED",
    reasoning: "Astronomers' observations. <script>bad()</script>",
    sources: [
      { title: "Orbit & position", url: "https://science.nasa.gov/moon/", stance: "supports", published_date: null },
    ],
  };
}
async function submit() {
  expect(await (await post(input)).json()).toEqual({ received: true });
  return db.prepare("SELECT id FROM library_contributions ORDER BY rowid DESC").get()!.id as string;
}

it("provides empty read-only fallbacks when D1 is unbound", async () => {
  const ctx = context(crypto.randomUUID(), {});
  expect(await (await list(ctx)).json()).toEqual({ claims: [] });
  expect((await detail(ctx)).status).toBe(404);
  expect((await page(ctx)).status).toBe(404);
  expect((await post(input, {})).status).toBe(503);
});

it("accepts only normalized public text with explicit consent and no attachment or extra field", async () => {
  for (const payload of [
    { text },
    { text, consent: "true" },
    { text, consent: false },
    { ...input, image: "bytes" },
    { ...input, extracted_text: "private" },
    { ...input, report_id: "private" },
    ...[
      "a",
      "x".repeat(5000),
      "A private\nmessage",
      "Visit https://example.org",
      "Write to me@example.org",
      "Call 555-123-4567",
      "See <b>markup</b>",
      "data:image/png;base64,abcdef",
    ].map(text => ({ text, consent: true })),
  ])
    expect((await post(payload)).status).toBe(400);
  expect((await post(input, env, "multipart/form-data")).status).toBe(400);
  expect((await post({ text: "  The   Moon orbits Earth.  ", consent: true })).status).toBe(200);
  expect(db.prepare("SELECT text, consent FROM library_contributions").all()).toEqual([{ text, consent: 1 }]);
  expect(await searchClaims(env, "")).toEqual([]);
});

it("requires a consenting submission, a human decision and eligible reviewed evidence", async () => {
  expect(() => db.exec(publicationSql(review(crypto.randomUUID())))).toThrow("missing consent");
  const id = await submit();
  const row = review(id);
  expect((await detail(context(id))).status).toBe(404);
  expect(() => publicationSql({ ...row, approved_for_publication: false })).toThrow();
  expect(() => publicationSql({ ...row, sources: [] })).toThrow();
  expect(() => publicationSql({ ...row, sources: [{ ...row.sources[0], url: "javascript:bad()" }] })).toThrow();
  expect(() => db.exec(publicationSql({ ...row, version: 2 }))).toThrow("predecessor");
  db.exec(publicationSql(row));
  expect(db.prepare("SELECT * FROM library_contributions").all()).toEqual([]);
  expect(() => db.exec("UPDATE library_versions SET tier = 'MIXED'")).toThrow("append");
  expect(() => db.exec(publicationSql({ ...row, version: 2, text: "Something else entirely." }))).toThrow("scope");
});

it("searches approved text and variants only, returns dated history and escapes the HTML page", async () => {
  const id = await submit();
  const row = review(id);
  db.exec(publicationSql(row));
  const ctx = context(id);
  const { as_of_date, tier } = row;
  expect(await (await list(ctx)).json()).toEqual({ claims: [{ id, text, as_of_date, tier }] });
  expect(await searchClaims(env, "SATELLITE")).toHaveLength(1);
  for (const term of ["%", "_", "Lecture", "nasa.gov", "Astronomers", "Global"]) {
    expect(await searchClaims(env, term)).toEqual([]);
  }
  db.exec(publicationSql({ ...row, version: 2, as_of_date: "2021-01-01", tier: "UNVERIFIED", sources: [] }));
  const claim = await (await detail(ctx)).json();
  expect(claim).toMatchObject({ id, version: 2, scope: row.scope, tier: "UNVERIFIED", sources: [] });
  expect(claim).toMatchObject({ history: [{ version: 2 }, { version: 1, sources: row.sources }] });
  const html = await (await page(ctx)).text();
  expect(html).toContain(`rel="canonical" href="https://example.org/claims/${id}"`);
  expect(html).toContain("<time>2020-01-01</time>");
  expect(html).toContain("Orbit &amp; position");
  expect(html).not.toContain("<script>");
  expect(JSON.parse(String(db.prepare(regression).get()!.candidate))).toMatchObject({
    id: `library-${id}-v2`,
    expected_overall_tier: ["UNVERIFIED"],
    input: text,
  });
  const queue = fromLibrary([{ success: true, results: db.prepare(regression).all() }]);
  expect(queue.cases).toMatchObject([
    {
      family: `library-${id}`,
      expect_abstention: true,
      expected_claims: [{ tiers: ["UNVERIFIED"] }],
    },
  ]);
});

it("indexes only approved claims, archives by permission and filters withdrawn and unknown neighbors", async () => {
  const a = await submit();
  db.exec(publicationSql({ ...review(a), archive_permitted: true }));
  const b = await submit();
  db.exec(
    publicationSql({ ...review(b), text: "A different public statement.", relations: [{ id: a, kind: "variant_of" }] }),
  );
  const pending = await submit();
  const run = vi.fn(async (_model: string, _batch: { text: string[] }) => ({ data: [[0], [1]] }));
  const queryById = vi.fn(async () => ({ matches: [a, b, pending].map(id => ({ id, score: 1 })) }));
  const index = { queryById, upsert: vi.fn(), deleteByIds: vi.fn() };
  const bucket = { put: vi.fn(), delete: vi.fn() };
  const services = { ...env, AI: { run }, CLAIMS_INDEX: index, EVIDENCE_BUCKET: bucket } as unknown as LibraryEnv;
  await worker.scheduled({} as ScheduledController, services);
  expect(run.mock.calls[0][1].text.sort()).toEqual([text, "A different public statement."].sort());
  expect(index.upsert).toHaveBeenCalledOnce();
  expect(bucket.put).toHaveBeenCalledOnce();
  expect(bucket.put.mock.calls[0][0]).toBe(`approved/${a}/1.json`);
  expect((await getClaim(services, a))?.similar).toEqual([{ id: b, text: "A different public statement." }]);
  expect((await getClaim(services, b))?.relations).toEqual([{ id: a, kind: "variant_of", text }]);
  db.prepare("INSERT INTO library_withdrawals (id) VALUES (?)").run(a);
  expect(await getClaim(services, a)).toBeNull();
  expect(await getClaim(services, b)).toMatchObject({ similar: [], relations: [] });
  run.mockClear();
  await worker.scheduled({} as ScheduledController, services);
  expect(run).not.toHaveBeenCalled();
  expect(index.deleteByIds).toHaveBeenCalledWith([a]);
  expect(bucket.delete).toHaveBeenCalledWith(`approved/${a}/1.json`);
});

it("expires on the UTC boundary, rechecks once and never publishes the draft automatically", async () => {
  const id = await submit();
  const row = review(id);
  db.exec(publicationSql(row));
  db.function("date", { deterministic: true }, value => (value === "now" ? row.expires_on : value));
  expect(await searchClaims(env, "")).toEqual([]);
  expect(db.prepare(regression).all()).toEqual([]);
  expect(await (await page(context(id))).text()).toContain("Review overdue");
  const job = { id, version: 1 };
  const sendBatch = vi.fn();
  await worker.scheduled({} as ScheduledController, { ...env, RECHECK_QUEUE: { sendBatch } });
  expect(sendBatch).toHaveBeenCalledWith([{ body: job }]);
  const verify = vi.fn(async () => ({
    report: {
      as_of_date: row.expires_on,
      extracted_text: "not for storage",
      claims: [{ text, tier: "UNVERIFIED", sources: [], reasoning: "Review candidate." }],
    },
  }));
  for (let i = 0; i < 2; i++) await recheck(env, job, verify as unknown as Parameters<typeof recheck>[2]);
  expect(verify).toHaveBeenCalledOnce();
  const draft = String(db.prepare("SELECT candidate FROM library_drafts").get()!.candidate);
  expect(draft).toContain("Review candidate.");
  expect(draft).not.toContain("not for storage");
  expect(await getClaim(env, id)).toMatchObject({ expired: true, version: 1, tier: "VERIFIED" });
  db.exec(publicationSql({ ...row, version: 2, as_of_date: row.expires_on, expires_on: "2091-01-01" }));
  expect(db.prepare("SELECT * FROM library_drafts").all()).toEqual([]);
  expect(await getClaim(env, id)).toMatchObject({ expired: false, version: 2 });
});

it("discards an in-flight recheck if the reviewer withdraws the claim", async () => {
  const id = await submit();
  const row = review(id);
  db.exec(publicationSql(row));
  db.function("date", { deterministic: true }, value => (value === "now" ? row.expires_on : value));
  const verify = vi.fn(async () => {
    db.prepare("INSERT INTO library_withdrawals (id) VALUES (?)").run(id);
    return { report: { as_of_date: row.expires_on, claims: [] } };
  });
  await recheck(env, { id, version: 1 }, verify as unknown as Parameters<typeof recheck>[2]);
  expect(verify).toHaveBeenCalledOnce();
  expect(db.prepare("SELECT * FROM library_drafts").all()).toEqual([]);
  expect(await getClaim(env, id)).toBeNull();
});
