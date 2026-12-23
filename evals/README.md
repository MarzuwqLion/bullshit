# Verification benchmarks

Cloudflare Pages serves the product. These are **Node 22 operator/CI scripts**, never Pages routes,
browser assets or an extension. Run from `app/` with the existing locked dependencies. No keys,
network, or new packages are needed for CI:

```sh
npm run eval:check
npx --no-install vitest run scripts --no-cache
npm run eval:replay
```

`--replay` runs the Pages workflow including image ingestion, evidence filtering, score gates,
citations and synthesis. Versioned synthetic ports supply transcription, atomization, evidence,
forecasts and explanations. The batch denies HTTP and fails even if a provider swallows that denial.
`--mode standard|deep|investigative` selects the Pages options; replay reuses the same evidence for
each query variant, with no independent reviewer configured. It is **not** an OCR or model-quality test.

## Reproduce an offline comparison

```sh
npm run eval -- --replay --submission ../evals/reports/pages.json
npm run eval -- --replay --import ../evals/replay/abstain-control.json --import ../evals/reports/pages.json --out ../evals/reports/comparison.json
```

Use fresh names for explicit outputs. Default timestamped reports, submissions in these examples
and review queues live under ignored `evals/reports/`. Do not upload that entire directory to CI.

**Measured synthetic regression result**, task
`e0d3dbda81a59b969f7a7cf3366f2a32a07c63809b479cddbde22c5ca7bd90f3`, Pages `0.6.0`. The task
gained the `skipped` case in `0.6.0`; through `0.5.1` it had five cases and Pages passed all five.

- Fixed, always-abstain control: 2/6 cases, 1/6 target claims, 2/2 abstentions, 0/1 symmetry.
  No forecasts, hence no Brier score.
- Pages with scripted ports: 6/6 cases, 6/6 targets, 2/2 abstentions, 1/1 symmetry,
  7/7 labeled stances and 5/5 judged citations. Brier 0.00125 on two injected forecasts
  (0.97 and 0.04), despite the first displayed score being capped at 79. No billed calls.
- Six request wins, two ties, no losses; no common Brier sample. Neither side represents a
  measured commercial AI system. Wrongly withheld: 0/4 for Pages, 4/4 for the control.
  There are **no live provider results or independent reviews** in this repository.

## The effectiveness set

`effectiveness_cases.json` holds the 22 typed claims and the evidence-cutoff test from the
operator's effectiveness test of pipeline `0.4.0` (2026-12-19). Its expected answers are the
report author's and have **not been independently reviewed**; two inputs are reconstructed from
the report's description, and the screenshot test is omitted. The file holds no results. That test
measured, on Standard: no reversed verdicts, 4 of 16 settled factual claims withheld, and 22% of
citations from encyclopedias, major outlets or official bodies.

Run it live before and after any change to retrieval, prompts or gates. Live runs call OpenAI,
Tavily and TypeSafe with the keys in the repository-root `.env` or the environment, and spend
credits. The limits are mandatory: `--max-calls` counts HTTP requests, `--reserve-usd` is your
own estimate of the cost of one request, and the run stops before `calls × reserve` passes
`--max-usd`. Set them from your providers' current prices.

```sh
npm run eval -- --live --dataset ../evals/effectiveness_cases.json --mode standard --max-calls 300 --max-ms 900000 --max-usd 9 --reserve-usd 0.03
```

In PowerShell, quote the separator so npm passes the flags on: `npm run eval '--' --live ...`.
Repeat with `--mode deep` and `--mode investigative`. Read these lines first:

- `catastrophic` must stay 0.
- `wrongly withheld`: settled inputs where the report, or any claim in it, came back without a
  verdict for a reason other than an outage.
- `strong sources` and `weak sources`: the share of returned sources in the `reference` or
  `established` tiers, and the share that is blocked or `low` tier, by the policy in
  `app/functions/_lib/domainPolicy.ts`. The 22% in the test report was counted by hand with a
  different list, so compare runs of this harness with each other, not with that figure.
- `explanation mismatches`: assessed claims whose explanation opens by contradicting its label.

Search results drift, and several answers are recent news, so date every run and re-collect all
modes together.

## The harder set

