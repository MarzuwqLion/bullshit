import type { ClaimVerdict, VerificationReport } from "./types";

// Editorial examples. No provider is called, and no model scores are displayed or exported.
function exampleClaim(
  text: string,
  reasoning: string,
  tier: "VERIFIED" | "FALSE",
  title: string,
  url: string,
  snippet: string,
  published_date?: string,
): ClaimVerdict {
  return {
    text,
    reasoning,
    tier,
    claim_id: "",
    original_quote: text,
    kind: "factual",
    outcome: "assessed",
    citations: [url],
    citation_passages: [],
    truth_score: 0,
    truth_probability: 0,
    evidence_sufficiency: 0,
    investigation: {
      searches_attempted: 0,
      searches_failed: 0,
      historical_excluded: 0,
      second_pass: false,
      source_groups: 1,
      review: "not_requested",
      signals: text.includes("never")
        ? ["A single counterexample is enough to disprove a claim that something never happens."]
        : [],
    },
    sources: [
      {
        origin_group: "example",
        attribution: "Editorial example",
        primary_candidate: false,
        related_urls: [],
        url,
        title,
        domain: new URL(url).hostname.replace(/^www\./, ""),
        snippet,
        published_date,
        stance_confidence: 0,
        // Editorial examples carry no policy tier, so no publisher label is shown.
        tier: "unknown",
        stance: tier === "VERIFIED" ? "supports" : "refutes",
      },
    ],
  };
}

function example(id: string, ...items: ClaimVerdict[]): VerificationReport {
  const claims = items.map((item, i) => ({ ...item, claim_id: `claim_${i + 1}` }));
  return {
    report_id: `example-${id}`,
    input_type: "text",
    mode: "standard",
    reference_date: null,
    claims,
    unchecked_statements: [],
    extracted_text: claims.map(c => c.text).join(" "),
    claim_limit: 8,
    as_of_date: "2026-12-17",
    processed_at: "2026-12-17T00:00:00Z",
    overall_score: 0,
    overall_tier: claims.length === 1 ? claims[0].tier : "MISLEADING",
    summary: "Illustrative report",
    pipeline_metadata: {
      pipeline_version: "Example",
      prompt_version: "",
      llm_model: "",
      vision_model: "",
      jev_model: "",
      jev_temperature: 0,
    },
  };
}

const moon = "https://science.nasa.gov/moon/facts/";
export const examples = [
  example(
    "lightning",
    exampleClaim(
      "Lightning never strikes the same place twice.",
      "Lightning can hit the same place repeatedly. Tall, isolated structures are especially likely to be struck again.",
      "FALSE",
      "National Weather Service · Lightning Myths",
      "https://www.weather.gov/safety/lightning-myths",
      "Lightning often strikes the same place repeatedly, especially if it's a tall, pointy, isolated object.",
    ),
  ),
  example(
    "wall",
    exampleClaim(
      "The Great Wall is visible from the Moon.",
      "You can’t see the Great Wall from the Moon. Even from Earth orbit, astronauts need powerful lenses to photograph it clearly.",
      "FALSE",
      "NASA · Great Wall",
      "https://www.nasa.gov/image-article/great-wall/",
      "Despite myths to the contrary, the wall isn't visible from the moon, and is difficult or impossible to see from Earth orbit without the high-powered lenses used for this photo.",
      "2009-04-02",
    ),
  ),
  example(
    "moon",
    exampleClaim(
      "The Moon orbits Earth.",
      "The Moon completes one orbit around Earth in about 27 days.",
      "VERIFIED",
      "NASA · Moon Facts",
      moon,
      "The Moon makes a complete orbit around Earth in 27 Earth days and rotates or spins at that same rate, or in that same amount of time.",
    ),
    exampleClaim(
      "It has no atmosphere.",
      "The Moon has an extremely thin atmosphere called an exosphere. It isn’t breathable.",
      "FALSE",
      "NASA · Moon Facts",
      moon,
      "The Moon has a very thin and tenuous atmosphere called an exosphere.",
    ),
  ),
];
