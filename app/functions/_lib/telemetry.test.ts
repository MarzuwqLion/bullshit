import { describe, expect, it, vi } from "vitest";
import {
  analyticsEngineTelemetry,
  type ClaimTelemetryEvent,
  consoleTelemetry,
  type TelemetryDataset,
  telemetrySink,
} from "./telemetry";

const event: ClaimTelemetryEvent = {
  event: "claim_evaluated",
  report_id: "report-1",
  claim_id: "claim-1",
  input_type: "text",
  mode: "deep",
  historical: true,
  outcome: "assessed",
  tier: "VERIFIED",
  truth_score: 91,
  evidence_sufficiency: 0.82,
  source_count: 3,
  source_groups: 2,
  review: "not_requested",
  pipeline_version: "test-pipeline",
  prompt_version: "test-prompt",
  kind: "factual",
  strong_sources: 2,
  second_pass: true,
};

function dataset() {
  const writeDataPoint = vi.fn<TelemetryDataset["writeDataPoint"]>();
  return { writeDataPoint, binding: { writeDataPoint } };
}

describe("Analytics Engine telemetry", () => {
  it("writes one fixed-order point of labels and numbers per claim", () => {
    const { writeDataPoint, binding } = dataset();
    analyticsEngineTelemetry(binding).recordClaim(event);
    expect(writeDataPoint).toHaveBeenCalledWith({
      indexes: ["report-1"],
      blobs: [
        "claim_evaluated",
        "text",
        "deep",
        "assessed",
        "VERIFIED",
        "not_requested",
        "test-pipeline",
        "test-prompt",
        "claim-1",
        "factual",
      ],
      doubles: [91, 0.82, 3, 2, 1, 2, 1],
    });
  });

  it("prefers a bound dataset, falls back to console only when asked, and is otherwise off", () => {
    const { writeDataPoint, binding } = dataset();
    telemetrySink({ TELEMETRY: "console", TELEMETRY_DATASET: binding })?.recordClaim(event);
    expect(writeDataPoint).toHaveBeenCalledOnce();
    expect(telemetrySink({ TELEMETRY: " Console " })).toBe(consoleTelemetry);
    expect(telemetrySink({})).toBeUndefined();
    expect(telemetrySink({ TELEMETRY: "analytics" })).toBeUndefined();
  });
});
