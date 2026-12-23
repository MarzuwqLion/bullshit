import type { PipelineConfig } from "./config";
import { looseStatements } from "./coverage";
import { type Assessment, assessClaim, finalizeClaim, noteSecondPass } from "./evaluation";
import { JevClient } from "./jevClient";
import { OpenAIReviewer, OpenAIVerificationAdapter } from "./openaiAdapter";
import type {
  ClaimAtomizerPort,
  EvidenceRetrieverPort,
  ExplanationGeneratorPort,
  IndependentReviewerPort,
  ProbabilisticScorerPort,
  TelemetrySinkPort,
} from "./ports";
import {
  eventTiming,
  plannedSearchCount,
  type RetrievalRequest,
  retrieveEvidence,
  SECOND_PASS_SEARCHES,
  searchBudget,
} from "./retrieval";
import { connectionQueue } from "./retry";
import {
  type ExtractedInput,
  type InvestigationMode,
  type VerificationOptions,
  VerificationOptionsSchema,
  type VerificationReport,
} from "./schemas";
import { synthesizeReport } from "./synthesis";
import { TavilySearchClient } from "./tavilyClient";
import { claimEvents } from "./telemetry";
import { type AtomicClaim, claimKind, uniqueQuote } from "./verdicts";

export interface PipelineDependencies {
  atomizer?: ClaimAtomizerPort;
  explainer?: ExplanationGeneratorPort;
  scorer?: ProbabilisticScorerPort;
  retriever?: EvidenceRetrieverPort;
  reviewer?: IndependentReviewerPort;
  telemetry?: TelemetrySinkPort;
  asOfDate?: string;
}

export interface PipelineRunResult {
  report: VerificationReport;
  executedNodes: string[];
}

// Reserve a worst-case 50-subrequest budget including retries, vision, one
// atomization, one checkability pass, and scoring + explanation for every claim.
function requestPlan(config: PipelineConfig, mode: InvestigationMode, screenshot: boolean, review: boolean) {
  const available = 50 - config.reservedSubrequests - (screenshot ? 1 + config.providerMaxRetries : 0);
  const maximum = Math.min(config.maxClaims, 11);
  const fixedPerClaim = Number(review) + searchBudget[mode];
  const attempts = Math.max(
    1,
    Math.min(1 + config.providerMaxRetries, Math.floor((available - maximum * fixedPerClaim) / (2 + 2 * maximum))),
  );
  // Subrequests left for searches once every other first-pass call is reserved.
  const searchSlots = (count: number) => available - attempts * (2 + 2 * count) - Number(review) * count;
  return {
    config: { ...config, maxClaims: maximum, providerMaxRetries: attempts - 1 },
    searches(count: number, index: number) {
      const slots = searchSlots(count);
      return Math.min(searchBudget[mode], Math.floor(slots / count) + Number(index < slots % count));
    },
    // How many claims can take the second pass: its searches plus one more scoring call each.
    secondPasses(count: number) {
      const slots = searchSlots(count);
      const spare = slots - Math.min(searchBudget[mode] * count, slots);
      return Math.max(0, Math.min(count, Math.floor(spare / (SECOND_PASS_SEARCHES + attempts))));
    },
  };
}

interface PlannedClaim {
  claim: AtomicClaim;
  // The claim is about an event from the past year, so its search leads with the news index.
  recent: boolean;
}

interface AtomizedInput {
  planned: PlannedClaim[];
  // Factual statements in the text that no claim was extracted for (ADR-008).
  unchecked: string[];
}

// Stage 1: split the input into claims and drop opinions before spending searches.
async function atomizeClaims(
  input: ExtractedInput,
  config: PipelineConfig,
  atomizer: ClaimAtomizerPort,
  scorer: ProbabilisticScorerPort,
  effectiveDate: string,
): Promise<AtomizedInput> {
  const atomized = await atomizer.atomizeClaims(input.extracted_text, config.maxClaims, effectiveDate);
  const candidates = atomized.claims
    .map((text, idx) => ({
      text: text.trim(),
      quote: atomized.original_quotes?.[idx] ?? "",
      original_quote: uniqueQuote(input.extracted_text, atomized.original_quotes?.[idx]),
      timing: eventTiming(atomized.event_dates?.[idx], effectiveDate),
      kind: atomized.kinds?.[idx],
    }))
    .filter(candidate => candidate.text)
    .slice(0, config.maxClaims);
  if (candidates.length === 0) return { planned: [], unchecked: [] };

  // Statements the atomizer returned no claim for ride along in the same scoring call, so
  // code, not the atomizer, decides whether a factual statement went unchecked.
  const loose = looseStatements(input.extracted_text, candidates);
  const checkability = await scorer.scoreCheckability([...candidates.map(candidate => candidate.text), ...loose]);
  const checkable = (idx: number) => (checkability[idx] ?? 0) >= config.checkabilityThreshold;
  const planned = candidates
    .filter((_, idx) => checkable(idx))
    .map(({ text, original_quote, timing, kind }, idx) => ({
      claim: { claim_id: `claim_${idx + 1}`, text, original_quote, kind: claimKind(kind, timing) },
      recent: timing.recent,
    }));
  return {
    planned,
    // With no claim left to rate, there is no verdict for a skipped statement to qualify.
    unchecked: planned.length ? loose.filter((_, idx) => checkable(candidates.length + idx)) : [],
  };
}