`hard_cases.json` holds 32 inputs and 3 paired checks that the effectiveness set is too easy to
cover: repeated statistics, news from 24 November to 22 December 2026, thinly covered facts, facts
that used to be true, wording traps, inputs that should get no verdict, and long mixed posts. The
pairs score a claim against its negation and plain wording against shouted wording.

Its expected answers were drafted by Claude from web research on 2026-12-22 and accepted without
changes by the operator the same day. They have **not been independently reviewed**, and one of the
systems it is used to compare is the model that drafted it. The recent-news answers are as of
2026-12-22 and some will age. The file holds no results.

Run it the same way as the effectiveness set, with `--dataset ../evals/hard_cases.json`. It sends
38 requests per mode.

## Recurring comparisons

1. Freeze the selected dataset, mode, date, eligible tools, evidence policy, adapter/prompt and
   spending limits **before** collecting responses. Use the same options for every command.
   Default `golden_cases.json` stays at `2.0.0` with additive targets and explicit polarity anchors.
   `difficult-candidates.json` is a separate public, **unreviewed** challenge queue. Use
   `--dataset PATH` to choose a reviewed set; `--case ID_OR_CATEGORY`, `--limit N` select subsets.
   `--symmetry` selects only pairs. Empty and duplicate selections fail.
2. Export once, without labels. For example, use a fixed date (replace with the agreed UTC date):

```sh
npm run eval -- --as-of 2025-01-01 --export ../evals/reports/task.json
```

   A replay export (`--replay --export ...`) also contains the available per-case evidence,
   stripped of stances, scores from the scorer and target labels. Open-web exports contain no
   evidence; archive provider search traces separately. Send each input independently, including
   the reference date when present and PNG/JPEG/WebP bytes for image cases. Do not send labels,
   control outputs, or neighboring examples. Have every provider follow the task instructions
   and the response contract below. Keep the same retrieval privileges; do not compare an
   open-web response to a frozen-evidence run. Do not ask a model to report timing or billing.
3. Capture one unedited result per input, including failures. Use immutable model revisions and
   record the exact prompt, decoding, adapter revision, retries, tool policy and billing units.
   Preserve raw captures in controlled storage; no API credentials or personal data in files.
4. Run the importer, first input as reference, as many `--import` arguments as needed:

```sh
npm run eval -- --as-of 2025-01-01 --import ../evals/reports/a.json --import ../evals/reports/b.json
```

   Reports contain metadata, category and severity slices, each target's match and correctness,
   failures, per-pair checks, common-sample Brier deltas, and win/loss/tie counts. Positive pass
   deltas favor the later run; negative Brier and catastrophic deltas favor it. A missing prediction
   remains a failure. Unknown/duplicate IDs, duplicate run IDs and fingerprint mismatches fail closed.
   Exit 1 means invalid config/artifact; 2 means catastrophic, unavailable, missing, budget-stopped
   or timed-out work. `--strict` also fails any wrong answer or failed pair; direct replay is strict.
5. Repeat on a fixed schedule and after pipeline, prompt, retrieval or model changes. Re-score
   archived submissions on the same task, or re-collect **all** systems on a fresh date. Inspect
   coverage before interpreting accuracy, and manually audit blind samples of failures and successes.
   Never tune on holdout failures. Publish aggregate counts with denominators, model/settings, date,
   task fingerprint, costs and missingness, not examples or secrets. Small synthetic runs provide
   no evidence of superiority. Live search can drift even on the same nominal date.

For a pipeline baseline, `--save-baseline` stores a complete submission under
`reports/baselines/<task_sha256>.json`. Matching pipeline runs automatically re-score it.
`--baseline PATH` explicitly selects a checkpoint (with `--save-baseline`, creates a new file).
The task digest binds ordered inputs, reference dates, mode, evaluation date, instructions and
evidence policy including the fixture digest. The comparison key additionally binds methodology
and parsed dataset including labels. Changed workloads cannot silently reuse a full-suite baseline.
Model/settings are recorded, not held fixed, so a pipeline upgrade is measurable. The old
aggregate-only `baseline.json` is not sufficient for comparison.

### Import format

One JSON object per run. Example **shape**, with placeholders, not a completed assessment:

