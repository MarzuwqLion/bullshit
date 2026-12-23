import { z } from "zod";

export function validateHttpUrl(raw: string): string {
  const cleaned = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (!/^https?:\/\//i.test(cleaned) || !parsed.hostname) {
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

export const VerdictTierSchema = z.enum(["VERIFIED", "MOSTLY_TRUE", "MIXED", "MISLEADING", "FALSE", "UNVERIFIED"]);
export type VerdictTier = z.infer<typeof VerdictTierSchema>;

export const SourceStanceSchema = z.enum(["supports", "refutes", "context"]);
export type SourceStance = z.infer<typeof SourceStanceSchema>;

// Publisher tier assigned by domainPolicy.ts, never by a model (ADR-007).
export const SourceTierSchema = z.enum(["reference", "established", "unknown", "low"]);
export type SourceTier = z.infer<typeof SourceTierSchema>;

// A reader-facing label for abstentions. It never enters scoring.
export const ClaimKindSchema = z.enum(["factual", "prediction", "untestable"]);
export type ClaimKind = z.infer<typeof ClaimKindSchema>;

// The most sources one claim can cite, in any mode.
export const MAX_CLAIM_SOURCES = 8;

export const InvestigationModeSchema = z.enum(["standard", "deep", "investigative"]);
export type InvestigationMode = z.infer<typeof InvestigationModeSchema>;

const referenceDateSchema = z
  .string()
  .date()
  .refine(
    date => !date.startsWith("0000") && date <= new Date().toISOString().slice(0, 10),
    "Use a valid, non-future date in YYYY-MM-DD format.",
  );

export const VerificationOptionsSchema = z.object({
  mode: InvestigationModeSchema.default("standard"),
  reference_date: referenceDateSchema.nullable().default(null),
});
export type VerificationOptions = z.input<typeof VerificationOptionsSchema>;
export type CheckOptions = z.infer<typeof VerificationOptionsSchema>;

export const InvestigationDetailsSchema = z.object({
  searches_attempted: z.number().int().nonnegative(),
  searches_failed: z.number().int().nonnegative(),
  source_groups: z.number().int().nonnegative(),
  signals: z.array(z.string()),
  review: z.enum(["not_requested", "not_configured", "agreed", "disagreed", "unavailable"]),
  historical_excluded: z.number().int().nonnegative(),
  second_pass: z.boolean().default(false),
});
export type InvestigationDetails = z.infer<typeof InvestigationDetailsSchema>;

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
  tier: SourceTierSchema.default("unknown"),
  published_date: z.string().nullable().optional(),
  origin_group: z.string().default(""),
  attribution: z.string().default(""),
  primary_candidate: z.boolean().default(false),
  related_urls: z.array(httpUrlSchema).default([]),
});
export type CitedSource = z.infer<typeof CitedSourceSchema>;

export const ClaimOutcomeSchema = z.enum([
  "assessed",
  "no_sources",
  "insufficient_evidence",
  "search_unavailable",
  "scoring_unavailable",
  "review_disagreement",
  "review_unavailable",
  "historical_gap",
]);
export type ClaimOutcome = z.infer<typeof ClaimOutcomeSchema>;

export const ClaimVerdictSchema = z
  .object({
    claim_id: z.string().min(1),
    text: z.string().min(1),
    original_quote: z.string().default(""),
    kind: ClaimKindSchema.default("factual"),
    outcome: ClaimOutcomeSchema.default("assessed"),
    investigation: InvestigationDetailsSchema.optional(),
    truth_score: z.number().int().min(0).max(100),
    truth_probability: z.number().min(0).max(1),
    evidence_sufficiency: z.number().min(0).max(1),
    tier: VerdictTierSchema,
    reasoning: z.string().min(1),
    sources: z.array(CitedSourceSchema).default([]),
    citations: z.array(z.string()).default([]),
    citation_passages: z.array(z.string()).default([]),
  })
  .refine(
    ({ reasoning, citation_passages: passages, citations }) =>
      !passages.length ||
      (passages.length === citations.length &&
        passages.every(p => !p || (reasoning.includes(p) && reasoning.indexOf(p) === reasoning.lastIndexOf(p)))),
    { path: ["citation_passages"], message: "Passages must uniquely match the explanation in citation order." },
  )
  .refine(({ citations, sources }) => citations.every(url => sources.some(src => src.url === url)), {
    path: ["citations"],
    message: "Each citation must match a returned source URL.",
  })
  .refine(
    ({ sources }) =>
      sources.every(source =>
        source.related_urls.every(url => url !== source.url && sources.some(other => other.url === url)),
      ),
    { path: ["sources"], message: "Each dependency must match another returned source URL." },
  );
