# Moat + Cloudflare Implementation Plan (Continuity Draft)

**Status date:** 2026-12-17  
**Branch / tree:** uncommitted work on `main` (base commit `7f641d7`)  
**Hosting constraint:** Cloudflare Pages + Workers is the only runtime. The Python/FastAPI twin was removed (ADR-006).  
**Distribution constraint:** **no browser extension**. Web app only; optional mobile Web Share Target / PWA share destination.

This document is the resume point if a session hits a usage limit. Prefer reading the working tree over re-deriving intent.

---

## 1. Product differentiation (why this exists)

Bullshit is a **purpose-built verification system**, not a general chat model asked to fact-check.

| Capability | Off-the-shelf AI | Bullshit target |
|---|---|---|
| Roles | One model does research + judgment + prose | Separated: atomize → retrieve → score → explain; deterministic gates |
| Evidence | Optional browsing / citations | Mandatory retrieval; URL grounding; insufficient evidence → `UNVERIFIED` |
| Independence | Domain count ≈ corroboration | Evidence genealogy / origin groups; syndication ≠ independence |
| Uncertainty | Confident answers by default | Explicit abstention outcomes; second-model veto can only abstain |
| Time | “True now” | Optional cutoff + then/now comparison (two fresh checks) |
| Proof | Anecdote | Offline replay, corrected metrics, honest public comparisons |

Architectural invariants still apply (`AGENTS.md`): decoupled ingestion, linear 4-stage graph, Jev gating + URL guardrails, ports/schemas, versioned prompts, fault isolation.

---

## 2. Full moat plan (original 10 items)

### Done or substantially in tree

1. **Evidence genealogy** — fingerprinting, near-duplicates, attribution/syndication hints, origin groups, primary-candidate flags, circular-sourcing signals; Verified requires distinct origin groups or high-trust domain (`genealogy.ts`, `domainPolicy.ts`).
2. **Eval methodology fixes** — claim-level grading; abstention ≠ low false score; Brier on instrumented model probability (not capped aggregate); context not treated as support; screenshots in workload; symmetry requires anchored correct pairs (`scripts/eval-*.ts`, `evals/replay/`).
3. **Bounded adversarial retrieval** — modes `standard` / `deep` / `investigative` with parallel search angles (counterevidence, primary, historical/corrections); Cloudflare **50-subrequest** budget planner (`retrieval.ts`, `workflow.ts` `requestPlan`).
4. **Public claim library (Cloudflare)** — D1 schema + migrations; opt-in `POST /api/contributions` (8–360 chars, consent); public `GET /api/claims`, `GET /api/claims/:id`, SSR `/claims/:id`; moderation via offline SQL generation (`workers/review.ts`, `workers/approval.ts`); Cron/Queue worker for recheck/index/archive (`workers/library.ts`). **No silent reuse of private checks.**
5. **Temporal checks** — `reference_date` cutoff; undated/later exclusion; historical_gap outcome; UI then/now compare (exact wording match only); date mention + publication-date display in evidence trail.
6. **Manipulation cues** — statistics / causality / quotation / narrative **reader prompts only** (never scoring inputs) (`signals.ts`).
7. **Opt-in contribution loop** — separate from privacy-preserving feedback; consent resets on edit; human moderation required before publish.
8. **Independent review (investigative)** — optional second model via `REVIEW_MODEL` / `REVIEW_API_KEY` / `REVIEW_BASE_URL`; blinded evidence; disagreement/unavailable → abstain (not majority vote); `pipeline_metadata.review_model` when used.
9. **Distribution (no extension)** — local PNG correction cards; text share/copy; PWA manifest + scoped `share-worker.js` handoff (`/?incoming=uuid` → editable draft, no auto-submit); Library UI; FAQ disclosures.
10. **Prove quality** — offline replay CI; candidate generation + private holdout queues; public-comparison sanitizer (`public-comparison.ts`); FAQ slot for published aggregates only; monthly workflow scaffold (`.github/workflows/benchmark.yml`).

