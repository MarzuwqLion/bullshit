import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequestGet } from "../api/health";
import { onRequestPost } from "../api/verify/text";
import { resolveConfig } from "./config";
import { errorResponse } from "./http";
import { extractFromText } from "./ingestion";
import { JevClient } from "./jevClient";
import { OpenAIVerificationAdapter } from "./openaiAdapter";
import { HttpStatusError } from "./retry";
import {
  ClaimVerdictSchema,
  EvidenceItemSchema,
  HealthResponseSchema,
  type JevClaimEvaluation,
  type SourceStance,
  VerificationReportSchema,
} from "./schemas";
import { TavilySearchClient } from "./tavilyClient";
import { type PipelineDependencies, runVerificationPipeline } from "./workflow";

const config = resolveConfig({
  OPENAI_API_KEY: "test",
  TAVILY_API_KEY: "test",
  TYPESAFE_API_KEY: "test",
  PROVIDER_MAX_RETRIES: "0",
});

function source(host: string) {
  return EvidenceItemSchema.parse({ url: `https://${host}/article`, domain: host });
}

function assessment(score: number, ...stances: SourceStance[]): JevClaimEvaluation {
  return {
    evidence_sufficiency: 0.95,
    raw_evidence_sufficiency: 0.95,
    claim_truth: score / 100,
    raw_claim_truth: score / 100,
    source_stances: Object.fromEntries(
      stances.map((choice, i) => [i, { choice, probabilities: {}, confidence: 0.95 }]),
    ),
  };
}

// Each score represents one claim. A null score simulates an empty search.
async function check(scores: (number | null)[], overrides: PipelineDependencies = {}) {
  const claims = scores.map((_, i) => `Statement ${i}.`);
  const { report } = await runVerificationPipeline(extractFromText(claims.join(" ")), config, {
    atomizer: {
      async atomizeClaims() {
        return { claims };
      },
    },
    retriever: {
      async search(text) {
        // Second-pass searches append an angle to the claim, so match on the prefix.
        return scores[claims.findIndex(claim => text.startsWith(claim))] === null ? [] : [source("reuters.com")];
      },
    },
    scorer: {
      async scoreCheckability() {
        return Object.fromEntries(claims.map((_, i) => [i, 1]));
      },
      async evaluateClaim(text) {
        const score = scores[claims.indexOf(text)]!;
        return assessment(score, score < 40 ? "refutes" : "supports");
      },
    },
    explainer: {
      async generateExplanation() {
        return { reasoning: "Based on the evidence.", cited_urls: [] };
      },
    },
    ...overrides,
  });
  return report;
}

afterEach(() => vi.unstubAllGlobals());