export type ClaimVerdict = z.infer<typeof ClaimVerdictSchema>;

export const PipelineMetadataSchema = z.object({
  pipeline_version: z.string().min(1),
  prompt_version: z.string().min(1),
  llm_model: z.string().min(1),
  vision_model: z.string().min(1),
  jev_model: z.string().min(1),
  jev_temperature: z.number().positive(),
  review_model: z.string().min(1).nullish(),
});
export type PipelineMetadata = z.infer<typeof PipelineMetadataSchema>;

const claimLimitSchema = z.number().int().positive().default(8);

export const VerificationReportSchema = VerificationOptionsSchema.extend({
  report_id: z.string().min(1),
  input_type: z.enum(["text", "screenshot"]),
  extracted_text: z.string(),
  as_of_date: z.string().min(1),
  overall_score: z.number().int().min(0).max(100),
  overall_tier: VerdictTierSchema,
  summary: z.string().min(1),
  claim_limit: claimLimitSchema,
  claims: z.array(ClaimVerdictSchema),
  // Factual statements in the submitted text that no claim was extracted for. While any is
  // listed, the overall verdict stays below VERIFIED (ADR-008).
  unchecked_statements: z.array(z.string()).default([]),
  pipeline_metadata: PipelineMetadataSchema,
  processed_at: z.string().min(1),
});
export type VerificationReport = z.infer<typeof VerificationReportSchema>;

export const TextVerifyRequestSchema = VerificationOptionsSchema.extend({
  text: z.string().min(1).max(15000),
});

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  claim_limit: claimLimitSchema,
  configured_providers: z.record(z.boolean()),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const FeedbackIssueSchema = z.enum(["misunderstanding", "irrelevant", "context", "outdated"]);
export type FeedbackIssue = z.infer<typeof FeedbackIssueSchema>;

export const FeedbackRequestSchema = z
  .object({
    issue: FeedbackIssueSchema,
    tier: VerdictTierSchema,
    outcome: ClaimOutcomeSchema,
    source_stance: SourceStanceSchema.nullable().default(null),
  })
  .strict();
export type FeedbackRequest = z.input<typeof FeedbackRequestSchema>;

export interface FeedbackResponse {
  received: true;
}

// event_dates and kinds are aligned with claims. Both are optional so older ports still parse.
export const AtomizedClaimsOutputSchema = z.object({
  claims: z.array(z.string()).default([]),
  original_quotes: z.array(z.string()).optional(),
  event_dates: z.array(z.string()).optional(),
  kinds: z.array(z.string()).optional(),
});
export type AtomizedClaimsOutput = z.infer<typeof AtomizedClaimsOutputSchema>;

export const GroundedExplanationSchema = z.object({
  reasoning: z.string().min(1),
  cited_urls: z.array(z.string()).default([]),
  citation_passages: z.array(z.string()).optional(),
});
export type GroundedExplanation = z.infer<typeof GroundedExplanationSchema>;

// Internal reviewer response only; never included in the public report.
export const ReviewDecisionSchema = z
  .object({
    decision: z.enum(["supports", "refutes", "mixed", "insufficient"]),
    source_ids: z.array(z.string()).max(MAX_CLAIM_SOURCES),
  })
  .strict();
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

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
