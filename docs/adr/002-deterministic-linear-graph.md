# ADR-002: Deterministic Linear Workflow

- **Status:** Accepted
- **Date:** 2026-12-11 (originally a LangGraph `StateGraph`; ported to Pages Functions by ADR-006)
- **Amended by:** ADR-007, which allows one bounded, code-decided repeat of `retrieve_evidence` and `evaluate_claims` for a claim the first pass left unsettled

## Context

Open-ended ReAct / tool-calling agent loops can skip search retrieval, hallucinate answers from parametric memory, or loop unpredictably when verifying controversial claims.

## Decision

Implement the verification pipeline in `app/functions/_lib/workflow.ts` as a strictly linear sequence of four stages:

`atomize_claims -> retrieve_evidence -> evaluate_claims -> synthesize_report`

Every claim is forced through retrieval and grounded evaluation. Within `retrieve_evidence` and `evaluate_claims`, per-claim concurrency (`Promise.allSettled` and a bounded connection queue) runs with explicit fault isolation so an upstream failure on one claim degrades only that claim to `UNVERIFIED`. Investigation modes change only the bounded number of searches per claim, never the stage order.

## Consequences

- Predictable latency, token cost, subrequest count and auditability across all requests.
- Impossible for the model to bypass search or jump directly to a verdict.
- Enforced mechanically by `app/functions/_lib/pipeline.test.ts` and `investigation.test.ts`, which assert the executed stage order for every mode.