describe("Report evidence and aggregation", () => {
  it("still gates direct support when sufficiency is low", async () => {
    const report = await check([99], {
      scorer: {
        async scoreCheckability() {
          return { 0: 1 };
        },
        async evaluateClaim() {
          return { ...assessment(99, "supports"), evidence_sufficiency: 0.49 };
        },
      },
    });
    expect(report.claims[0]).toMatchObject({
      tier: "UNVERIFIED",
      outcome: "insufficient_evidence",
      truth_score: 25,
      citations: [],
    });
  });

  it.each([
    { hosts: ["bbc.co.uk", "nasa.gov"], stances: ["context", "context"], score: 25, tier: "UNVERIFIED" },
    { hosts: ["nasa.gov"], stances: ["refutes"], score: 25, tier: "UNVERIFIED" },
    { hosts: ["local.example", "nasa.gov"], stances: ["supports", "context"], score: 79, tier: "MOSTLY_TRUE" },
    { hosts: ["local.example", "nasa.gov"], stances: ["supports", "refutes"], score: 79, tier: "MOSTLY_TRUE" },
    { hosts: ["www.paper.com", "news.paper.com"], stances: ["supports", "supports"], score: 79, tier: "MOSTLY_TRUE" },
    // Two unknown publishers no longer corroborate each other (ADR-007).
    { hosts: ["paper.co.uk", "other.co.uk"], stances: ["supports", "supports"], score: 79, tier: "MOSTLY_TRUE" },
    // One established publisher under two hostnames is still one publisher.
    {
      hosts: ["www.telegraph.co.uk", "news.telegraph.co.uk"],
      stances: ["supports", "supports"],
      score: 79,
      tier: "MOSTLY_TRUE",
    },
    { hosts: ["telegraph.co.uk", "independent.co.uk"], stances: ["supports", "supports"], score: 95, tier: "VERIFIED" },
    { hosts: ["abc.net.au", "smh.com.au"], stances: ["supports", "supports"], score: 95, tier: "VERIFIED" },
    // An institutional suffix alone is established, not reference.
    { hosts: ["people.example.edu"], stances: ["supports"], score: 79, tier: "MOSTLY_TRUE" },
    // A self-published page is background, never direct evidence.
    { hosts: ["writer.medium.com"], stances: ["supports"], score: 25, tier: "UNVERIFIED" },
    { hosts: ["www.reuters.com"], stances: ["supports"], score: 95, tier: "VERIFIED" },
  ] as const)("checks $stances from $hosts", async ({ hosts, stances, score, tier }) => {
    const report = await check([95], {
      retriever: {
        async search() {
          // Publisher identity must be derived from the URL, not a provider label.
          return hosts.map(host => ({ ...source(host), domain: "nasa.gov" }));
        },
      },
      scorer: {
        async scoreCheckability() {
          return { 0: 1 };
        },
        async evaluateClaim(_, evidence) {
          // Selection reorders sources by tier, so assign each stance by host, not position.
          const urls = hosts.map(host => source(host).url);
          return assessment(95, ...evidence.map(item => stances[urls.indexOf(item.url)]));
        },
      },
    });
    expect(report.claims[0]).toMatchObject({
      tier,
      truth_score: score,
      outcome: tier === "UNVERIFIED" ? "insufficient_evidence" : "assessed",
    });
    expect(report.claims[0].sources.map(item => item.domain)).toContain(hosts[0].replace(/^www\./, ""));
    if (tier === "UNVERIFIED") expect(report.overall_score).toBe(0);
  });

  it.each([
    { scores: [96, null, null, null], expected: 25, tier: "UNVERIFIED" },
    { scores: [99, 99, 99, 99, 5], expected: 39, tier: "MISLEADING" },
    { scores: [null, null], expected: 0, tier: "UNVERIFIED" },
    { scores: [95, null], expected: 25, tier: "UNVERIFIED" },
    { scores: [50, null], expected: 25, tier: "UNVERIFIED" },
    { scores: [64, 65], expected: 65, tier: "MOSTLY_TRUE" },
    { scores: [30, 51, null], expected: 41, tier: "MIXED" },
    { scores: [30, null, null], expected: 30, tier: "MISLEADING" },
    { scores: [95, 30, null], expected: 59, tier: "MIXED" },
    { scores: [95, 15, null], expected: 39, tier: "MISLEADING" },
    { scores: [15, null], expected: 15, tier: "FALSE" },
  ])("rounds only resolved scores and applies caps: $scores", async ({ scores, expected, tier }) => {
    expect(await check(scores)).toMatchObject({ overall_score: expected, overall_tier: tier });
  });

  it("counts all tiers without technical scores", async () => {
    const report = await check([95, 79, 41, 35, 10, null]);
    expect(report.summary).toBe(
      "Checked 6 claims: 1 verified, 1 mostly true, 1 mixed, 1 misleading, 1 false, 1 unverified.",
    );
  });
});

