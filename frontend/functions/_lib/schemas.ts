import { z } from "zod";

export function validateHttpUrl(raw: string): string {
  const cleaned = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
    throw new Error(`URL must use http or https with a valid host: ${raw}`);
  }
  return cleaned;
}

const httpUrlSchema = z
  .string()
  .min(1)
  .transform((val, ctx) => {
    try {
      return validateHttpUrl(val);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : "Invalid HTTP(S) URL",
      });
      return z.NEVER;
    }
  });

export const VerdictTierSchema = z.enum([
  "VERIFIED",
  "MOSTLY_TRUE",
  "MIXED",
  "MISLEADING",
  "FALSE",
  "UNVERIFIED",
]);
export type VerdictTier = z.infer<typeof VerdictTierSchema>;

export const SourceStanceSchema = z.enum(["supports", "refutes", "context"]);
export type SourceStance = z.infer<typeof SourceStanceSchema>;

export const ExtractedInputSchema = z.object({
  input_type: z.enum(["text", "screenshot"]),
  extracted_text: z.string().min(1),
  raw_char_count: z.number().int().min(0),
});
export type ExtractedInput = z.infer<typeof ExtractedInputSchema>;

export const EvidenceItemSchema = z.object({
  url: httpUrlSchema,
  title: z.string().default(""),
  domain: z.string().default(""),
  snippet: z.string().default(""),
  score: z.number().min(0).default(0),
  published_date: z.string().nullable().optional(),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const CitedSourceSchema = z.object({
  url: httpUrlSchema,
  title: z.string().default(""),
  domain: z.string().default(""),
  snippet: z.string().default(""),
  stance: SourceStanceSchema,
  stance_confidence: z.number().min(0).max(1).default(0),
  published_date: z.string().nullable().optional(),
});
export type CitedSource = z.infer<typeof CitedSourceSchema>;

export const ClaimVerdictSchema = z.object({
  claim_id: z.string().min(1),
  text: z.string().min(1),
  truth_score: z.number().int().min(0).max(100),
  truth_probability: z.number().min(0).max(1),
  evidence_sufficiency: z.number().min(0).max(1),
  tier: VerdictTierSchema,
  reasoning: z.string().min(1),
  sources: z.array(CitedSourceSchema).default([]),
});
export type ClaimVerdict = z.infer<typeof ClaimVerdictSchema>;

export const PipelineMetadataSchema = z.object({
  pipeline_version: z.string().min(1),
  prompt_version: z.string().min(1),
  llm_model: z.string().min(1),
  vision_model: z.string().min(1),
  jev_model: z.string().min(1),
  jev_temperature: z.number().positive(),
});
export type PipelineMetadata = z.infer<typeof PipelineMetadataSchema>;

export const VerificationReportSchema = z.object({
  report_id: z.string().min(1),
  input_type: z.enum(["text", "screenshot"]),
  extracted_text: z.string(),
  as_of_date: z.string().min(1),
  overall_score: z.number().int().min(0).max(100),
  overall_tier: VerdictTierSchema,
  summary: z.string().min(1),
  claims: z.array(ClaimVerdictSchema),
  pipeline_metadata: PipelineMetadataSchema,
  processed_at: z.string().min(1),
});
export type VerificationReport = z.infer<typeof VerificationReportSchema>;

export const TextVerifyRequestSchema = z.object({
  text: z.string().min(1).max(15000),
});

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  configured_providers: z.record(z.boolean()),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const AtomizedClaimsOutputSchema = z.object({
  claims: z.array(z.string()).default([]),
});
export type AtomizedClaimsOutput = z.infer<typeof AtomizedClaimsOutputSchema>;

export const GroundedExplanationSchema = z.object({
  reasoning: z.string().min(1),
  cited_urls: z.array(z.string()).default([]),
});
export type GroundedExplanation = z.infer<typeof GroundedExplanationSchema>;

export interface JevChoiceResult {
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface JevClaimEvaluation {
  evidence_sufficiency: number;
  claim_truth: number;
  raw_evidence_sufficiency: number;
  raw_claim_truth: number;
  source_stances: Record<number, JevChoiceResult>;
}
