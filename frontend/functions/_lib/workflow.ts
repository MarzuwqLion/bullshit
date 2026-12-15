import type { PipelineConfig } from "./config";
import { hasVerifiedCorroboration, isBlockedDomain } from "./domainPolicy";
import { JevClient } from "./jevClient";
import { OpenAIVerificationAdapter } from "./openaiAdapter";
import type {
  ClaimAtomizerPort,
  EvidenceRetrieverPort,
  ExplanationGeneratorPort,
  ProbabilisticScorerPort,
} from "./ports";
import { PROMPT_VERSION } from "./prompts";
import {
  VerificationReportSchema,
  type CitedSource,
  type ClaimVerdict,
  type EvidenceItem,
  type ExtractedInput,
  type SourceStance,
  type VerdictTier,
  type VerificationReport,
} from "./schemas";
import { TavilySearchClient } from "./tavilyClient";

const URL_PATTERN = /https?:\/\/[^\s)\]\}>"',;]+/gi;

export function sanitizeInlineUrls(text: string, allowedUrls: ReadonlySet<string>): string {
  return text.replace(URL_PATTERN, (rawUrl) => {
    const trimmed = rawUrl.replace(/\.+$/, "");
    const trailing = rawUrl.slice(trimmed.length);
    if (allowedUrls.has(trimmed)) {
      return rawUrl;
    }
    return `[unverified-link-removed]${trailing}`;
  });
}

export function scoreToTier(score: number): VerdictTier {
  if (score >= 80) return "VERIFIED";
  if (score >= 60) return "MOSTLY_TRUE";
  if (score >= 40) return "MIXED";
  if (score >= 20) return "MISLEADING";
  return "FALSE";
}

function parseStance(raw: string): SourceStance {
  if (raw === "supports" || raw === "refutes" || raw === "context") {
    return raw;
  }
  return "context";
}

export interface AtomicClaim {
  claim_id: string;
  text: string;
}

export interface PipelineDependencies {
  atomizer?: ClaimAtomizerPort;
  explainer?: ExplanationGeneratorPort;
  scorer?: ProbabilisticScorerPort;
  retriever?: EvidenceRetrieverPort;
  asOfDate?: string;
}

export interface PipelineRunResult {
  report: VerificationReport;
  executedNodes: string[];
}

