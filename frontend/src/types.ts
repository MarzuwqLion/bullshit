export type VerdictTier =
  | "VERIFIED"
  | "MOSTLY_TRUE"
  | "MIXED"
  | "MISLEADING"
  | "FALSE"
  | "UNVERIFIED";

export type SourceStance = "supports" | "refutes" | "context";

export interface CitedSource {
  url: string;
  title: string;
  domain: string;
  snippet: string;
  stance: SourceStance;
  stance_confidence: number;
  published_date?: string | null;
}

export interface ClaimVerdict {
  claim_id: string;
  text: string;
  truth_score: number;
  truth_probability: number;
  evidence_sufficiency: number;
  tier: VerdictTier;
  reasoning: string;
  sources: CitedSource[];
}

export interface PipelineMetadata {
  pipeline_version: string;
  prompt_version: string;
  llm_model: string;
  vision_model: string;
  jev_model: string;
  jev_temperature: number;
}

export interface VerificationReport {
  report_id: string;
  input_type: "text" | "screenshot";
  extracted_text: string;
  as_of_date: string;
  overall_score: number;
  overall_tier: VerdictTier;
  summary: string;
  claims: ClaimVerdict[];
  pipeline_metadata: PipelineMetadata;
  processed_at: string;
}

export interface HealthResponse {
  status: "ok";
  configured_providers: Record<string, boolean>;
}