### Explicitly deferred / external (cannot finish in code alone)

- Provision real Cloudflare D1 / Vectorize / R2 / Queues / secrets in a live project.
- Independent human review of ~1000 candidates (queues can be generated; labels cannot be invented).
- Paid live benchmarks vs ChatGPT/Claude/Gemini/Grok with cost/latency.
- Category-weighted model performance (needs labeled outcomes by category).
- True independence of sources (heuristics only; do not claim proof).
- Publishing methodology results until real reviewed comparisons exist (FAQ currently states none published).

### Explicitly cancelled

- **Browser extension** — user rejected; keep web-only + optional installable share target.

---

## 3. UX overhaul (prior plan, preserve)

Already largely in the same uncommitted tree. Do not regress:

- Evidence-first reports; scores demoted under “How we checked”.
- Clear incomplete vs abstention copy.
- Composer research options (mode + cutoff).
- Library / FAQ / Privacy routes.
- Share/copy with opt-in original text; no unsupported prose/links.
- Mobile-safe layout; brand/video studio language.

ADR: `docs/adr/005-evidence-first-reports.md`.

---

## 4. Cloudflare deployment map

| Surface | Role |
|---|---|
| Pages + `app/functions/` | Verify, feedback, health, claims API, contributions, SSR claim pages |
| `app/wrangler.toml` | Pages vars; commented optional bindings (rate limiter, Analytics Engine, D1, Vectorize) |
| `app/wrangler.local.toml` | Local-only D1 for emulator / migrations (not production) |
| `app/migrations/` | D1 schema |
| `app/workers/library.ts` | Separate Worker: cron + queue consumer (no public HTTP) |
| `app/workers/rateLimiter.ts` | Separate Worker: native rate limit reached from Pages over a service binding |
| Secrets | `OPENAI_API_KEY`, `TAVILY_API_KEY`, `TYPESAFE_API_KEY`, optional `REVIEW_*` |
| SPA redirects | `_redirects` only `/faq` and `/library` → SPA (not `/*`) so APIs/SSR/share-target work |

Local smoke:

```powershell
cd app
npm run build
npm run library:local
npm run preview:pages   # e.g. http://127.0.0.1:8794
npm run check:pages
npm run check:worker
```

---

## 5. API / schema contracts (keep in sync)

Verification (`/api/verify/text` JSON, `/api/verify/image` multipart):

- `mode`: `standard` | `deep` | `investigative` (default standard)
- `reference_date`: `YYYY-MM-DD` or null/omitted; non-future
- Report echoes `mode`, `reference_date`; UI withholds result if echo mismatches

`ClaimVerdict.investigation`:

- `searches_attempted`, `searches_failed`, `source_groups`, `signals[]`, `review`, `historical_excluded`

`ClaimOutcome` adds: `historical_gap`, `review_disagreement`, `review_unavailable`

`CitedSource` adds: `origin_group`, `attribution`, `primary_candidate`, `related_urls` (subset of returned URLs)

Library:

- `GET /api/claims?q=` → `{ claims: [{ id, text, tier, as_of_date }] }` (empty if D1 unbound)
- `POST /api/contributions` → exact `{ text, consent: true }` → `{ received: true }`
- Contribution text length **8–360**

Contract: `app/functions/_lib/schemas.ts` (Zod) is the only definition; `app/src/types.ts` re-exports its inferred types.

---

## 6. Eval / benchmark ops

```powershell
cd app
npm run eval:check           # tsc scripts
npm run eval:test            # 22 offline script tests (also covered by npm test)
npm run eval:replay          # strict offline fixtures; network denied
npm run eval:candidates -- --round <name>   # needs EVAL_SPLIT_SEED (≥32 chars)
# optional: --dataset ../evals/difficult-candidates.json --holdout-pct 0
npm run eval:publish -- <comparison-report.json> <release-candidate.json>
```

