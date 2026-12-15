import type {
  AtomizedClaimsOutput,
  CitedSource,
  EvidenceItem,
  GroundedExplanation,
  JevClaimEvaluation,
  VerdictTier,
} from "./schemas";

export interface VisionTranscriberPort {
  transcribeImage(dataUri: string): Promise<string>;
}

export interface ClaimAtomizerPort {
  atomizeClaims(
    text: string,
    maxClaims: number,
    asOfDate: string
  ): Promise<AtomizedClaimsOutput>;
}

export interface ExplanationGeneratorPort {
  generateExplanation(
    claimText: string,
    tier: VerdictTier,
    truthScore: number,
    sources: CitedSource[],
    asOfDate: string
  ): Promise<GroundedExplanation>;
}

export interface EvidenceRetrieverPort {
  search(query: string): Promise<EvidenceItem[]>;
}

export interface ProbabilisticScorerPort {
  scoreCheckability(claims: string[]): Promise<Record<number, number>>;
  evaluateClaim(
    claimText: string,
    evidence: EvidenceItem[],
    asOfDate: string
  ): Promise<JevClaimEvaluation>;
}
