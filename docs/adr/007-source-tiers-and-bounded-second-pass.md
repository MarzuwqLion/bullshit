# ADR-007: Source Tiers, Time Scope and One Bounded Second Pass

- **Status:** Accepted
- **Date:** 2026-12-20 (amended the same day for pipeline 0.5.1, see the end)
- **Amends:** ADR-002 (stage order), ADR-003 (what the sufficiency question asks), ADR-004 (corroboration rule)

## Context

An effectiveness test of pipeline 0.4.0 (prompts v1.4.0) on 24 inputs found no reversed verdicts, but:

- Standard mode answered "Not enough evidence" on 4 of 16 settled factual claims. In 3 of them every retrieved source agreed.
- 22% of Standard citations came from encyclopedias, major outlets or official bodies, and 23% from social media, homework sites, user blogs or AI tools.
- All modes missed well-covered news from the previous weeks.
- One explanation opened with "FALSE." under a "Mostly true" label.
- A prediction and an unfalsifiable claim were both told to "add a date, place or other context".

Reading the code against those results:

1. **Retrieval had no notion of publisher quality.** The blocklist held 13 domains. Tavily was asked for 5 results. Selection preferred "a result from a search angle not used yet" over relevance, so the deeper modes replaced good matches with whatever an extra angle returned.
2. **The sufficiency question asked the scorer to judge authority.** It required "authoritative reporting or primary records". With weak sources in front of it, a low answer was the correct one. The gate worked; its input was poor.
3. **Corroboration counted any two unrelated domains.** Two unknown blogs could unlock `VERIFIED`, while a claim confirmed by one encyclopedia and three blogs depended on the blogs.
4. **Nothing told search that a claim was about recent news**, and the general index returns no publication dates unless asked, so a cutoff excluded every undated source.
5. **The explanation was never compared with the tier it was shown beside.**

These causes come from the code and the report. They were not measured live before this change.

## Decision

1. **Code decides who is speaking.** `domainPolicy.ts` assigns every source one tier from its URL: `reference` (wire services, fact-checkers, edited encyclopedias, leading journals, named official bodies), `established` (large newsrooms, edited reference publishers, institutional suffixes), `unknown`, or `low` (self-published platforms). Blocked domains (satire, social, homework answers, AI answer pages) are never retrieved or cited. The tier is part of `CitedSource` and is passed to the scorer as state. The lists are policy: review a change to them like a change to a prompt.
2. **The scorer judges what the text says.** The sufficiency prompt asks whether the sources directly address the claim, and tells the scorer to use the assigned tier instead of its own impression of a publisher. The gate from ADR-003 is unchanged and stays mandatory.
3. **Selection is tier-aware.** Each search fetches up to 15 candidates and prefers the listed publishers without restricting the web. Selection ranks by tier and new origin group, then the provider's relevance score. A new search angle only breaks ties. Standard keeps 5 sources per claim; Deep, Investigative and the second pass keep up to 8.
4. **Corroboration uses tiers.** `VERIFIED` needs one supporting `reference` source, or `established` publishers from two publishers and two estimated origin groups. Otherwise the score is capped at 79. `low` sources can be shown as background but never count as direct evidence or corroboration. This replaces "two distinct domains or one high-trust domain" in ADR-004.
5. **Time scope.** The atomizer returns an event date and a kind (`factual`, `prediction`, `untestable`) per claim. A claim about the past year leads with Tavily's news index, unless a cutoff is set. Searches ask for publication dates, which are shown to the reader and exclude pages dated after the check; they are not accepted as proof under a cutoff (see the amendment). The kind only selects reader copy for a withheld claim. It never enters scoring, and a claim dated in the past is never treated as a prediction.
6. **One bounded second pass.** After the first evaluation, a claim repeats `retrieve_evidence` and `evaluate_claims` once when its first result is `insufficient_evidence`, `no_sources`, a `FALSE` without tier corroboration, or (since 0.5.1) `MIXED`. The pass runs the next two planned searches, selects from both passes together and rescores. It is skipped when the selection is unchanged. A scoring failure on the second pass keeps the first assessment.
   - It is decided by code from the first outcome, never by a model.
   - It runs at most once per claim, withheld claims first and then rated ones, each in claim order, and only while `requestPlan.secondPasses` finds room in the 50-subrequest budget. A single claim always has room; with default settings, eight Standard claims leave room for one.
   - `executedNodes` records the repeated stages. No request can skip retrieval or evaluation.