Offline claim-level benchmark tooling is complete under `app/scripts/` + `evals/` (golden v2.0.0 additive). Human labels, live provider comparisons, and published FAQ aggregates remain external.

Private queues land under `evals/reports/private/` (gitignored via reports).  
Never invent human reviews. Dual approve required before `*.reviewed.json`.  
`public-comparison.ts` strips case IDs / settings / instructions; FAQ loads only `app/src/published/*.json` (create that folder when a real aggregate is approved).

---

## 7. Implementation status checklist

### Complete enough to treat as landed in the working tree

- [x] Investigation modes + cutoffs
- [x] Genealogy + corroboration gate
- [x] Manipulation signals (display-only)
- [x] Optional investigative reviewer / abstain-on-disagreement
- [x] D1 library + contributions + SSR pages + maintenance worker
- [x] UI: options, trail, library, contribution, share cards, share target (no extension)
- [x] Eval score/pipeline/contract/candidate tooling + offline replay
- [x] CI: app build/test + `eval:replay` + Pages/Worker dry-run + local migration
- [x] Benchmark workflow scaffold (offline compare)
- [x] Continuity plan (this file)

### Finish / polish before calling the moat ship “done”

- [x] Offline eval scripts + replay + candidate/holdout tooling (`eval:check` / `eval:test` / `eval:replay`)
- [x] Confirm `app/src/published/` absent until real comparisons exist (FAQ handles empty)
- [x] Re-run full `npm test` after library-candidate polish
- [x] Remove stray empty root `package-lock.json`
- [x] Wrangler scripts pin `4.71.0` for local Node 22.17 compatibility
- [ ] Optional: browser pass on fresh `dev:pages` after latest FAQ/date-trail changes
- [ ] Commit only when user asks (large uncommitted UX + moat tree)

### Mandatory verification loop (`AGENTS.md`)

```powershell
# app/
npm run verify
```

`verify` runs `lint` (Biome), tests, the production build (UI, Functions and Worker typechecks), `eval:check`, `eval:replay`, `check:pages`, `check:worker` and `library:local`.

---

## 8. Resume instructions for next agent

1. Read this file + `AGENTS.md` + `app/workers/README.md`.
2. Do **not** reintroduce a browser extension.
3. Work in the existing uncommitted tree; preserve UX redesign; do not commit/push/deploy unless asked.
4. Prefer Cloudflare-compatible designs (Pages subrequest budget ≤50, D1/R2/Queues/Vectorize).
5. Complete remaining checklist §7, then run the full mandatory verification loop.
6. Be honest in user-facing copy: heuristics ≠ proven independence; empty library / no published comparisons until operators provision and review.
7. No live paid provider calls or secret provisioning unless the user explicitly requests them.

---

## 9. Suggested next product increments (after this tree ships)

1. Operator runbook: create D1, bind Pages, apply migrations, configure secrets, optional Vectorize/AI/R2/Queue worker.
2. Real dual human review of `difficult-candidates` + first control round; keep holdout sealed.
3. One public open-web comparison (cost-capped) with `eval:publish` + FAQ artifact.
4. Category-level reliability report once enough reviewed labels exist.
5. Tighten genealogy with permitted archived evidence metadata (never private uploads).

## 10. Factory hygiene backlog (from audit)

Resolved by the Cloudflare-only consolidation (ADR-006): prompt drift, the schema triangle, the missing undated-source signal, telemetry parity, outcome-copy duplication and outdated `AGENTS.md`/`README`.

Also resolved: Biome lint/format in `verify`; rate limiting on the paid routes; Zod validation of provider responses; the `workflow.ts` / `ReportActions.tsx` / `App.tsx` splits; per-component CSS; an Analytics Engine telemetry sink; `package.json` as the single version source; and the `frontend/` → `app/` rename.
