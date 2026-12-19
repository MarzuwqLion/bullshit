import type {
  AtomizedClaimsOutput,
  CitedSource,
  EvidenceItem,
  GroundedExplanation,
  JevClaimEvaluation,
  ReviewDecision,
  VerdictTier,
} from "./schemas";
import type { ClaimTelemetryEvent } from "./telemetry";

export interface VisionTranscriberPort {
  transcribeImage(dataUri: string): Promise<string>;
}

export interface ClaimAtomizerPort {
  atomizeClaims(text: string, maxClaims: number, asOfDate: string): Promise<AtomizedClaimsOutput>;
}

export interface ExplanationGeneratorPort {
  generateExplanation(
    claimText: string,
    tier: VerdictTier,
    truthScore: number,
    sources: CitedSource[],
    asOfDate: string,
  ): Promise<GroundedExplanation>;
}

export interface EvidenceRetrieverPort {
  search(query: string, referenceDate?: string | null, signal?: AbortSignal): Promise<EvidenceItem[]>;
}

export type RankedEvidence = EvidenceItem &
  Partial<Pick<CitedSource, "origin_group" | "attribution" | "primary_candidate" | "related_urls">>;

export type ReviewSource = Pick<
  CitedSource,
  "title" | "domain" | "snippet" | "published_date" | "origin_group" | "primary_candidate"
> & { id: string };

export interface IndependentReviewerPort {
  reviewClaim(
    claimText: string,
    sources: ReviewSource[],
    asOfDate: string,
    signal?: AbortSignal,
  ): Promise<ReviewDecision>;
}

export interface ProbabilisticScorerPort {
  scoreCheckability(claims: string[]): Promise<Record<number, number>>;
  evaluateClaim(claimText: string, evidence: RankedEvidence[], asOfDate: string): Promise<JevClaimEvaluation>;
}

export interface TelemetrySinkPort {
  recordClaim(event: ClaimTelemetryEvent): void;
}