7. **An uncorroborated `FALSE` keeps its label.** If the second pass finds nothing more, the claim stays `FALSE` with a reader note about thin sourcing. Capping it at `MISLEADING` was rejected: it would raise the overall cap from 39 to 59 and weaken the truth-sandwich guardrail of ADR-004.
8. **Explanations must agree with their label.** An explanation that opens by announcing the opposite verdict is replaced by the standard fallback and loses its citations. The explainer is given the meaning of the verdict and told not to state a verdict word.
9. **Investigative is described as it runs.** `/api/health` reports whether a reviewer is configured, and the mode picker says so.

## Consequences

- Reports carry `sources[].tier`, `claims[].kind` and `investigation.second_pass`. All three default for older payloads.
- Tavily credit use per search is unchanged. A check costs up to two more searches and one more scoring call for each claim that takes the second pass.
- The tier lists favour English-language and US or UK publishers. Claims best sourced elsewhere will reach `VERIFIED` less often until the lists are extended. An institutional suffix is `established`, not `reference`, because student pages and compromised subdomains share it.
- A claim whose only support is self-published now ends as "Not enough evidence" where it used to be rated.
- `evals/effectiveness_cases.json` holds the test's typed inputs. The harness reports wrongly withheld verdicts, strong and weak source share, and label and explanation mismatches. Any release must keep reversed verdicts at zero on that set and on `golden_cases.json`.
- Enforced mechanically by `app/functions/_lib/hardening.test.ts`, `report.test.ts`, `pipeline.test.ts` and `investigation.test.ts`.
- The effect on live results was not measured before 0.5.0 was deployed. The amendment below records the first live run.

## Amendment: pipeline 0.5.1

One live Standard run of `effectiveness_cases.json` against 0.5.0 in production (one run per input, expected answers not independently reviewed) returned no reversed verdicts and withheld none of the 16 settled factual claims. It also showed two faults:

1. **The cutoff test was rated instead of withheld.** 0.5.0 began asking Tavily for publication dates, and retrieval accepted any date up to the cutoff. Those dates say when a page first appeared, while the excerpt is the page as it reads today: encyclopedia pages "dated" 2024 described a July 2026 final, and a check with a June 2026 cutoff was rated from them. Before 0.5.0 no result carried a date, so every cutoff check was withheld; the earlier pass was a side effect.
   - **Decision.** Under a cutoff, a retriever may return a `published_date` only when it vouches that the excerpt is the text as it stood by that date (documented on `EvidenceRetrieverPort`). The Tavily adapter cannot, so it returns no dates under a cutoff, retrieval sets every result aside and the claim ends as `historical_gap`. Retrieval's rule is unchanged, so a retriever backed by archived copies can make cutoff checks useful without touching the gates.
   - **Rejected:** trusting the dates of news articles only. In the same run the excerpt of a 2024 article included its "More on" list of current headlines.
2. **Two well-covered news claims came back `MIXED` on a single search**, with one source each, while an earlier run of the same input was `VERIFIED` after a second pass.
   - **Decision.** A `MIXED` first result also asks for the second pass. The second assessment replaces the first whatever it says, including a withheld result, so the outcome is never the better of two samples. Withheld claims take the budget before rated ones.

Consequences: every check with a cutoff is withheld until an archive-backed retriever exists, and still spends its searches. A claim that stays mixed costs two more searches and, when the selected sources change, one more scoring call.
