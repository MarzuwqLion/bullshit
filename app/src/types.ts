// The Zod schemas in functions/_lib/schemas.ts are the only API contract.
// The UI imports their inferred types so the two sides cannot drift.

export type { ClaimSummary } from "../functions/_lib/librarySchemas";
export type {
  CheckOptions,
  CitedSource,
  ClaimKind,
  ClaimOutcome,
  ClaimVerdict,
  FeedbackIssue,
  FeedbackRequest,
  FeedbackResponse,
  HealthResponse,
  InvestigationDetails,
  InvestigationMode,
  PipelineMetadata,
  SourceStance,
  SourceTier,
  VerdictTier,
  VerificationReport,
} from "../functions/_lib/schemas";
