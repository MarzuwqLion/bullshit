# AGENTS.md — Bullshit Fact-Checking Software Factory

This repository is built as a **software factory**: every module, schema, test and architectural boundary is the canonical pattern for future contributors and AI agents. The whole product runs on **Cloudflare** (Pages, Pages Functions, Workers, D1, Vectorize, Workers AI, R2, Queues). There is no other runtime (ADR-006). Follow these rules before editing or extending the codebase.

All application code lives in `app/`; run commands from there.

## Non-Negotiable Architectural Invariants

1. **Decoupled ingestion (`functions/_lib/ingestion.ts`)**
   - Handles raw text normalization and vision screenshot transcription ONLY.
   - It MUST NEVER import the workflow, Jev or Tavily clients, and MUST NEVER evaluate truthfulness.
   - Rationale: [ADR-001](docs/adr/001-decoupled-ingestion.md).

2. **Deterministic linear workflow (`functions/_lib/workflow.ts`)**
   - `workflow.ts` only orchestrates; stage logic lives in `retrieval.ts`, `evaluation.ts` and `synthesis.ts`.
   - Exactly four stages in order: `atomize_claims -> retrieve_evidence -> evaluate_claims -> synthesize_report`.
   - No autonomous tool-calling loops or routing that can skip retrieval or evaluation. Investigation modes change only the bounded number of searches.
   - Code, not the atomizer, decides whether a factual statement went unchecked. `coverage.ts` sets aside the statements no extracted claim accounts for, and they are scored in the one checkability call. Those that pass are listed in `unchecked_statements`, are never searched or rated, and cap the overall score at 79.
   - The only repetition allowed is one bounded second pass: a claim the first pass left unsettled (withheld for lack of evidence, rated `MIXED`, rated `FALSE` without corroboration, or rated while both directions are corroborated) may repeat `retrieve_evidence` and `evaluate_claims` once. Withheld claims take the budget first. Code decides it from the first outcome, never a model, and only while `requestPlan.secondPasses` finds room in the budget.
   - Every request must fit the Pages 50-subrequest budget reserved by `requestPlan`.
   - Rationale: [ADR-002](docs/adr/002-deterministic-linear-graph.md), [ADR-007](docs/adr/007-source-tiers-and-bounded-second-pass.md), [ADR-008](docs/adr/008-unchecked-statements-and-contested-sources.md).

3. **Programmatic evidence and URL guardrails (`evaluation.ts`, `verdicts.ts`, `schemas.ts`, `domainPolicy.ts`, `genealogy.ts`)**
   - TypeSafe Jev (`jev-latest`) scores `evidence_sufficient` (`Noul`), `claim_truth` (`Noul`) and per-source stances (`Choice`).
   - A deterministic gate MUST force `tier = UNVERIFIED` and cap `truth_score <= unverifiedMaxScore` whenever no relevant direct evidence survives OR `evidence_sufficiency < evidenceSufficiencyThreshold`.
   - Source tiers (`reference`, `established`, `unknown`, `low`) and the blocklist are assigned by code in `domainPolicy.ts` from the URL. Prompts must not ask a model to judge a publisher's authority.
   - `VERIFIED` requires a supporting `reference` source, or `established` publishers from two estimated origin groups. `low` sources never count as direct evidence or corroboration.
   - A claim whose sources corroborate both directions keeps the rating the scorer gave it, with a reader note. Code never moves a contested rating towards the middle.
   - Under a cutoff, a source is eligible only when its retriever vouches that the excerpt is the text as it stood by that date (`EvidenceRetrieverPort`). A search provider's first-publication date does not qualify, so `tavilyClient.ts` returns no dates under a cutoff and the claim ends as `historical_gap`.
   - A claim's `kind` (`factual`, `prediction`, `untestable`) only selects reader copy; it never enters scoring.
   - An explanation whose opening contradicts its tier (`contradictsTier`) is replaced by the fallback text and loses its citations.
   - Every `CitedSource.url`, every citation and every inline URL in `reasoning` MUST be one of the URLs retrieved for that claim and use only `http://` or `https://`.
   - The optional independent reviewer can only veto (abstain); it never raises a score. Manipulation signals are reader prompts only and never enter scoring.
   - Rationale: [ADR-003](docs/adr/003-jev-probabilistic-scoring-and-gating.md), [ADR-004](docs/adr/004-anti-catastrophe-and-cloudflare-pages.md), [ADR-005](docs/adr/005-evidence-first-reports.md), [ADR-007](docs/adr/007-source-tiers-and-bounded-second-pass.md), [ADR-008](docs/adr/008-unchecked-statements-and-contested-sources.md).

4. **Single contract and typed ports**
   - `functions/_lib/schemas.ts` (Zod) is the only API contract. The UI uses `src/types.ts`, which only re-exports inferred types. Never redeclare an API type in `src/`; the UI may `import type` from `functions/` but never import server code.
   - Every route validates input with a schema before calling a provider and returns JSON through `functions/_lib/http.ts`. Paid routes call `rejectIfLimited` first.
   - Every provider response is parsed with `functions/_lib/providerSchemas.ts` before use; a malformed answer is a provider failure, never a guess.
   - Every external provider (OpenAI, reviewer, TypeSafe Jev, Tavily, telemetry) sits behind an interface in `functions/_lib/ports.ts` and can be replaced in tests via `PipelineDependencies`.

