# Public claim library on Cloudflare

Cloudflare Pages Functions handle reads, HTML and opt-in submissions. A **separate
Worker** handles Cron and Queues; it has no HTTP handler. There is no public
approval endpoint. The normal text and image verification paths do not call
this library, save reports, search past claims, or reuse verdicts.

## Pages and D1

Run commands from `app/`. Provision a dedicated D1 database per environment.
Configure Pages with a `CLAIMS_DB` D1 binding and `migrations_dir = "migrations"`
in the project binding configuration (or configure the binding in the dashboard).
Use a separate preview DB; never connect a preview to production. Apply
`migrations/0001_claim_library.sql` before enabling the routes. With Wrangler and
the binding configured, use `wrangler d1 migrations apply CLAIMS_DB --local` for
local work. A production operator uses `--remote` instead, after reviewing the
migration. No secrets belong in the browser or in configuration files.

Keep `/api/claims`, `/api/claims/*`, `/api/contributions` and `/claims/*` routed
to Pages Functions, not a SPA rewrite. `npm run dev:pages` serves the built
site and Functions with a local D1 database; `npm run dev` proxies `/api` and
`/claims` to it. Use Cloudflare rate limits on submissions and searches;
disable request body and query-string capture in analytics/logs. A public search
box should never populate itself from a private verification.

- `GET /api/claims?q=moon` → `{"claims":[{"id":"…","text":"…","tier":"VERIFIED","as_of_date":"2026-01-01"}]}`.
  Up to 25 current results, newest first. Empty `q` browses; otherwise literal
  substring search over approved canonical text and approved variants only.
  SQLite `lower()` folds ASCII case. Queries are not sent to Workers AI.
- `GET /api/claims/:id` → the claim object directly. `scope`, `variants`,
  reviewed `relations`, optional automated `similar` links, `expired`, current
  version fields, and `history` (newest first) with each version's dates,
  reasoning, sources and observed origins. `GET /claims/:id` serves HTML with
  a canonical link. Missing, pending and withdrawn IDs all return 404.
- `POST /api/contributions` requires `Content-Type: application/json` and
  exactly `{"text":"The Moon orbits Earth.","consent":true}` → `{"received":true}`.
  This acknowledges a pending proposal, **not** publication. Require a separate
  unchecked consent action and a user-reviewed public rewrite, never the raw
  input, screenshot, report or user identity. The API caps the body at 4 KiB,
  normalizes text and accepts only 8–360 characters of plain claim text.
  Invalid input returns 400. The filter rejects common contact details, links,
  markup and attachments; it cannot infer every contextual privacy risk.
- Without D1 the list is empty, details and pages are 404, and submissions
  return 503. Database failures return a generic 503. No in-memory persistence.

## Manual moderation

Only grant trusted reviewers access to D1. Treat queued text and provider drafts
as untrusted. Use the D1 console or Wrangler with the intended environment
explicitly selected. For example:

```sql
SELECT id, text, submitted_at FROM library_contributions ORDER BY submitted_at LIMIT 25;
SELECT id, version, candidate FROM library_drafts ORDER BY created_at LIMIT 25;
SELECT id, version, text FROM library_due LIMIT 25;
```

Reject private, duplicate, unsupported or non-consensual proposals by deleting
their `library_contributions` row by ID. Remove personal details and tracking
parameters. Independently run a fresh verification on the public statement.
Confirm its scope, dates, evidence sufficiency, tier and exact retrieved source
URLs. Check that syndicated reports share an `origin_group`; `related_urls`
must reference other sources in the same version. `origins` records where the
claim was observed, **not** evidence for it. Do not copy raw reports or snippets.
Use `UNVERIFIED` for inadequate evidence. Approve archival only with permission.

Prepare a reviewed JSON file outside the repo, substituting the pending UUID
and actual review dates. This example illustrates the format, not a live review:

```json
{
  "approved_for_publication": true,
  "archive_permitted": false,
  "id": "11111111-1111-4111-8111-111111111111",
  "version": 1,
  "text": "The Moon orbits Earth.",
  "scope": { "entities": ["Moon", "Earth"], "geography": "Global", "from": null, "to": null },
  "variants": ["Earth has a natural satellite."],
  "relations": [],
  "origins": [],
  "as_of_date": "2026-12-01",
  "expires_on": "2027-12-01",
  "tier": "VERIFIED",
  "reasoning": "NASA describes the Moon's orbit around Earth.",
  "sources": [
    {
      "title": "Moon",
      "url": "https://science.nasa.gov/moon/",
      "stance": "supports",
      "published_date": null,
      "origin_group": "NASA",
      "related_urls": []
    }
  ]
}
```

`origins` entries use `{title,url,observed_on}`. `relations` entries use
`{id,kind}` with an existing published UUID and one of `variant_of`,
`originated_from`, `contradicts`, `related_to`, `updates`. Different scope or
meaning requires a separate consenting submission and ID, not a text variant.

```sh
npx --no-install tsx workers/review.ts "$HOME/reviews/reviewed.json" "$HOME/reviews/publish.sql"
wrangler d1 execute CLAIMS_DB --local --file "$HOME/reviews/publish.sql"
```

