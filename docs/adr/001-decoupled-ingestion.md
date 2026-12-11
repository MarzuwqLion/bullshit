# ADR-001: Decoupled Ingestion Layer

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

Users submit both raw text and screenshots of social media posts, articles, or headlines. Screenshots contain heavy UI chrome (like counts, timestamps, handles, navigation bars, battery icons, watermarks). If a single vision-LLM call simultaneously extracts text and evaluates truthfulness, visual/layout cues bias the truth score and make text vs. screenshot verification paths inconsistent.

## Decision

Isolate all input ingestion inside `backend/app/ingestion/extractor.py` behind pure extraction functions (`extract_from_text`, `extract_from_image`) that produce an `ExtractedInput` contract. The ingestion package is strictly forbidden from importing verification graph nodes, search clients, or Jev scoring clients.

## Consequences

- Both text and screenshot inputs converge onto the exact same deterministic LangGraph pipeline.
- Prompt-injection or UI noise in a screenshot is normalized before claim atomization and can be inspected independently via `VerificationReport.extracted_text`.
- Enforced mechanically by `backend/tests/test_architecture.py`.
