import { describe, expect, it } from "vitest";
import { description, summary } from "./findings";
import type { ClaimVerdict } from "./types";

const base: ClaimVerdict = {
  claim_id: "claim_1",
  text: "Bitcoin will be worth more than $1 million by 2030.",
  original_quote: "",
  kind: "factual",
  truth_score: 0,
  truth_probability: 0,
  evidence_sufficiency: 0,
  tier: "UNVERIFIED",
  outcome: "insufficient_evidence",
  reasoning: "",
  citations: [],
  citation_passages: [],
  sources: [],
};

describe("Withheld findings", () => {
  it("asks for more context only when context could help", () => {
    expect(description(base)).toContain("Add a date, place or other context");
    expect(description({ ...base, outcome: "no_sources" })).toContain("no relevant sources");
  });

  it.each(["insufficient_evidence", "no_sources"] as const)("explains a prediction after %s", outcome => {
    const claim: ClaimVerdict = { ...base, outcome, kind: "prediction" };
    expect(description(claim)).toBe(
      "This is a prediction about something that hasn’t happened yet, so it can’t be checked now.",
    );
    expect(summary(claim)).toBe("Unverified — this is a prediction that can’t be checked yet.");
  });

  it("explains an untestable claim", () => {
    const claim: ClaimVerdict = { ...base, kind: "untestable" };
    expect(description(claim)).toBe(
      "This claim is worded so that no evidence could confirm or refute it, so it can’t be checked.",
    );
    expect(description(claim)).not.toContain("try again");
  });

  it("keeps outage and saved-report wording unchanged", () => {
    const outage: ClaimVerdict = { ...base, outcome: "search_unavailable", kind: "prediction" };
    expect(description(outage)).toBe("Web search was unavailable. We couldn’t look for evidence.");
    // A report saved before claim kinds existed has no kind.
    const saved = { ...base, kind: undefined } as unknown as ClaimVerdict;
    expect(description(saved)).toContain("Add a date, place or other context");
    // An assessed claim shows its explanation whatever its kind.
    const assessed: ClaimVerdict = {
      ...base,
      outcome: "assessed",
      tier: "FALSE",
      kind: "prediction",
      reasoning: "No.",
    };
    expect(description(assessed)).toBe("No.");
  });
});