Use protected paths **outside** the checkout in place of the example paths.
The CLI only validates and generates a single SQL statement; it never connects
to D1. Use `--remote` only for a deliberate production approval with the
matching pending UUID. Insertion and consumption of pending text or drafts are
atomic. Preserve the ID, scope and canonical text for later reviews, increment
`version` by one and provide the entire new snapshot. The database rejects
changed scope, missing consent, future reviews, and already expired snapshots.
Never update a published row in place.

To withdraw, `INSERT INTO library_withdrawals(id) VALUES ('<uuid>');` hides
all versions and inbound discovery links immediately. It is not physical
erasure. Remove any outstanding drafts, review related claims, and verify
cleanup in Vectorize and R2. Use a controlled data-removal migration if legal
erasure is required. Cron purges unreviewed proposals older than 30 days;
without Cron schedule the equivalent D1 deletion manually.

## Optional maintenance Worker

Use `workers/library.ts` as the module entry point for a separate Cloudflare
Worker. Example **separate** configuration relative to `app/`; omit
unused blocks. Bind the same D1 database as Pages. Configure a dead-letter
queue and monitor failed runs, pending drafts and due backlog.

```toml
name = "claim-library-maintenance"
main = "workers/library.ts"
compatibility_date = "2026-12-01"
workers_dev = false

[triggers]
crons = ["17 3 * * *"]

[[d1_databases]]
binding = "CLAIMS_DB"
database_name = "claim-library"
database_id = "<D1 UUID>"

[[queues.producers]]
binding = "RECHECK_QUEUE"
queue = "claim-rechecks"

[[queues.consumers]]
queue = "claim-rechecks"
max_batch_size = 1
max_retries = 3
dead_letter_queue = "claim-rechecks-dead"

[ai]
binding = "AI"

[[vectorize]]
binding = "CLAIMS_INDEX"
index_name = "public-claims"

[[r2_buckets]]
binding = "EVIDENCE_BUCKET"
bucket_name = "permitted-evidence"
```

- Expiry uses UTC and takes effect even without Cron. Overdue claims leave
  search and discovery but keep a dated, `noindex` history page. Cron sends
  up to 20 `{id,version}` jobs per run. Configure the Worker with the same
  verification settings and provider secrets as Pages via Cloudflare's secret
  manager **only if enabling rechecks**. These jobs incur provider charges.
  The consumer reloads approved text from D1, performs fresh verification and
  stages a private candidate. Duplicate or superseded results cannot replace
  a review. Delete an unsatisfactory draft to let Cron retry. A human must
  publish every revision. Without a queue, review `library_due` manually.
- For semantic discovery bind a dedicated 384-dimensional cosine Vectorize
  index as `CLAIMS_INDEX` on **both** Worker and Pages. Only the Worker needs
  `AI`. It embeds up to 20 approved, current statements per run with
  `@cf/baai/bge-small-en-v1.5`. Pages queries by ID and rechecks matches
  against D1; missing Vectorize leaves lexical search and reviewed links intact.
- A private `EVIDENCE_BUCKET` stores at most five explicitly permitted citation
  metadata snapshots per run under `approved/<id>/<version>.json`. No external
  page content, screenshots or raw evidence uploads. Keep public access off.
  Cron also removes withdrawn artifacts and expired/withdrawn vectors in
  batches. Adjust schedule for volume. When replacing a bucket or index, reset
  its corresponding `library_archived` or `library_indexed` tracking rows.

## Rate limiting the paid routes

Pages Functions cannot bind Cloudflare's rate limiter directly, so
`workers/rateLimiter.ts` is a separate Worker with no public route that wraps
it. Deploy it with its own configuration, then uncomment the `RATE_LIMITER`
service binding in `wrangler.toml`. `/api/verify/text` and `/api/verify/image`
then allow each client (a SHA-256 of its IP, never the address) the configured
number of checks per period and return 429 beyond it. Without the binding, or
if the limiter fails, requests are allowed. The call uses one of the 50 Pages
subrequests, which the pipeline reserves automatically.

```toml
name = "bullshit-rate-limiter"
main = "workers/rateLimiter.ts"
compatibility_date = "2026-12-01"
workers_dev = false

[[ratelimits]]
name = "VERIFY_LIMIT"
namespace_id = "1001"
simple = { limit = 10, period = 60 }
```

## Offline validation and regression export

Use Node 22.17+ with installed app dependencies. No account, network,
credentials or deployed services are needed for these checks:

```sh
npm test -- functions/_lib/library.test.ts
npx --no-install tsc -p workers/tsconfig.json --noEmit
npm run build
```

The tests run the migration against in-memory SQLite with fake Cloudflare
bindings. To export candidate checks, run `wrangler d1 execute CLAIMS_DB
--local --file workers/regression.sql --json` against your chosen fixture DB.
Each `candidate` column is a JSON string. Review dates, scope, labels and
catastrophic-error criteria before adding cases to `evals/golden_cases.json`.
No automatic training, evaluation updates or verdict reuse.