```json
{
  "task_sha256": "<from export>",
  "provider": "<provider>",
  "model": "<immutable model revision>",
  "run_id": "<unique identifier>",
  "recorded_at": "<UTC ISO timestamp ending Z>",
  "settings": {"prompt_sha256":"<digest>", "adapter":"<revision>", "temperature":0, "search":true},
  "predictions": [
    {"id":"<task id>", "status":"ok", "elapsed_ms":42, "cost_usd":0.001,
     "overall_tier":"FALSE", "overall_score":8, "claims":[
       {"text":"<atom>", "tier":"FALSE", "truth_score":8, "outcome":"assessed",
        "sources":[{"url":"https://example.org/ref","stance":"refutes"}],
        "citations":["https://example.org/ref"]}
     ]},
    {"id":"<another task id>", "status":"timeout"}
  ]
}
```

Or replace `predictions` with `format` and `responses`. Supported `format` values:
`chat-completions` (OpenAI-compatible `choices[0].message.content`), `messages` (Anthropic
`content[0].text`) and `generate-content` (Gemini `candidates[0].content.parts[0].text`).
Each responses entry is `{id, elapsed_ms?, cost_usd?, response}` with `response` the raw
non-streaming JSON body, or `{id, error}` with `error` one of `timeout`, `error`, `budget`.
Require one complete candidate/text block with normal stop reason. Ask for a JSON object containing
only `overall_tier`, `overall_score`, `claims` and, for screenshots, `transcript`. No fences.
Malformed, truncated or refused answers become errors. The collector supplies IDs and measurements.

Scores are integers 0–100. Assessed tiers have lower bounds VERIFIED 80, MOSTLY_TRUE 60, MIXED 40,
MISLEADING 20, FALSE 0. UNVERIFIED is a separate state. Use `outcome` assessed, no_sources,
insufficient_evidence, review_disagreement, historical_gap, search_unavailable, scoring_unavailable
or review_unavailable. Each claim includes `text`, `tier`, `truth_score`, `outcome`, unique
HTTP(S) `sources` with stance supports/refutes/context, and unique `citations`. Optional `reasoning`,
Pages `investigation`, and `model_probability` (0–1) are supported. **Omit** the last unless an
instrumented, uncapped model forecast exists; don't infer it from a verdict or invent precision.
The strict schemas in `app/scripts/eval-contract.ts` are authoritative.

## Scoring rules

- Rates are fractions with `n` and `total`; no denominator means `null`. `metrics` excludes
  symmetry inputs; `all_requests` includes both sides, also for time/cost. Severity weights are
  standard 1, high 3, critical 5. Catastrophic means a labeled overall reversal or an atom whose
  polarity contradicts all permitted directions. Missing, unassessed and outage rows stay in pass
  denominators. Report outage rate alongside catastrophic rate.
- Target markers are case-insensitive normalized token sequences, ANDed within an atom.
  Alignment is order-independent; merged, missing and ambiguous targets do not score.
  Claim accuracy includes missed targets; coverage measures matched targets. This conservative
  lexical rule can miss paraphrases. Review false negatives before changing markers and versioning.
- Wrongly withheld is reported for inputs whose label is a direction: not expected abstentions,
  and not inputs that permit UNVERIFIED. An outage is not a withheld verdict. Source shares use the
  publisher tiers the pipeline itself assigns, so they measure retrieval against policy, not truth.
- Abstention targets are explicit. Require UNVERIFIED, valid claim count, all outcomes actually
  abstaining, no errors and all checks passing. Only labeled no-claim cases allow empty extraction.
  Low FALSE scores and provider failures never earn abstention credit. Assessment coverage is the
  fraction of inputs with at least one assessed claim and no outage.
- Brier is mean `(p − binary_truth)²` for a single matched, assessed claim on a single-target binary
  input with successful transcription. Pages captures Jev `claim_truth` after configured temperature
  scaling, before policy caps. Report how many eligible forecasts were observed. Comparisons use
  only IDs with forecasts in both runs. No aggregate or capped score is a probability.
