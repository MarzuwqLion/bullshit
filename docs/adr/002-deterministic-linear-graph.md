# ADR-002: Deterministic Linear LangGraph Workflow

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

Open-ended ReAct / tool-calling agent loops can skip search retrieval, hallucinate answers from parametric memory, or loop unpredictably when verifying controversial claims.

## Decision

Implement the verification pipeline in `backend/app/graph/workflow.py` as a strictly linear LangGraph `StateGraph`:

`START -> atomize_claims -> retrieve_evidence -> evaluate_claims -> synthesize_report -> END`

Every claim is forced through retrieval and grounded evaluation. Within `retrieve_evidence` and `evaluate_claims`, per-claim concurrency (`asyncio.gather`) runs with explicit fault isolation so an upstream failure on one claim degrades only that claim to `UNVERIFIED`.

## Consequences

- Predictable latency, token cost, and auditability across all requests.
- Impossible for the model to bypass search or jump directly to a verdict.
- Enforced mechanically by `backend/tests/test_architecture.py` inspecting the compiled graph's edges.
