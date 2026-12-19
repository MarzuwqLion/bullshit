import { adjudicate } from "./adjudication";
import type { PipelineConfig } from "./config";
import { hasVerifiedCorroboration } from "./domainPolicy";
import type {
  ExplanationGeneratorPort,
  IndependentReviewerPort,
  ProbabilisticScorerPort,
  RankedEvidence,
} from "./ports";
import type { RetrievalResult } from "./retrieval";
import type { CitedSource, ClaimVerdict, InvestigationDetails, InvestigationMode, JevClaimEvaluation } from "./schemas";
import { manipulationSignals } from "./signals";
import {
  type Abstention,
  type AtomicClaim,
  parseStance,
  sanitizeInlineUrls,
  scoreToTier,
  uniqueQuote,
  unverified,
} from "./verdicts";

export interface EvaluationContext {
  config: PipelineConfig;
  mode: InvestigationMode;
  historical: boolean;
  effectiveDate: string;
  scorer: ProbabilisticScorerPort;
  explainer: ExplanationGeneratorPort;
  reviewer?: IndependentReviewerPort;
}

// Sources Jev judged irrelevant are dropped; dependencies may only point at survivors.
function survivingSources(evidence: RankedEvidence[], scores: JevClaimEvaluation): CitedSource[] {
  const sources = evidence.flatMap((item, index): CitedSource[] => {
    const stance = scores.source_stances[index];
    if (!stance || stance.choice === "irrelevant") return [];
    return [
      {
        url: item.url,
        title: item.title,
        domain: item.domain,
        snippet: item.snippet,
        stance: parseStance(stance.choice),
        stance_confidence: stance.confidence,
        published_date: item.published_date ?? null,
        origin_group: item.origin_group ?? "",
        attribution: item.attribution ?? "",
        primary_candidate: item.primary_candidate ?? false,
        related_urls: item.related_urls ?? [],
      },
    ];
  });
  const urls = new Set(sources.map(source => source.url));
  for (const source of sources) source.related_urls = source.related_urls.filter(url => urls.has(url));
  return sources;
}

// Hard anti-speculation gate (ADR-003): Jev can stay confident without evidence,
// so a verdict needs direct evidence in its own direction.
function insufficientEvidence(config: PipelineConfig, sources: CitedSource[], truthScore: number, sufficiency: number) {
  const stances = new Set(sources.map(source => source.stance));
  return (
    (!stances.has("supports") && !stances.has("refutes")) ||
    (truthScore >= 60 && !stances.has("supports")) ||
    (truthScore < 40 && !stances.has("refutes")) ||
    sufficiency < config.evidenceSufficiencyThreshold
  );
}

// Keep only explanation text and citations that point at retrieved sources.
async function groundedExplanation(
  ctx: EvaluationContext,
  claim: AtomicClaim,
  sources: CitedSource[],
  truthScore: number,
) {
  const allowed = new Set(sources.map(source => source.url));
  const grounded = new Map<string, string>();
  let reasoning = "An explanation is unavailable. You can review the sources below.";
  try {
    const explanation = await ctx.explainer.generateExplanation(
      claim.text,
      scoreToTier(truthScore),
      truthScore,
      sources,
      ctx.effectiveDate,
    );
    const text = explanation.reasoning.trim();
    if (text) {
      reasoning = sanitizeInlineUrls(text, allowed);
      const passages = explanation.citation_passages;
      explanation.cited_urls.forEach((url, i, urls) => {
        if (allowed.has(url) && !grounded.has(url)) {
          grounded.set(url, uniqueQuote(reasoning, passages?.length === urls.length ? passages[i] : ""));
        }
      });
    }
  } catch {
    // Retain the evidence assessment without attributing the fallback text to a source.
  }
  return { reasoning, citations: [...grounded.keys()], passages: [...grounded.values()] };
}

export async function evaluateClaim(
  ctx: EvaluationContext,
  claim: AtomicClaim,
  search: PromiseSettledResult<RetrievalResult>,
): Promise<ClaimVerdict> {
  if (search.status === "rejected") return unverified(claim, "search_unavailable");
  const { evidence, ...coverage } = search.value;
  const investigation: InvestigationDetails = {
    ...coverage,
    source_groups: 0,
    review: ctx.mode === "investigative" && !ctx.reviewer ? "not_configured" : "not_requested",
  };
  const abstain = (outcome: Abstention) => unverified(claim, outcome, investigation);
  investigation.signals.push(...manipulationSignals(claim.text, claim.original_quote, evidence, ctx.effectiveDate));
  if (coverage.searches_failed === coverage.searches_attempted) return abstain("search_unavailable");
  if (evidence.length === 0) return abstain(ctx.historical ? "historical_gap" : "no_sources");

  let scores: JevClaimEvaluation;
  try {
    scores = await ctx.scorer.evaluateClaim(claim.text, evidence, ctx.effectiveDate);
  } catch {
    return abstain("scoring_unavailable");
  }

  const sources = survivingSources(evidence, scores);
  investigation.source_groups = new Set(sources.map(source => source.origin_group)).size;
  let truthProb = Math.round(Math.min(Math.max(scores.claim_truth, 0), 1) * 10000) / 10000;
  let truthScore = Math.round(truthProb * 100);

  if (insufficientEvidence(ctx.config, sources, truthScore, scores.evidence_sufficiency)) {
    const cappedScore = Math.min(truthScore, ctx.config.unverifiedMaxScore);
    return {
      ...abstain("insufficient_evidence"),
      truth_score: cappedScore,
      truth_probability: cappedScore / 100,
      evidence_sufficiency: scores.evidence_sufficiency,
      sources,
    };
  }

  // VERIFIED requires direct support from a high-trust source or two distinct estimated origins.
  if (truthScore >= 80 && !hasVerifiedCorroboration(sources)) {
    truthScore = 79;
    truthProb = Math.min(truthProb, 0.79);
  }

  // A second model can only veto a resolved assessment, never vote it up.
  if (ctx.reviewer) {
    investigation.review = await adjudicate(ctx.reviewer, claim.text, sources, ctx.effectiveDate, truthScore);
    if (investigation.review !== "agreed") {
      return {
        ...abstain(investigation.review === "disagreed" ? "review_disagreement" : "review_unavailable"),
        sources,
        evidence_sufficiency: scores.evidence_sufficiency,
      };
    }
  }

  const { reasoning, citations, passages } = await groundedExplanation(ctx, claim, sources, truthScore);
  return {
    ...claim,
    outcome: "assessed",
    investigation,
    truth_score: truthScore,
    truth_probability: truthProb,
    evidence_sufficiency: scores.evidence_sufficiency,
    tier: scoreToTier(truthScore),
    reasoning,
    citations,
    citation_passages: passages,
    sources: [
      ...citations.flatMap(url => sources.filter(source => source.url === url)),
      ...sources.filter(source => !citations.includes(source.url)),
    ],
  };
}
