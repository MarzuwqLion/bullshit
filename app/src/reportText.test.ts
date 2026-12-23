import { describe, expect, it } from "vitest";
import { dateMentions } from "./components/Investigation";
import { feedbackText, reportText } from "./reportText";
import type { ClaimVerdict, VerificationReport } from "./types";

const url = "https://data.example/record?id=42#results";
const source = {
  url,
  title: "Private source title",
  domain: "data.example",
  snippet: "Private source text",
  stance: "supports" as const,
  stance_confidence: 0.93,
  tier: "unknown" as const,
  origin_group: "data.example",
  attribution: "",
  primary_candidate: false,
  related_urls: [] as string[],
};
const claim: ClaimVerdict = {
  claim_id: "private-claim",
  text: "This happened only once, in 1999.",
  original_quote: "Private quote",
  kind: "factual",
  truth_score: 93,
  truth_probability: 0.93,
  evidence_sufficiency: 0.98,
  tier: "VERIFIED",
  outcome: "assessed",
  reasoning: "93/100. See https://invented.example",
  citations: [url, "https://invented.example"],
  citation_passages: [],
  sources: [source, { ...source, url: "http://other.example/", stance: "context" }],
};
const report: VerificationReport = {
  report_id: "private-report",
  input_type: "text",
  mode: "standard",
  reference_date: null,
  extracted_text: "Private submission",
  as_of_date: "2026-12-17",
  processed_at: "2026-12-17T10:00:00Z",
  claim_limit: 8,
  overall_score: 93,
  overall_tier: "VERIFIED",
  summary: "Private summary",
  claims: [claim],
  unchecked_statements: [],
  pipeline_metadata: {
    pipeline_version: "private",
    prompt_version: "private",
    llm_model: "private",
    vision_model: "private",
    jev_model: "private",
    jev_temperature: 0,
  },
};

describe("local report export", () => {
  it("keeps a historical date and unresolved review visible outside the app", () => {
    const historical = { ...report, reference_date: "2020-01-01" };
    const exported = reportText({
      report: historical,
      claim: {
        ...claim,
        tier: "UNVERIFIED",
        outcome: "review_disagreement",
      },
    });
    expect(exported).toContain("Evidence through 2020-01-01");
    expect(exported).toContain("assessments disagreed");
    expect(exported).not.toContain("As of 2026");
  });

  it("separates explicit dates from ambiguous dates and invalid ISO days", () => {
    expect(dateMentions("In May 2022: 2024-02-29, 2024-02-29, 2025-02-29 and 01/02/2025.")).toEqual([
      "May 2022",
      "2024-02-29",
    ]);
  });

  it("shares a grounded correction with its source but not an unsupported explanation", () => {
    const correction = { ...claim, tier: "FALSE" as const, reasoning: "Two events occurred." };
    expect(reportText({ report, claim: correction })).toContain("Evidence: Two events occurred.");
    expect(reportText({ report, claim: { ...correction, citations: [] } })).not.toContain("Two events");
  });

  it("preserves a single finding, date and exact retrieved links without model prose or scores", () => {
    const text = reportText({ report });
    expect(text).toContain(report.as_of_date);
    expect(text).toContain(claim.text);
    expect(text).toContain("Verified");
    expect(text).toContain(url);
    expect(text).toContain("http://other.example/");
    expect(text).not.toMatch(/private|invented|93|0\.98/i);
  });

  it("counts unchecked statements without quoting the submitted text", () => {
    const partial = { ...report, unchecked_statements: ["A private sentence that was skipped."] };
    expect(reportText({ report: partial })).toContain("Not checked: 1 other statement in the submitted text.");
    expect(reportText({ report: partial })).not.toContain("private sentence");
    // A single finding is exported on its own, so the note about the rest of the text stays out.
    expect(reportText({ report: partial, claim })).not.toContain("Not checked");
    expect(reportText({ report })).not.toContain("Not checked");
  });

  it("rejects unsafe links and deduplicates retrieved URLs", () => {
    const sources = [url, url, "javascript:alert(1)", "https://user:pass@data.example", "https://bad link"].map(
      item => ({ ...source, url: item }),
    );
    const text = reportText({ report, claim: { ...claim, sources } });
    expect(text.split(url)).toHaveLength(2);
    expect(text).not.toMatch(/javascript|pass|bad link/);
  });

  it("numbers sources in the same order as the finding and feedback selector", () => {
    const refutation = { ...source, url: "https://counter.example/", stance: "refutes" as const };
    const negative: ClaimVerdict = { ...claim, tier: "FALSE", sources: [...claim.sources, refutation] };
    const text = reportText({ report, claim: negative });
    expect(text).toContain(`[1] refutes: ${refutation.url}`);
    expect(text).toContain(`[2] cited, supports: ${url}`);
    expect(text).toContain("[3] context:");
  });

  it("requires opt-in and never appends a screenshot transcript, example input or finding input", () => {
    expect(reportText({ report }, true)).toContain(report.extracted_text);
    expect(reportText({ report, claim }, true)).not.toContain(report.extracted_text);
    expect(reportText({ report: { ...report, input_type: "screenshot" } }, true)).not.toContain(report.extracted_text);
    const example = reportText({ report, example: true }, true);
    expect(example).toContain("Example");
    expect(example).not.toContain(report.extracted_text);
  });

  it.each([
    ["search_unavailable", "search was unavailable"],
    ["scoring_unavailable", "could not be assessed"],
    ["no_sources", "no relevant sources"],
    ["insufficient_evidence", "insufficient"],
  ] as const)("keeps %s distinct from false and isolates the selected claim", (outcome, reason) => {
    const second: ClaimVerdict = {
      ...claim,
      claim_id: "second",
      text: "Another claim.",
      tier: "UNVERIFIED",
      outcome,
      sources: [],
      citations: [],
    };
    const multiple = { ...report, claims: [claim, second] };
    const whole = reportText({ report: multiple });
    expect(whole).toContain(claim.text);
    expect(whole).toContain(second.text);
    const one = reportText({ report: multiple, claim: second });
    expect(one).toContain("Unverified");
    expect(one).toContain(reason);
    expect(one).not.toContain(claim.text);
    expect(one).not.toContain(url);
  });
});

it("exports only fixed feedback labels and claim/source positions", () => {
  const props = { report, claim };
  expect(feedbackText(props, "irrelevant", 1)).toBe(
    "Fact-check feedback\nClaim 1: Verified\nA source is irrelevant.\nSource 2 in this claim’s source list.",
  );
  for (const issue of ["misunderstanding", "context", "outdated"] as const) {
    expect(feedbackText(props, issue, 1)).not.toMatch(/private|example|1999|2026|93|source 2/i);
  }
});
