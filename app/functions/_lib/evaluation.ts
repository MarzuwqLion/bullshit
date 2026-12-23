import { adjudicate } from "./adjudication";
import type { PipelineConfig } from "./config";
import { hasCorroboration, tierOf } from "./domainPolicy";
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
  contradictsTier,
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

// The scored state of one claim before review and explanation. `retry` asks the workflow
// for the one bounded second search pass (ADR-007); it is a request, never a guarantee.
export type Assessment =
  | { resolved: false; retry: boolean; verdict: ClaimVerdict }
  | {
      resolved: true;
      retry: boolean;
      claim: AtomicClaim;
      investigation: InvestigationDetails;
      sources: CitedSource[];
      sufficiency: number;
      truthScore: number;
      truthProb: number;
    };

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
        tier: tierOf(item),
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

// Hard anti-speculation gate (ADR-003): Jev can stay confident without evidence, so a
// verdict needs direct evidence in its own direction. Self-published pages can add
// background but never count as that direct evidence (ADR-007).
function insufficientEvidence(config: PipelineConfig, sources: CitedSource[], truthScore: number, sufficiency: number) {
  const stances = new Set(sources.filter(source => source.tier !== "low").map(source => source.stance));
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
  const tier = scoreToTier(truthScore);
  let reasoning = "An explanation is unavailable. You can review the sources below.";
  try {
    const explanation = await ctx.explainer.generateExplanation(
      claim.text,
      tier,
      truthScore,
      sources,
      ctx.effectiveDate,
    );
    const text = explanation.reasoning.trim();
    // An explanation that announces the opposite verdict is dropped, with its citations.
    if (text && !contradictsTier(text, tier)) {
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

// Stage 3, first half: score the evidence and apply the deterministic gates.
export async function assessClaim(
  ctx: EvaluationContext,
  claim: AtomicClaim,
  search: PromiseSettledResult<RetrievalResult>,
): Promise<Assessment> {
  const settled = (verdict: ClaimVerdict, retry = false): Assessment => ({ resolved: false, retry, verdict });
  if (search.status === "rejected") return settled(unverified(claim, "search_unavailable"));
  const { evidence, searches_attempted, searches_failed, historical_excluded, second_pass, signals } = search.value;
  const investigation: InvestigationDetails = {
    searches_attempted,
    searches_failed,
    historical_excluded,
    second_pass,
    source_groups: 0,
    signals: [...signals, ...manipulationSignals(claim.text, claim.original_quote, evidence, ctx.effectiveDate)],
    review: ctx.mode === "investigative" && !ctx.reviewer ? "not_configured" : "not_requested",
  };
  const abstain = (outcome: Abstention) => unverified(claim, outcome, investigation);
  if (searches_failed === searches_attempted) return settled(abstain("search_unavailable"));
  if (evidence.length === 0) {
    return ctx.historical ? settled(abstain("historical_gap")) : settled(abstain("no_sources"), true);
  }

  let scores: JevClaimEvaluation;
  try {
    scores = await ctx.scorer.evaluateClaim(claim.text, evidence, ctx.effectiveDate);
  } catch {
    return settled(abstain("scoring_unavailable"));
  }

  const sources = survivingSources(evidence, scores);
  investigation.source_groups = new Set(sources.map(source => source.origin_group)).size;
  let truthProb = Math.round(Math.min(Math.max(scores.claim_truth, 0), 1) * 10000) / 10000;
  let truthScore = Math.round(truthProb * 100);

  if (insufficientEvidence(ctx.config, sources, truthScore, scores.evidence_sufficiency)) {
    const cappedScore = Math.min(truthScore, ctx.config.unverifiedMaxScore);
    return settled(
      {
        ...abstain("insufficient_evidence"),
        truth_score: cappedScore,
        truth_probability: cappedScore / 100,
        evidence_sufficiency: scores.evidence_sufficiency,
        sources,
      },
      true,
    );
  }

  // VERIFIED requires a supporting reference source or two established origin groups.
  if (truthScore >= 80 && !hasCorroboration(sources, "supports")) {
    truthScore = 79;
    truthProb = Math.min(truthProb, 0.79);
  }

  // FALSE on the same thin footing asks for the second pass. It keeps its label if nothing
  // more is found: capping it would let a thinly refuted claim escape the overall cap (ADR-004).
  const thin = truthScore < 20 && !hasCorroboration(sources, "refutes");
  if (thin) {
    investigation.signals.push(
      "Sourcing: no reference source and fewer than two established publishers directly contradict this claim. Read the sources before relying on the rating.",
    );
  }
  // Trusted sources disagree when each direction is corroborated on its own. The rating stands,
  // with a note, but the claim asks for the second pass first (ADR-008).
  const contested = hasCorroboration(sources, "supports") && hasCorroboration(sources, "refutes");
  if (contested) {
    investigation.signals.push(
      "Sourcing: trusted sources point both ways on this claim. Read both sides before relying on the rating.",
    );
  }
  return {
    resolved: true,
    // An undecided score also asks to look again: more evidence often settles it.
    retry: thin || contested || scoreToTier(truthScore) === "MIXED",
    claim,
    investigation,
    sources,
    sufficiency: scores.evidence_sufficiency,
    truthScore,
    truthProb,
  };
}

// The second pass selected the same sources: keep the first assessment and record the searches.
export function noteSecondPass(assessment: Assessment, search: RetrievalResult): void {
  const details = assessment.resolved ? assessment.investigation : assessment.verdict.investigation;
  if (!details) return;
  details.searches_attempted = search.searches_attempted;
  details.searches_failed = search.searches_failed;
  details.historical_excluded = search.historical_excluded;
  details.second_pass = true;
}

// Stage 3, second half: optional independent review, then the grounded explanation.
export async function finalizeClaim(ctx: EvaluationContext, assessment: Assessment): Promise<ClaimVerdict> {
  if (!assessment.resolved) return assessment.verdict;
  const { claim, investigation, sources, sufficiency, truthScore, truthProb } = assessment;

  // A second model can only veto a resolved assessment, never vote it up.
  if (ctx.reviewer) {
    investigation.review = await adjudicate(ctx.reviewer, claim.text, sources, ctx.effectiveDate, truthScore);
    if (investigation.review !== "agreed") {
      return {
        ...unverified(
          claim,
          investigation.review === "disagreed" ? "review_disagreement" : "review_unavailable",
          investigation,
        ),
        sources,
        evidence_sufficiency: sufficiency,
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
    evidence_sufficiency: sufficiency,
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
