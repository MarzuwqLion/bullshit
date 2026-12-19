import type { TelemetrySinkPort } from "./ports";
import type { ClaimVerdict, VerificationReport } from "./schemas";

// Calibration events hold labels, scores and counts only: never submitted
// text, claim text, quotes, image bytes, URLs or generated explanations.
export interface ClaimTelemetryEvent {
  event: "claim_evaluated";
  report_id: string;
  claim_id: string;
  input_type: VerificationReport["input_type"];
  mode: VerificationReport["mode"];
  historical: boolean;
  outcome: ClaimVerdict["outcome"];
  tier: ClaimVerdict["tier"];
  truth_score: number;
  evidence_sufficiency: number;
  source_count: number;
  source_groups: number;
  review: string;
  pipeline_version: string;
  prompt_version: string;
}

export function claimEvents(report: VerificationReport): ClaimTelemetryEvent[] {
  return report.claims.map(claim => ({
    event: "claim_evaluated",
    report_id: report.report_id,
    claim_id: claim.claim_id,
    input_type: report.input_type,
    mode: report.mode,
    historical: report.reference_date !== null,
    outcome: claim.outcome,
    tier: claim.tier,
    truth_score: claim.truth_score,
    evidence_sufficiency: claim.evidence_sufficiency,
    source_count: claim.sources.length,
    source_groups: claim.investigation?.source_groups ?? 0,
    review: claim.investigation?.review ?? "not_requested",
    pipeline_version: report.pipeline_metadata.pipeline_version,
    prompt_version: report.pipeline_metadata.prompt_version,
  }));
}

// Workers Logs keeps console output when observability is enabled for the project.
export const consoleTelemetry: TelemetrySinkPort = {
  recordClaim(event) {
    console.info(JSON.stringify(event));
  },
};

// The subset of a Workers Analytics Engine dataset binding the sink needs.
export interface TelemetryDataset {
  writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void;
}

// Analytics Engine writes are fire-and-forget and do not count as subrequests.
// The column order is the query schema: change it only together with saved queries.
export function analyticsEngineTelemetry(dataset: TelemetryDataset): TelemetrySinkPort {
  return {
    recordClaim(event) {
      dataset.writeDataPoint({
        indexes: [event.report_id],
        blobs: [
          event.event,
          event.input_type,
          event.mode,
          event.outcome,
          event.tier,
          event.review,
          event.pipeline_version,
          event.prompt_version,
          event.claim_id,
        ],
        doubles: [
          event.truth_score,
          event.evidence_sufficiency,
          event.source_count,
          event.source_groups,
          event.historical ? 1 : 0,
        ],
      });
    },
  };
}

export interface TelemetryEnv {
  TELEMETRY?: string;
  TELEMETRY_DATASET?: TelemetryDataset;
}

// A bound dataset wins; TELEMETRY=console is the zero-setup fallback; otherwise no telemetry.
export function telemetrySink(env: TelemetryEnv): TelemetrySinkPort | undefined {
  if (env.TELEMETRY_DATASET) return analyticsEngineTelemetry(env.TELEMETRY_DATASET);
  return env.TELEMETRY?.trim().toLowerCase() === "console" ? consoleTelemetry : undefined;
}
