# ADR-001: Decoupled Ingestion Layer

- **Status:** Accepted
- **Date:** 2026-12-11 (paths updated for the Cloudflare-only runtime in ADR-006)

## Context

Users submit both raw text and screenshots of social media posts, articles, or headlines. Screenshots contain heavy UI chrome (like counts, timestamps, handles, navigation bars, battery icons, watermarks). If a single vision-LLM call simultaneously extracts text and evaluates truthfulness, visual/layout cues bias the truth score and make text vs. screenshot verification paths inconsistent.

## Decision

Isolate all input ingestion inside `app/functions/_lib/ingestion.ts` behind pure extraction functions (`extractFromText`, `extractFromImage`) that produce an `ExtractedInput` contract. Ingestion is strictly forbidden from importing the workflow, search clients, or Jev scoring clients, and never evaluates truthfulness.

## Consequences

- Both text and screenshot inputs converge onto the exact same deterministic pipeline.
- Prompt-injection or UI noise in a screenshot is normalized before claim atomization and can be inspected independently via `VerificationReport.extracted_text`.
- Enforced mechanically by `app/functions/_lib/pipeline.test.ts`.
