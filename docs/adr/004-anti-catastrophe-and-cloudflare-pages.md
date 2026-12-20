# ADR-004: Anti-Catastrophe Guardrails & Cloudflare Pages Functions Runtime

- **Status:** Accepted
- **Date:** 2026-12-14
- **Amended by:** ADR-007, which replaces "two distinct domains or one high-trust domain" with source tiers and extends the blocklist. The overall verdict caps are unchanged.

## Context

1. Even with strict JSON output and URL grounding, a naive fact-checking pipeline can produce catastrophically wrong verdicts in three real-world failure modes:
   - **Truth sandwiches:** Averaging 3 trivial true setup claims (`98, 98, 98`) with 1 blatant fabricated claim (`2`) yields a mean of `74` (`MOSTLY_TRUE`).
   - **Satire / social-echo retrieval:** Without domain filtering and corroboration rules, Tavily can retrieve satire sites (`theonion.com`, `babylonbee.com`) or social echo chambers (`reddit.com`) that repeat a hoax verbatim, causing Jev to score the hoax `VERIFIED`.
   - **Debunk snippet truncation:** Short 800-character snippets can cut off a fact-check article right after it quotes the viral false claim, flipping perceived polarity.
2. To host the entire application (React UI, compressed background videos, and `/api/*` verification endpoints) on a single **Cloudflare Pages** deployment with zero separate backend server, the deterministic 4-stage pipeline must also run natively on Cloudflare Pages Functions (V8 isolates using TypeScript + Zod + standard `fetch`).

## Decision

1. Implement the full 4-stage verification engine in `app/functions/_lib/` and expose `/api/health`, `/api/verify/text`, and `/api/verify/image` via `app/functions/api/`, preserving all invariants from ADR-001 through ADR-003.
2. Enforce three anti-catastrophe guardrails programmatically in `app/functions/_lib/workflow.ts` and `domainPolicy.ts`:
   - **Asymmetric overall verdict cap:** If any claim is `FALSE`, cap `overall_score <= 39` (`MISLEADING` or `FALSE`); if any claim is `MISLEADING`, cap `overall_score <= 59`.
   - **Domain blocklist & corroboration cap:** Exclude satire/social-echo domains (`BLOCKED_DOMAINS`) from Tavily queries and post-retrieval filtering, and require either `>= 2` distinct non-blocked domains or `>= 1` high-trust domain (`.gov`, `.edu`, wire/fact-check/official docs) to award `VERIFIED (80+)`; otherwise cap at `79` (`MOSTLY_TRUE`).
   - **Longer excerpts & debunk-aware prompts:** Capture up to `1800` characters per snippet and explicitly instruct Jev that articles quoting rumors to debunk them refute the claim.
3. Add a live evaluation runner (`app/scripts/run-evals.ts`) against `evals/golden_cases.json` measuring Pass Rate, **Catastrophic Error Rate (CER)**, Abstention Accuracy, and Brier Score.

## Consequences

- The entire site deploys to Cloudflare Pages (`Root directory: app`, `Build command: npm run build`, `Output directory: dist`) using only environment secrets (`OPENAI_API_KEY`, `TAVILY_API_KEY`, `TYPESAFE_API_KEY`).
- Mechanical Vitest tests in `app/functions/_lib/pipeline.test.ts` enforce every anti-catastrophe guardrail in CI.