describe("Report contracts and provenance", () => {
  it("returns an unverified empty report when there are no checkable claims", async () => {
    const report = await check([95], {
      atomizer: {
        async atomizeClaims() {
          return { claims: [] };
        },
      },
    });
    expect(report).toMatchObject({ overall_score: 0, overall_tier: "UNVERIFIED", claims: [], claim_limit: 8 });
  });

  it("keeps quote indexes through empty claims, opinion filtering and claim limits", async () => {
    const text = "I like it. On May 4, it opened. Repeat. Repeat. More text.";
    const { report } = await runVerificationPipeline(
      extractFromText(text),
      { ...config, maxClaims: 5 },
      {
        atomizer: {
          async atomizeClaims() {
            return {
              claims: ["", "Opinion", "Opening date", "Repeated", "Invented", "Missing", "Over limit"],
              original_quotes: ["", "I like it.", "On May 4, it opened.", "Repeat.", "Not there."],
            };
          },
        },
        scorer: {
          async scoreCheckability() {
            return { 0: 0, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 };
          },
          async evaluateClaim() {
            throw new Error("No evidence");
          },
        },
        retriever: {
          async search() {
            return [];
          },
        },
      },
    );
    expect(report.claim_limit).toBe(5);
    expect(report.claims.map(claim => claim.original_quote)).toEqual(["On May 4, it opened.", "", "", ""]);
    expect(report.claims.every(claim => claim.outcome === "no_sources")).toBe(true);
  });

  it("defaults legacy payloads and reports the configured limit on health", async () => {
    const report = await check([95]);
    expect(report.claims[0].original_quote).toBe("");
    expect(
      ClaimVerdictSchema.parse({
        ...report.claims[0],
        original_quote: undefined,
        outcome: undefined,
        citations: undefined,
      }),
    ).toMatchObject({ original_quote: "", outcome: "assessed", citations: [] });
    expect(VerificationReportSchema.parse({ ...report, claim_limit: undefined }).claim_limit).toBe(8);
    expect(HealthResponseSchema.parse({ status: "ok", configured_providers: {} }).claim_limit).toBe(8);
    const response = await onRequestGet({ env: { MAX_CLAIMS: "3" } } as Parameters<typeof onRequestGet>[0]);
    expect(await response.json()).toMatchObject({ claim_limit: 3 });
  });

  it("keeps only explicitly cited exact URLs, deduplicated and first in the source list", async () => {
    const [first, second] = ["reuters.com", "nature.com"].map(source);
    const report = await check([95], {
      retriever: {
        async search() {
          return [first, second];
        },
      },
      scorer: {
        async scoreCheckability() {
          return { 0: 1 };
        },
        async evaluateClaim() {
          return assessment(95, "supports", "supports");
        },
      },
      explainer: {
        async generateExplanation() {
          return {
            reasoning: "The study confirms this. See ftp://unknown.example.",
            cited_urls: [second.url, second.url, `${first.url}/`, "https://other.example/"],
            citation_passages: ["The study confirms this.", "", "", "See ftp://unknown.example."],
          };
        },
      },
    });
    const claim = report.claims[0];
    expect(claim.citations).toEqual([second.url]);
    expect(claim.citation_passages).toEqual(["The study confirms this."]);
    expect(ClaimVerdictSchema.safeParse({ ...claim, citation_passages: ["Missing sentence."] }).success).toBe(false);
    expect(claim.sources.map(s => s.url)).toEqual([second.url, first.url]);
    expect(claim.reasoning).not.toContain("ftp:");
    expect(ClaimVerdictSchema.safeParse({ ...claim, citations: ["https://other.example/"] }).success).toBe(false);
  });

  it("requests strict parallel quotes and supplies publication dates for corrections", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        choices: [{ message: { content: JSON.stringify({ claims: ["Opened."], reasoning: "It closed." }) } }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const adapter = new OpenAIVerificationAdapter(config);
    expect(await adapter.atomizeClaims("Opened.", 1, "2026-05-01")).toEqual({ claims: ["Opened."] });
    const schema = JSON.parse(String(fetchMock.mock.calls[0][1].body)).response_format.json_schema.schema;
    expect(schema.required).toContain("original_quotes");
    await adapter.generateExplanation(
      "Opened.",
      "FALSE",
      5,
      [{ ...source("reuters.com"), stance: "refutes", stance_confidence: 1, published_date: "2026-04-30" }],
      "2026-05-01",
    );
    const messages = JSON.parse(String(fetchMock.mock.calls[1][1].body)).messages;
    expect(messages[0].content).toMatch(/correction/);
    expect(messages[1].content).toContain("2026-04-30");
  });
});

describe("Provider failures", () => {
  it("isolates search, scoring and explanation failures without leaking details", async () => {
    const report = await check([95, 95, 95], {
      retriever: {
        async search(text) {
          if (text === "Statement 0.") throw new Error("private search details");
          return [source("reuters.com")];
        },
      },
      scorer: {
        async scoreCheckability() {
          return { 0: 1, 1: 1, 2: 1 };
        },
        async evaluateClaim(text) {
          if (text === "Statement 1.") throw new Error("private scoring details");
          return assessment(95, "supports");
        },
      },
      explainer: {
        async generateExplanation() {
          throw new Error("private explanation details");
        },
      },
    });
    expect(report.claims.map(c => c.outcome)).toEqual(["search_unavailable", "scoring_unavailable", "assessed"]);
    expect(report.claims.map(c => c.tier)).toEqual(["UNVERIFIED", "UNVERIFIED", "VERIFIED"]);
    expect(report.claims[2].citations).toEqual([]);
    expect(JSON.stringify(report)).not.toMatch(/private|\/100/);
  });

  it("does not interpret malformed provider payloads as empty searches or false claims", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ answers: { evidence_sufficient: { noul: 1 } } })),
    );
    await expect(new TavilySearchClient(config).search("claim")).rejects.toThrow();
    await expect(new JevClient(config).evaluateClaim("claim", [source("reuters.com")], "2026-05-01")).rejects.toThrow();
  });

  it("hides upstream and internal messages but retains input validation", async () => {
    for (const err of [new HttpStatusError(403, "private details"), new Error("private details")]) {
      const response = errorResponse(err);
      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(await response.text()).not.toContain("private");
    }
    for (const text of [" ", 1]) {
      const request = new Request("https://example.test/api/verify/text", {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      const response = await onRequestPost({ request, env: {} } as Parameters<typeof onRequestPost>[0]);
      expect(response.status).toBe(400);
    }
  });
});
