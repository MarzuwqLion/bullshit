# ADR-006: Cloudflare as the Only Runtime

- **Status:** Accepted
- **Date:** 2026-12-17
- **Supersedes:** the Python/FastAPI reference implementation referenced by ADR-001 to ADR-003

## Context

ADR-004 ported the verification pipeline to Cloudflare Pages Functions so the whole product could be hosted on Cloudflare. The Python/FastAPI/LangGraph backend stayed as a parallel implementation. Over time the two copies drifted silently:

- Both reported `PROMPT_VERSION` `v1.4.0`, but only the Pages prompts were debunk-aware.
- The schema check compared Pydantic field names with `app/src/types.ts`, not with the Zod schemas production actually validates against.
- Behavior such as the undated-source reader signal existed on one side only.
- The claim library, maintenance Worker, share target and evaluation tooling only ever existed on Cloudflare.

Two implementations of a safety-critical pipeline double the review and test burden and make it unclear which one is authoritative.

## Decision

1. Production and development both run on Cloudflare: Pages for the UI and `/api/*` Functions, a separate Worker for library Cron and Queues, plus D1, Vectorize, Workers AI, R2 and Queues where configured.
2. Delete `backend/`, `scripts/check_schema_sync.py` and the Python CI job. Behavior and tests that existed only in Python were ported to `app/functions/_lib/` first: the undated-source signal, mixed-verdict review grounding, and telemetry through `TelemetrySinkPort`.
3. `app/functions/_lib/schemas.ts` (Zod) is the single API contract. `app/src/types.ts` only re-exports inferred types, and an architecture test forbids the UI from importing server runtime code.
4. Local development uses `npm run dev:pages` (Wrangler, local D1) behind the Vite dev proxy instead of FastAPI.

## Consequences

- One pipeline, one contract, one verification loop (`npm run verify`).
- Invariants from ADR-001 to ADR-005 still apply unchanged; only their file locations moved.
- The pipeline stays within the Pages 50-subrequest budget enforced in `workflow.ts`; new provider calls must fit that budget.
- Calibration telemetry goes to Workers Logs when `TELEMETRY=console`, holding labels, scores and counts only.
