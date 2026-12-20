# ADR-003: Hybrid TypeSafe Jev Scoring with Mandatory Evidence-Sufficiency Gate

- **Status:** Accepted
- **Date:** 2026-12-11
- **Amended by:** ADR-007, which moves the judgment of publisher authority from the sufficiency prompt to code. The gate itself is unchanged.

## Context

Standard generative LLMs produce poorly calibrated, verbose confidence numbers when asked to score claim truthfulness, whereas TypeSafe Jev (`jev-latest`) is a fast, non-generative System One model built for typed probabilistic decisions (`Noul`, `Choice`). However:
1. Jev cannot generate text (so GPT-4o is still required for vision extraction, claim atomization, and human-readable reasoning).
2. Independent calibration audits (Sys1Cal-v1, Meng 2026, and arXiv:2612.07552) show that:
   - `Noul` probabilities are substantially better calibrated than `Choice`.
   - Jev can remain overconfident even when supporting evidence is absent from the input.

## Decision

1. Use GPT-4o for vision ingestion, atomic claim decomposition, and concise grounded explanations.
2. Use TypeSafe Jev `Noul` for checkability filtering, `evidence_sufficient`, and `claim_truth`, and `Choice` for per-source stance (`supports` | `refutes` | `context` | `irrelevant`).
3. Enforce a deterministic programmatic gate: if Tavily returns zero sources, zero non-irrelevant sources survive, or `evidence_sufficiency < evidence_sufficiency_threshold`, override Jev's `claim_truth` by forcing `tier = UNVERIFIED` and capping `truth_score <= unverified_max_score`.
4. Support configurable logit temperature scaling (`JEV_TEMPERATURE`) and record label-only calibration events through `TelemetrySinkPort` so calibration can be refined on labeled data without changing pipeline logic.

## Consequences

- Combines fast probabilistic scoring with strict anti-speculation safety.
- Future agents must NOT remove the `evidence_sufficiency` gate even if Jev accuracy improves.
- Enforced mechanically by `app/functions/_lib/pipeline.test.ts` and `investigation.test.ts`.