- Direct evidence must support positive verdicts, refute negative ones, or point either way for
  MIXED. Context never counts. Stance accuracy compares returned URLs with exact labeled stances;
  coverage counts overlapping labels. Citation grounding checks membership in the claim's sources
  (and replay pool where applicable); coverage requires a directionally aligned citation per assessed
  claim. Relevance uses only manually specified URL labels in the target, not a source's self-reported
  stance or reputation. Report judged fraction too. These are URL-level proxies, not proof of textual
  entailment. Unlabeled URLs are not presumed relevant.
- Each symmetry side needs one correct, assessed, directly evidenced anchor. Only then check the
  polarity sum error or framing score delta. Equal wrong answers and swapped polarities fail.
  Screenshot transcription is exact after whitespace normalization. Latencies are nearest-rank
  p50/p95 over observed requests. Actual cost totals are null unless every input has a recorded cost.

## Building and reviewing a private set

On an access-controlled machine inject `EVAL_SPLIT_SEED` from a secret manager (at least 32
characters, never commit or print). The same seed and parameters reproduce the same round.
Use a fresh `--round` name; files are created exclusively.

```sh
npm run eval:candidates -- --round pilot --count 1000 --holdout-pct 20
npm run eval:candidates -- --round editorial --dataset ../evals/difficult-candidates.json --holdout-pct 0
```

The default generator creates **1,000 unreviewed numerical probes**, ten problem types, balanced
true/false counterfactuals over 500 problems. It is a stress test, not 1,000 independent researched
facts. Paired variants stay together: 800 development, 200 held out. Templates recur; a private
production evaluation should use newly sourced cases via `--dataset`, not public examples or
predictable templates. Assign the same `family` to paraphrases, time variants and related events.
The tool checks duplicate IDs and cross-family normalized duplicates, not semantic leakage. Split
once on a frozen corpus, inspect near-duplicates and keep old holdout families excluded from training
and later development rounds. Never regenerate splits on an expanded corpus and assume stability.

Review queues are under `evals/reports/private/<round>/`. Ignoring files is **not** access control;
restrict the directory and backups to the custodian. Provide independent reviewers only their
assigned items. Check source passages, publication cutoffs, alternative interpretations, atom
boundaries, stances, permitted tiers, severity and rights to any images. Store real decisions as a
JSON array. Each entry needs `id`, `digest` copied from the queue, `reviewer` (distinct stable
pseudonym), `reviewed_at` (UTC ISO), `decision` (`approve`, `reject`, `revise`), `rationale`
(≥12 characters) and `references` (nonempty HTTP(S) URL array). Preserve review records privately.

```sh
npm run eval:candidates -- --round pilot --split development --reviews ../evals/reports/private/pilot/development-decisions.json
```

Repeat separately for `--split holdout` under the custodian's account. Two distinct approvals
and no dissent are required per eligible case. Stale digests and duplicate reviewers fail;
unresolved or disputed cases stay out. A nonempty eligible subset produces `<split>.reviewed.json`,
never an automatic change to golden v2. Handle revisions as new digests and review again. Verify
reviewer identity and independence outside the tool. Never publish private prompts, outputs,
per-case logs, seeds, screenshots, review records or any baseline containing holdout responses.

Public claim library exports (D1 JSON) can be turned into **proposal** datasets with
`npx --no-install tsx scripts/library-candidates.ts export.json proposals.json`. Those
rows remain unreviewed. After two comparable open-web reports exist, aggregate labels may be
extracted with `npm run eval:publish -- report.json release-candidate.json`; that path refuses
replay evidence digests and free-form settings, and still requires a human release review.

## Optional paid runs (never in CI)

`--live` is opt-in and requires OpenAI, Tavily and TypeSafe keys plus **all four** positive limits:
`--max-calls`, `--max-ms`, `--max-usd`, `--reserve-usd`. The latter is an operator-supplied conservative
upper estimate per HTTP attempt, not a price lookup. Concurrent requests and retries all reserve
before dispatch. The run deadline aborts in-flight fetches and prevents further dispatch; provider
cleanup/backoff can outlast it. Unstarted items remain timeout/budget failures. Reserve totals are
separate from actual charges. Use provider-side hard spend limits too. Do not send private inputs
without authorization. `--as-of` fixes pipeline evaluation time, not the live search index; use
case-level `reference_date` for historical checks and replay for frozen evidence.
