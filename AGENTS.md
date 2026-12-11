# AGENTS.md — Bullshit Fact-Checking Software Factory

This repository is built as a **software factory**: every module, schema, test, and architectural boundary acts as the canonical pattern for future contributors and AI agents. Follow these rules strictly before editing or extending the codebase.

## Non-Negotiable Architectural Invariants

1. **Decoupled Ingestion (`backend/app/ingestion/`)**
   - `backend/app/ingestion/` handles raw text normalization and GPT-4o Vision screenshot transcription ONLY.
   - It MUST NEVER import from `app.graph`, `app.services.jev_client`, or `app.services.search_client`, and MUST NEVER evaluate truthfulness.
   - Rationale: See [docs/adr/001-decoupled-ingestion.md](docs/adr/001-decoupled-ingestion.md).

2. **Deterministic Linear Verification Graph (`backend/app/graph/workflow.py`)**
   - The LangGraph `StateGraph` MUST remain a deterministic 4-stage linear sequence:
     `START -> atomize_claims -> retrieve_evidence -> evaluate_claims -> synthesize_report -> END`.
   - Do NOT introduce autonomous tool-calling loops or conditional routing that can skip retrieval or evaluation.
   - Rationale: See [docs/adr/002-deterministic-linear-graph.md](docs/adr/002-deterministic-linear-graph.md).

3. **Programmatic Evidence & URL Guardrails (`backend/app/graph/workflow.py`, `backend/app/schemas.py`)**
   - TypeSafe Jev (`jev-latest`) scores `evidence_sufficient` (`Noul`), `claim_truth` (`Noul`), and per-source stances (`Choice`).
   - Because decision models can stay overconfident without evidence, a deterministic gate MUST force `tier = UNVERIFIED` and cap `truth_score <= unverified_max_score` whenever Tavily returns zero relevant sources OR `evidence_sufficiency < evidence_sufficiency_threshold`.
   - Every URL returned in `CitedSource.url` AND any inline URL appearing in `ClaimVerdict.reasoning` MUST belong to the exact set of Tavily URLs retrieved for that claim and use only `http://` or `https://` schemes.
   - Rationale: See [docs/adr/003-jev-probabilistic-scoring-and-gating.md](docs/adr/003-jev-probabilistic-scoring-and-gating.md).

4. **Strict Port & Schema Contracts (`backend/app/ports.py`, `backend/app/schemas.py`)**
   - All external providers (OpenAI, TypeSafe Jev, Tavily, telemetry) MUST sit behind typed `Protocol` interfaces defined in `backend/app/ports.py`. Never pass untyped `Any` providers into the workflow.
   - Every FastAPI endpoint in `backend/app/main.py` MUST declare an explicit `response_model`.
   - Whenever `backend/app/schemas.py` changes, update `frontend/src/types.ts` and verify contract parity with `scripts/check_schema_sync.py`.

5. **Versioned Prompts & Provenance (`backend/app/prompts/`)**
   - Never hardcode new LLM system prompts inline inside workflow or route handlers. Add or bump versioned prompts in `backend/app/prompts/` and update `PROMPT_VERSION`.
   - Every `VerificationReport` MUST include `as_of_date` and `pipeline_metadata` (`pipeline_version`, `prompt_version`, model names).

6. **Fault Isolation & Privacy**
   - A transient provider failure on one claim MUST degrade only that claim to `UNVERIFIED` with an explicit explanation; it must not crash the entire multi-claim request.
   - Telemetry logs (`backend/app/services/telemetry.py`) MUST NOT persist raw screenshot bytes or PII.

## Repository Map & Extension Points

- `backend/app/config.py` — Pydantic Settings & environment variables.
- `backend/app/schemas.py` — Canonical Pydantic v2 API & domain contracts (source of truth).
- `backend/app/ports.py` — `Protocol` interfaces for all external dependencies.
- `backend/app/prompts/v1.py` — Versioned prompts and `PROMPT_VERSION`.
- `backend/app/ingestion/extractor.py` — Decoupled text/screenshot extraction.
- `backend/app/services/` — Concrete provider adapters (`openai_adapter.py`, `jev_client.py`, `search_client.py`, `telemetry.py`).
- `backend/app/graph/` — LangGraph state (`state.py`) and deterministic workflow (`workflow.py`).
- `backend/app/main.py` — FastAPI routes and dependency injection wiring.
- `backend/tests/test_architecture.py` — Mechanical enforcement of invariants above.
- `backend/tests/test_pipeline.py` — Behavioral pipeline, resilience, and API schema tests.
- `frontend/src/` — React + TypeScript + Vite UI consuming `VerificationReport`.
- `evals/golden_cases.json` — Versioned labeled evaluation cases for regression testing.
- `docs/adr/` — Architecture Decision Records explaining *why* core guardrails exist.

## Mandatory Verification Loop

Run ALL of these commands and confirm zero errors before finishing any change:

```powershell
# Backend lint, static types, and tests (from backend/)
.\.venv\Scripts\ruff.exe check app tests
.\.venv\Scripts\mypy.exe app
.\.venv\Scripts\pytest.exe -v

# Schema parity between backend Pydantic models and frontend TypeScript interfaces (from repo root)
.\backend\.venv\Scripts\python.exe scripts/check_schema_sync.py

# Frontend typecheck and production build (from frontend/)
npm run build
```
