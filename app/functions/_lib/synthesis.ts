import type { PipelineConfig } from "./config";
import { PROMPT_VERSION } from "./prompts";
import {
  type ClaimVerdict,
  type ExtractedInput,
  type InvestigationMode,
  type PipelineMetadata,
  type VerdictTier,
  type VerificationReport,
  VerificationReportSchema,
} from "./schemas";
import { scoreToTier } from "./verdicts";

const reviewRan = new Set(["agreed", "disagreed", "unavailable"]);
// The top of MOSTLY_TRUE: a text with a statement nobody checked is never VERIFIED (ADR-008).
const UNCHECKED_MAX_SCORE = 79;

function metadata(config: PipelineConfig, claims: ClaimVerdict[]): PipelineMetadata {
  return {
    pipeline_version: config.pipelineVersion,
    prompt_version: PROMPT_VERSION,
    llm_model: config.openaiModel,
    vision_model: config.openaiVisionModel,
    jev_model: config.jevModel,
    jev_temperature: config.jevTemperature,
    review_model: claims.some(c => c.investigation && reviewRan.has(c.investigation.review))
      ? config.reviewModel?.trim() || null
      : null,
  };
}

// Asymmetric truth-sandwich guardrail (ADR-004): true setup claims cannot
// average away a false one, and unknown claims are not zero votes.
function overall(config: PipelineConfig, claims: ClaimVerdict[], unchecked: number) {
  if (claims.length === 0) {
    return {
      score: 0,
      tier: "UNVERIFIED" as VerdictTier,
      summary: "No objectively verifiable factual claims were identified in the submitted content.",
    };
  }
  const counts: Record<VerdictTier, number> = {
    VERIFIED: 0,
    MOSTLY_TRUE: 0,
    MIXED: 0,
    MISLEADING: 0,
    FALSE: 0,
    UNVERIFIED: 0,
  };
  let resolvedSum = 0;
  for (const verdict of claims) {
    counts[verdict.tier] += 1;
    if (verdict.tier !== "UNVERIFIED") resolvedSum += verdict.truth_score;
  }

  // Scores are nonnegative: Math.round implements half-up.
  const resolvedCount = claims.length - counts.UNVERIFIED;
  let score = resolvedCount ? Math.round(resolvedSum / resolvedCount) : 0;
  if (counts.FALSE) score = Math.min(score, 39);
  else if (counts.MISLEADING) score = Math.min(score, 59);
  else if (counts.UNVERIFIED) score = Math.min(score, config.unverifiedMaxScore);
  if (unchecked) score = Math.min(score, UNCHECKED_MAX_SCORE);

  const tier: VerdictTier =
    counts.UNVERIFIED && !counts.FALSE && !counts.MISLEADING ? "UNVERIFIED" : scoreToTier(score);
  const summary =
    `Checked ${claims.length} ${claims.length === 1 ? "claim" : "claims"}: ` +
    `${counts.VERIFIED} verified, ${counts.MOSTLY_TRUE} mostly true, ${counts.MIXED} mixed, ` +
    `${counts.MISLEADING} misleading, ${counts.FALSE} false, ${counts.UNVERIFIED} unverified.` +
    (unchecked ? ` ${unchecked} other ${unchecked === 1 ? "statement was" : "statements were"} not checked.` : "");
  return { score, tier, summary };
}

export function synthesizeReport(
  config: PipelineConfig,
  input: ExtractedInput,
  claims: ClaimVerdict[],
  run: { asOfDate: string; mode: InvestigationMode; reference_date: string | null; unchecked?: string[] },
): VerificationReport {
  const unchecked = run.unchecked ?? [];
  const { score, tier, summary } = overall(config, claims, unchecked.length);
  return VerificationReportSchema.parse({
    report_id: crypto.randomUUID(),
    input_type: input.input_type,
    extracted_text: input.extracted_text,
    as_of_date: run.asOfDate,
    mode: run.mode,
    reference_date: run.reference_date,
    overall_score: score,
    overall_tier: tier,
    summary,
    claim_limit: config.maxClaims,
    claims,
    unchecked_statements: unchecked,
    pipeline_metadata: metadata(config, claims),
    processed_at: new Date().toISOString(),
  });
}