export async function runVerificationPipeline(
  input: ExtractedInput,
  config: PipelineConfig,
  deps: PipelineDependencies = {}
): Promise<PipelineRunResult> {
  const sharedOpenAI =
    !deps.atomizer || !deps.explainer ? new OpenAIVerificationAdapter(config) : undefined;
  const atomizer: ClaimAtomizerPort = deps.atomizer ?? sharedOpenAI!;
  const explainer: ExplanationGeneratorPort = deps.explainer ?? sharedOpenAI!;
  const scorer: ProbabilisticScorerPort = deps.scorer ?? new JevClient(config);
  const retriever: EvidenceRetrieverPort = deps.retriever ?? new TavilySearchClient(config);

  const asOfDate = deps.asOfDate ?? new Date().toISOString().slice(0, 10);
  const executedNodes: string[] = [];

  // Stage 1: atomize_claims
  executedNodes.push("atomize_claims");
  const atomized = await atomizer.atomizeClaims(
    input.extracted_text,
    config.maxClaims,
    asOfDate
  );
  const candidates = atomized.claims
    .map((c) => c.trim())
    .filter(Boolean)
    .slice(0, config.maxClaims);

  const filteredCandidates: string[] = [];
  if (candidates.length > 0) {
    const checkability = await scorer.scoreCheckability(candidates);
    for (let idx = 0; idx < candidates.length; idx += 1) {
      if ((checkability[idx] ?? 0) >= config.checkabilityThreshold) {
        filteredCandidates.push(candidates[idx]);
      }
    }
  }

  const atomicClaims: AtomicClaim[] = filteredCandidates.map((text, idx) => ({
    claim_id: `claim_${idx + 1}`,
    text,
  }));

  // Stage 2: retrieve_evidence (concurrent with per-claim fault isolation)
  executedNodes.push("retrieve_evidence");
  const evidenceByClaim = new Map<string, EvidenceItem[]>();
  if (atomicClaims.length > 0) {
    const pairs = await Promise.all(
      atomicClaims.map(async (claim): Promise<[string, EvidenceItem[]]> => {
        try {
          const items = await retriever.search(claim.text);
          const cleanItems = items.filter((item) => !isBlockedDomain(item.domain));
          return [claim.claim_id, cleanItems];
        } catch {
          return [claim.claim_id, []];
        }
      })
    );
    for (const [id, items] of pairs) {
      evidenceByClaim.set(id, items);
    }
  }

  // Stage 3: evaluate_claims (concurrent with anti-speculation, corroboration & URL guardrails)
  executedNodes.push("evaluate_claims");
  const evaluateSingleClaim = async (claim: AtomicClaim): Promise<ClaimVerdict> => {
    const evidence = evidenceByClaim.get(claim.claim_id) ?? [];

    if (evidence.length === 0) {
      return {
        claim_id: claim.claim_id,
        text: claim.text,
        truth_score: 0,
        truth_probability: 0,
        evidence_sufficiency: 0,
        tier: "UNVERIFIED",
        reasoning:
          "No verifiable non-satire sources were retrieved for this claim. Marked UNVERIFIED rather than speculating.",
        sources: [],
      };
    }

    let jevEval;
    try {
      jevEval = await scorer.evaluateClaim(claim.text, evidence, asOfDate);
    } catch {
      return {
        claim_id: claim.claim_id,
        text: claim.text,
        truth_score: 0,
        truth_probability: 0,
        evidence_sufficiency: 0,
        tier: "UNVERIFIED",
        reasoning:
          "Probabilistic scoring failed due to an upstream provider error. Marked UNVERIFIED rather than speculating.",
        sources: [],
      };
    }

    const survivingSources: CitedSource[] = [];
    for (let idx = 0; idx < evidence.length; idx += 1) {
      const item = evidence[idx];
      const stanceRes = jevEval.source_stances[idx];
      const rawChoice = stanceRes?.choice ?? "irrelevant";
      if (rawChoice === "irrelevant") continue;
      survivingSources.push({
        url: item.url,
        title: item.title,
        domain: item.domain,
        snippet: item.snippet,
        stance: parseStance(rawChoice),
        stance_confidence: stanceRes?.confidence ?? 0,
        published_date: item.published_date ?? null,
      });
    }

    // Hard anti-speculation gate (ADR-003)
    const insufficient =
      survivingSources.length === 0 ||
      jevEval.evidence_sufficiency < config.evidenceSufficiencyThreshold;

    if (insufficient) {
      const cappedScore = Math.min(
        Math.round(jevEval.claim_truth * 100),
        config.unverifiedMaxScore
      );
      return {
        claim_id: claim.claim_id,
        text: claim.text,
        truth_score: cappedScore,
        truth_probability: Math.round((cappedScore / 100) * 10000) / 10000,
        evidence_sufficiency: jevEval.evidence_sufficiency,
        tier: "UNVERIFIED",
        reasoning:
          "Retrieved sources lacked sufficient direct evidence to verify this claim. Marked UNVERIFIED rather than speculating.",
        sources: survivingSources,
      };
    }

    let truthProb = Math.round(Math.min(Math.max(jevEval.claim_truth, 0), 1) * 10000) / 10000;
    let truthScore = Math.round(truthProb * 100);

    // Anti-catastrophe corroboration guardrail:
    // Require >= 2 distinct domains or a high-trust source to award VERIFIED (80+).
    if (truthScore >= 80 && !hasVerifiedCorroboration(survivingSources)) {
      truthScore = 79;
      truthProb = Math.min(truthProb, 0.79);
    }

    const tier = scoreToTier(truthScore);
    const allowedByUrl = new Map<string, CitedSource>(
      survivingSources.map((src) => [src.url, src])
    );

    let groundedUrls: string[] = [];
    let safeReasoning: string;
    try {
      const explanation = await explainer.generateExplanation(
        claim.text,
        tier,
        truthScore,
        survivingSources,
        asOfDate
      );
      groundedUrls = explanation.cited_urls.filter((url) => allowedByUrl.has(url));
      safeReasoning = sanitizeInlineUrls(
        explanation.reasoning.trim(),
        new Set(allowedByUrl.keys())
      );
    } catch {
      safeReasoning = `Evidence scoring rated this claim ${tier} (${truthScore}/100) across ${survivingSources.length} retrieved source(s).`;
    }

    let finalSources: CitedSource[];
    if (groundedUrls.length > 0) {
      const seen = new Set<string>();
      finalSources = [];
      for (const u of groundedUrls) {
        if (seen.has(u)) continue;
        seen.add(u);
        const src = allowedByUrl.get(u);
        if (src) finalSources.push(src);
      }
      for (const src of survivingSources) {
        if (!seen.has(src.url)) finalSources.push(src);
      }
    } else {
      finalSources = survivingSources;
    }

    return {
      claim_id: claim.claim_id,
      text: claim.text,
      truth_score: truthScore,
      truth_probability: truthProb,
      evidence_sufficiency: jevEval.evidence_sufficiency,
      tier,
      reasoning: safeReasoning,
      sources: finalSources,
    };
  };

  const claimVerdicts = await Promise.all(atomicClaims.map(evaluateSingleClaim));

  // Stage 4: synthesize_report (with asymmetric truth-sandwich guardrail)
  executedNodes.push("synthesize_report");
  const metadata = {
    pipeline_version: config.pipelineVersion,
    prompt_version: PROMPT_VERSION,
    llm_model: config.openaiModel,
    vision_model: config.openaiVisionModel,
    jev_model: config.jevModel,
    jev_temperature: config.jevTemperature,
  };

  let overallScore: number;
  let overallTier: VerdictTier;
  let summary: string;

  if (claimVerdicts.length === 0) {
    overallScore = 0;
    overallTier = "UNVERIFIED";
    summary = "No objectively verifiable factual claims were identified in the submitted content.";
  } else {
    const rawMean = Math.round(
      claimVerdicts.reduce((acc, v) => acc + v.truth_score, 0) / claimVerdicts.length
    );
    const allUnverified = claimVerdicts.every((v) => v.tier === "UNVERIFIED");
    const hasFalseClaim = claimVerdicts.some((v) => v.tier === "FALSE");
    const hasMisleadingClaim = claimVerdicts.some((v) => v.tier === "MISLEADING");

    if (allUnverified) {
      overallScore = Math.min(rawMean, config.unverifiedMaxScore);
      overallTier = "UNVERIFIED";
    } else if (hasFalseClaim) {
      // Anti-catastrophe asymmetric rule: a post with a refuted FALSE claim can never
      // be rated VERIFIED, MOSTLY_TRUE, or MIXED via truth-sandwich averaging.
      overallScore = Math.min(rawMean, 39);
      overallTier = scoreToTier(overallScore);
    } else if (hasMisleadingClaim) {
      overallScore = Math.min(rawMean, 59);
      overallTier = scoreToTier(overallScore);
    } else {
      overallScore = rawMean;
      overallTier = scoreToTier(overallScore);
    }

    const verifiedCount = claimVerdicts.filter(
      (v) => v.tier === "VERIFIED" || v.tier === "MOSTLY_TRUE"
    ).length;
    const falseCount = claimVerdicts.filter(
      (v) => v.tier === "FALSE" || v.tier === "MISLEADING"
    ).length;
    const unverifiedCount = claimVerdicts.filter((v) => v.tier === "UNVERIFIED").length;

    summary =
      `Evaluated ${claimVerdicts.length} claim(s): ` +
      `${verifiedCount} supported, ${falseCount} false/misleading, ${unverifiedCount} unverified. ` +
      `Overall: ${overallTier} (${overallScore}/100).`;
  }

  const report = VerificationReportSchema.parse({
    report_id: crypto.randomUUID(),
    input_type: input.input_type,
    extracted_text: input.extracted_text,
    as_of_date: asOfDate,
    overall_score: overallScore,
    overall_tier: overallTier,
    summary,
    claims: claimVerdicts,
    pipeline_metadata: metadata,
    processed_at: new Date().toISOString(),
  });

  return { report, executedNodes };
}