5. **Versioned prompts and provenance (`functions/_lib/prompts.ts`)**
   - Never hardcode LLM prompts in the workflow or route handlers. Change prompts only in `prompts.ts` and bump `PROMPT_VERSION`.
   - Every `VerificationReport` MUST include `as_of_date` and `pipeline_metadata` (`pipeline_version`, `prompt_version`, model names, and `review_model` when a review ran). `pipeline_version` comes only from `package.json` `version`; bump it for any release that changes verdict behavior.

6. **Fault isolation and privacy**
   - A provider failure on one claim MUST degrade only that claim to `UNVERIFIED` with an explicit `outcome`; it must not fail the whole request.
   - Telemetry (`functions/_lib/telemetry.ts`) and logs MUST NOT contain submitted text, claim text, quotes, image bytes, URLs or generated explanations.
   - The claim library never receives private checks; contributions require explicit consent and human review. Never invent human reviews or benchmark results.

7. **One place for user-facing copy**
   - Outcome badges, summaries and descriptions live in `src/findings.ts`. Components read from it instead of restating outcome wording.

## Repository Map (`app/`)

- `functions/api/` — Pages routes: `health`, `verify/text`, `verify/image`, `feedback`, `claims`, `claims/[id]`, `contributions`; `functions/claims/[id].ts` renders public library pages.
- `functions/_lib/config.ts` — environment variables to `PipelineConfig`; `rateLimit.ts` — optional per-client limit on the paid routes.
- `functions/_lib/schemas.ts`, `librarySchemas.ts` — the Zod contract; `providerSchemas.ts` — the shapes accepted from providers.
- `functions/_lib/ports.ts` — provider interfaces.
- `functions/_lib/prompts.ts` — versioned prompts and `PROMPT_VERSION`.
- `functions/_lib/ingestion.ts` — decoupled extraction.
- `functions/_lib/workflow.ts` — the four-stage orchestrator and the bounded second pass. Stages: `retrieval.ts` (search plans, time scope and tier-aware selection), `evaluation.ts` (`assessClaim` for scoring and gates, `finalizeClaim` for review and grounding), `synthesis.ts` (report and overall verdict). Helpers: `coverage.ts` (statements no claim was extracted for), `verdicts.ts` (tiers, abstentions, URL sanitizing, explanation check), `genealogy.ts`, `domainPolicy.ts` (blocklist, source tiers, corroboration), `adjudication.ts`, `signals.ts`.
- `functions/_lib/openaiAdapter.ts`, `jevClient.ts`, `tavilyClient.ts`, `telemetry.ts` (console or Analytics Engine), `retry.ts` — provider adapters.
- `functions/_lib/library.ts` — D1/Vectorize claim library; `migrations/` holds its D1 schema.
- `functions/_lib/*.test.ts` — architecture invariants, pipeline, investigation, hardening (tiers, selection, second pass, unchecked statements, time scope), report, feedback, library, provider-schema, rate-limit and telemetry tests.
- `workers/` — separate Cron/Queue maintenance Worker (`library.ts`), the rate-limiter Worker (`rateLimiter.ts`) and the offline review CLI.
- `scripts/` — offline evaluation, replay, candidate generation and public comparison tooling.
- `src/` — React + Vite UI consuming `VerificationReport`. `App.tsx` composes screens; `useCheck.ts` owns the check lifecycle and `navigation.ts` the pages; `reportText.ts` builds share, export and feedback text. Each component imports its own `Component.css`; `styles.css` holds only tokens, base controls, the shell and shared patterns.
- `../evals/` — versioned golden cases, the effectiveness set, the harder set and replay fixtures.
- `../docs/adr/` — why the guardrails exist.

## Mandatory Verification Loop

Run from `app/` and confirm it passes before finishing any change:

```powershell
npm run verify
```

`verify` runs Biome (`npm run lint`; `npm run format` applies fixes), the Vitest suite, the production build (UI, Functions and Worker typechecks), `eval:check`, offline `eval:replay`, the Pages Functions compile, the Worker dry-run bundle and the local D1 migration. CI runs the same steps.

## Extension Checklists

**New external provider**
1. Add the interface to `functions/_lib/ports.ts` and an optional field to `PipelineDependencies`.
2. Write the adapter beside the others; parse every response with a schema in `providerSchemas.ts`; wrap calls in `retry.ts`.
3. Count its subrequests in `requestPlan`, including in `secondPasses`, so the 50-subrequest budget still holds; a failure must degrade only the affected claim.
4. Read keys and settings in `config.ts`; document them in `.dev.vars.example` and `wrangler.toml` (never commit secrets).
5. Test with a fake through `PipelineDependencies`, including malformed responses and outages.

**New route**
1. Add a file under `functions/api/`; define request and response schemas in `schemas.ts` (or `librarySchemas.ts`).
2. Validate input before any provider call; return through `http.ts`; call `rejectIfLimited` if it spends paid credits.
3. Add a route test that exercises invalid input without any `fetch`.

**New outcome or tier**
1. Extend the enum in `schemas.ts`; the UI type follows through `src/types.ts`.
2. Add its badge, summary and description to `src/findings.ts`; components must not restate the wording.
3. Decide how `synthesis.ts` caps the overall verdict, and add pipeline and report tests plus a replay fixture in `../evals/replay/` when it changes scoring.