export async function runVerificationPipeline(
  input: ExtractedInput,
  settings: PipelineConfig,
  deps: PipelineDependencies = {},
  options: VerificationOptions = {},
): Promise<PipelineRunResult> {
  const { mode, reference_date } = VerificationOptionsSchema.parse(options);
  const asOfDate = deps.asOfDate ?? new Date().toISOString().slice(0, 10);
  if (reference_date && reference_date > asOfDate) throw new Error("The cutoff exceeds the run date.");
  const effectiveDate = reference_date ?? asOfDate;
  const reviewer =
    mode === "investigative"
      ? (deps.reviewer ?? (settings.reviewModel && settings.reviewApiKey ? new OpenAIReviewer(settings) : undefined))
      : undefined;
  const plan = requestPlan(settings, mode, input.input_type === "screenshot", !!reviewer);
  const { config } = plan;
  const schedule = connectionQueue();
  const sharedOpenAI = !deps.atomizer || !deps.explainer ? new OpenAIVerificationAdapter(config) : undefined;
  const atomizer = deps.atomizer ?? sharedOpenAI!;
  const explainer = deps.explainer ?? sharedOpenAI!;
  const scorer = deps.scorer ?? new JevClient(config);
  const retriever = deps.retriever ?? new TavilySearchClient(config);
  const executedNodes: string[] = [];

  executedNodes.push("atomize_claims");
  const { planned, unchecked } = await atomizeClaims(input, config, atomizer, scorer, effectiveDate);
  const claims = planned.map(item => item.claim);

  // Stage 2: concurrent retrieval; a failed search only affects its own claim.
  executedNodes.push("retrieve_evidence");
  const requests = planned.map(
    ({ claim, recent }, index): RetrievalRequest => ({
      claim: claim.text,
      mode,
      recent: recent && !reference_date,
      referenceDate: reference_date,
      runDate: asOfDate,
      count: plan.searches(claims.length, index),
    }),
  );
  const searches = await Promise.allSettled(requests.map(request => retrieveEvidence(retriever, request, schedule)));

  // Stage 3: per-claim scoring with evidence, corroboration and URL guardrails.
  executedNodes.push("evaluate_claims");
  const context = { config, mode, historical: !!reference_date, effectiveDate, scorer, explainer, reviewer };
  const assessments: Assessment[] = await Promise.all(
    claims.map((claim, index) => schedule(() => assessClaim(context, claim, searches[index]))),
  );

  // One bounded second pass (ADR-007): claims the first pass left unsettled repeat stages 2 and 3
  // once with the next planned searches while the subrequest budget lasts. Withheld claims go
  // first, then rated ones that are mixed, thinly sourced or contested, each in claim order.
  const again = assessments
    .flatMap((assessment, index) => {
      const first = searches[index];
      const unused =
        first.status === "fulfilled" && first.value.searches_attempted < plannedSearchCount(requests[index].recent);
      return assessment.retry && unused ? [{ index, first: first.value }] : [];
    })
    .sort((a, b) => Number(assessments[a.index].resolved) - Number(assessments[b.index].resolved))
    .slice(0, plan.secondPasses(claims.length));
  if (again.length) {
    executedNodes.push("retrieve_evidence");
    const more = await Promise.allSettled(
      again.map(({ index, first }) =>
        retrieveEvidence(retriever, { ...requests[index], count: undefined, previous: first }, schedule),
      ),
    );
    executedNodes.push("evaluate_claims");
    await Promise.all(
      again.map(({ index, first }, n) =>
        schedule(async () => {
          const next = more[n];
          if (next.status !== "fulfilled") return;
          const before = first.evidence.map(item => item.url);
          const same =
            next.value.evidence.length === before.length &&
            next.value.evidence.every(item => before.includes(item.url));
          // Rescoring identical evidence would only resample the scorer's noise, and a
          // scoring outage on the second pass must not erase the first assessment.
          const second = same ? undefined : await assessClaim(context, claims[index], next);
          if (!second || (!second.resolved && second.verdict.outcome === "scoring_unavailable")) {
            noteSecondPass(assessments[index], next.value);
          } else {
            assessments[index] = second;
          }
        }),
      ),
    );
  }
  const verdicts = await Promise.all(assessments.map(assessment => schedule(() => finalizeClaim(context, assessment))));

  executedNodes.push("synthesize_report");
  const report = synthesizeReport(config, input, verdicts, { asOfDate, mode, reference_date, unchecked });

  try {
    for (const event of claimEvents(report)) deps.telemetry?.recordClaim(event);
  } catch {
    // Telemetry is best effort and must never change or fail a report.
  }
  return { report, executedNodes };
}
