# ADR-008: Unchecked Statements and Contested Sources

- **Status:** Accepted
- **Date:** 2026-12-22
- **Amends:** ADR-002 (what stage 1 reports), ADR-004 (overall cap), ADR-007 (second-pass triggers and tier lists)

## Context

One live Standard run of `evals/hard_cases.json` against pipeline 0.5.1 in production passed 24 of 32 inputs with two reversed verdicts. A web-search model run on the same inputs the same day passed 30 with none. Each system ran once per input. The expected answers were drafted by Claude and accepted unchanged by the operator; they have not been independently reviewed.

Reading the saved responses against the code:

1. **A post with a false claim was rated `VERIFIED`.** The atomizer returned four of the post's five claims and left out the false one. Nothing in the report said a sentence had been skipped, and nothing in the pipeline could notice: stage 1 trusted the atomizer's list.
2. **A true claim was rated `MISLEADING` at 23.** Two reference pages were marked as supporting it, and one reference and one established page as contradicting it. Only a withheld result, a `MIXED` rating or an uncorroborated `FALSE` asked for the second pass, so this claim was rated from one search.
3. **Five misses were withheld verdicts on thinly covered facts.** In one, the national statistics office's own page was retrieved and marked as supporting the claim, but its domain was tier `unknown`, which the sufficiency question is told to discount.

Two measurements on saved live responses (61 reports from the two effectiveness runs, 72 rated claims), made before writing the rules:

- "A trusted source on each side" occurred on 12 rated claims, mostly one stray stance beside a correctly rated `FALSE`. "Each side corroborated on its own" occurred on 6, one of which had already taken the second pass.
- The coverage check below set aside four statements in the 58 reports that had claims: the dropped claim, an opinion, a "share this" line and a prompt-injection line.

## Decision

1. **Code decides whether a statement went unchecked.** `coverage.ts` splits the submitted text into statements and sets aside each one that no extracted claim accounts for. A claim accounts for a statement when its quote overlaps it or it repeats 60% of the statement's content words. Questions and fragments under four words are ignored.
2. **The scorer decides whether a set-aside statement is factual.** Up to 12 of them are added to the existing checkability call, so the check costs no subrequest. A statement that passes the same `checkabilityThreshold` as a claim is listed in the report's `unchecked_statements`. Nothing is listed when no claim is left to rate.
3. **An unchecked statement keeps the overall verdict below `VERIFIED`.** The overall score is capped at 79, after the caps of ADR-004. The statement is not searched or rated, and no claim's score changes.
4. **Contested sources ask for the second pass.** A rated claim is contested when `hasCorroboration` holds for both `supports` and `refutes`. It joins the triggers of ADR-007 and takes the pass under the same budget and order. Its rating is whatever the last assessment says, and while the sources stay contested the claim carries a reader note.
5. **More official bodies are recognised.** National statistics offices are `reference`, like the US and UK ones already listed. Government namespaces that follow no suffix pattern (for example `gc.ca`, `admin.ch`, `go.jp`) are `established` and are named one by one.

Rejected:

- **A second atomizer call for the skipped statement.** It would rate the statement instead of only flagging it, but it is a new repetition inside stage 1 and a new subrequest, which on an eight-claim Standard post would take the room now left for a second pass.
- **Treating an unchecked statement like a withheld claim** (overall `UNVERIFIED`). A wrongly flagged greeting would erase an otherwise rated report. Capped at 79, a wrong flag costs one tier and shows the reader the sentence.
- **Clamping a contested claim to `MIXED`.** One mistaken "supports" on a debunked claim would lift a `FALSE` out of the overall cap of ADR-004.
- **Triggering on any trusted source on each side.** It fired on 12 of 72 rated claims, twice as often, mostly on stance noise.
- **A general rule such as `go.` plus a country code.** In most countries that name can be registered by anyone.

## Consequences

- Reports carry `unchecked_statements`, which defaults to an empty list for older payloads. The report screen lists the statements and the headline no longer speaks for the whole text. Exports give only the count, because the statements are submitted text.
- A statement set aside by the coverage check is sent to the scorer even when the atomizer left it out as an instruction or a greeting. It can only add to `unchecked_statements`, which can only lower the overall verdict.
- The check works at the level of a sentence. A fact dropped from inside a sentence that produced another claim is not noticed, and text in a language written without spaces is not covered.
- A contested claim costs up to two more searches and one more scoring call. Three of the six contested claims in the saved runs involved a paper archived on PubMed Central, which inherits `reference` from `nih.gov`; that inheritance is unchanged here.
- The statistics office from the failed case is on the new list, so rerunning that case tests the list, not how well the list generalises. The other four thinly covered cases are not addressed: they need more of the page than a search excerpt holds.
- The harness accepts an overall `MOSTLY_TRUE` over a single `VERIFIED` claim when the prediction reports unchecked statements, and `evals/replay/` holds a `skipped` case for the cap.
- Enforced by `app/functions/_lib/hardening.test.ts` ("Unchecked statements", "Bounded second pass", "Source policy") and `app/scripts/eval.test.ts`.
- None of this was measured live before release.
