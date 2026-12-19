import { expect, it } from "vitest";
import { blindTask, datasetSchema, type Protocol } from "./eval-contract";
import { evaluate } from "./eval-score";
import { publicComparison } from "./public-comparison";

const dataset = datasetSchema.parse({
  version: "one",
  cases: [
    {
      id: "secret-id",
      category: "example",
      input_type: "text",
      input: "Private benchmark statement.",
      expected_overall_tier: ["VERIFIED"],
    },
  ],
});
function run(model: string, evidence = "open-web") {
  const protocol: Protocol = {
    as_of_date: "2025-12-15",
    mode: "deep",
    evidence,
    instructions: "Private prompt",
  };
  return evaluate(dataset, protocol, {
    provider: "test",
    model,
    run_id: model,
    recorded_at: "2025-12-15T12:00:00Z",
    settings: { description: "Private settings" },
    predictions: [],
    task_sha256: blindTask(dataset, protocol).task_sha256,
  });
}

it("publishes aggregate failures without individual cases, settings or instructions", () => {
  const release = publicComparison({ reports: [run("one"), run("two")] });
  expect(release.runs[1].outage).toEqual({ n: 1, total: 1 });
  expect(JSON.stringify(release)).not.toMatch(/secret-id|private|comparison_key|task_sha256/i);
});

it("does not release a synthetic replay or a single system as a comparison", () => {
  expect(() => publicComparison({ reports: [run("one"), run("two", "replay:test")] })).toThrow();
  expect(() => publicComparison({ reports: [run("one"), run("one")] })).toThrow();
});
