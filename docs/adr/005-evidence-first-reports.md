# ADR-005: Report evidence coverage separately from truth

Accepted · 2026-12-17 · Extends ADR-003 and ADR-004 on both runtimes.

## Decision

A low internal score on an unverified claim is a safety cap, not contrary
evidence. The reader gets the claim, verdict, explanation and direct sources,
not an overall percentage. Keep a separate count for mixed findings. Empty
input after claim filtering, an empty search, insufficient evidence, and
search or scoring failures each need a distinct recovery path.

- In both runtimes, average only resolved scores, rounding halfway up. No
  resolved scores means `UNVERIFIED` with internal score 0. Keep the 39 and
  59 caps from ADR-004 for false and misleading claims respectively. Otherwise
  any unresolved claim prevents a positive overall verdict and invokes the
  configured unverified cap.
- Context alone does not establish a verdict. A positive or negative verdict
  requires a directly matching stance. Only supporting sources count toward
  corroboration. Publisher grouping by hostname is a heuristic: different
  publishers can still reuse the same underlying evidence.
- Link an explanation only to exact retrieved URLs that it cited. Place
  citations after unique matching passages, otherwise at explanation level.
  Highlight only unique, non-overlapping verbatim matches in normalized input.
  These checks establish provenance, not the correctness of the interpretation.
- The client never automatically publishes submissions. Sharing previews the
  export and excludes screenshot files and transcripts. Claims may themselves
  contain personal details. Explicit `POST /api/feedback` accepts only the
  issue category, tier, outcome and optional stance; operators can aggregate
  `finding_feedback` events in the application logs.

## Validation

Run the repository verification loop plus `npm test` in `app/`. Use
local examples for UI checks without provider requests. Browser User Timing
entries record `check:start:{text,image}`, `check:ready:{text,image}` durations,
`check:failed:{text,image}`, `check:source`, `check:retry`, and `check:stopped`.
These entries are local to the current page, not production-wide analytics.

For moderated testing, alternate old and new layouts on matched claims. Ask
what was proved false after showing an unresolved result, then have the reader
locate a directly relevant source on a contradicted claim. Measure correct
answers and time to the correct source, not merely clicks. Proposed targets:
90% distinguish unresolved from false and 90% locate evidence within ten
seconds when available. Verify these with users before claiming an improvement.
