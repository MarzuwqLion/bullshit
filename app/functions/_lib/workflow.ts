import type { PipelineConfig } from "./config";
import { evaluateClaim } from "./evaluation";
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
import { retrieveEvidence, searchBudget } from "./retrieval";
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
import { type AtomicClaim, uniqueQuote } from "./verdicts";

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
  return {
    config: { ...config, maxClaims: maximum, providerMaxRetries: attempts - 1 },
    searches(count: number, index: number) {
      const slots = available - attempts * (2 + 2 * count) - Number(review) * count;
      return Math.min(searchBudget[mode], Math.floor(slots / count) + Number(index < slots % count));
    },
  };
}

// Stage 1: split the input into claims and drop opinions before spending searches.
async function atomizeClaims(
  input: ExtractedInput,
  config: PipelineConfig,
  atomizer: ClaimAtomizerPort,
  scorer: ProbabilisticScorerPort,
  effectiveDate: string,
): Promise<AtomicClaim[]> {
  const atomized = await atomizer.atomizeClaims(input.extracted_text, config.maxClaims, effectiveDate);
  const candidates = atomized.claims
    .map((text, idx) => ({
      text: text.trim(),
      original_quote: uniqueQuote(input.extracted_text, atomized.original_quotes?.[idx]),
    }))
    .filter(candidate => candidate.text)
    .slice(0, config.maxClaims);
  if (candidates.length === 0) return [];

  const checkability = await scorer.scoreCheckability(candidates.map(candidate => candidate.text));
  return candidates
    .filter((_, idx) => (checkability[idx] ?? 0) >= config.checkabilityThreshold)
    .map((candidate, idx) => ({ claim_id: `claim_${idx + 1}`, ...candidate }));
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
  const claims = await atomizeClaims(input, config, atomizer, scorer, effectiveDate);

  // Stage 2: concurrent retrieval; a failed search only affects its own claim.
  executedNodes.push("retrieve_evidence");
  const searches = await Promise.allSettled(
    claims.map((claim, index) =>
      retrieveEvidence(
        retriever,
        claim.text,
        mode,
        reference_date,
        asOfDate,
        schedule,
        plan.searches(claims.length, index),
      ),
    ),
  );

  // Stage 3: per-claim scoring with evidence, corroboration and URL guardrails.
  executedNodes.push("evaluate_claims");
  const context = { config, mode, historical: !!reference_date, effectiveDate, scorer, explainer, reviewer };
  const verdicts = await Promise.all(
    claims.map((claim, index) => schedule(() => evaluateClaim(context, claim, searches[index]))),
  );

  executedNodes.push("synthesize_report");
  const report = synthesizeReport(config, input, verdicts, { asOfDate, mode, reference_date });

  try {
    for (const event of claimEvents(report)) deps.telemetry?.recordClaim(event);
  } catch {
    // Telemetry is best effort and must never change or fail a report.
  }
  return { report, executedNodes };
}
