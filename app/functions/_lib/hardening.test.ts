import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequestGet } from "../api/health";
import { resolveConfig } from "./config";
import { BLOCKED_DOMAINS, hasCorroboration, isBlockedDomain, PREFERRED_DOMAINS, sourceTier } from "./domainPolicy";
import { extractFromText } from "./ingestion";
import { JevClient } from "./jevClient";
import { OpenAIVerificationAdapter } from "./openaiAdapter";
import type { RankedEvidence, SearchTopic } from "./ports";
import { buildJevSufficiencyInstruction, PROMPT_VERSION } from "./prompts";
import { eventTiming } from "./retrieval";
import {
  type AtomizedClaimsOutput,
  type CitedSource,
  CitedSourceSchema,
  type EvidenceItem,
  EvidenceItemSchema,
  type GroundedExplanation,
  type JevClaimEvaluation,
  type SourceStance,
  type VerificationOptions,
} from "./schemas";
import { TavilySearchClient } from "./tavilyClient";
import { claimKind, contradictsTier } from "./verdicts";
import { runVerificationPipeline } from "./workflow";

const env = { OPENAI_API_KEY: "test", TAVILY_API_KEY: "test", TYPESAFE_API_KEY: "test" };
const settings = resolveConfig(env);
const asOfDate = "2026-12-20";
const claim = "The bridge opened in May.";
const stages = ["atomize_claims", "retrieve_evidence", "evaluate_claims", "synthesize_report"];
const twoPasses = [
  "atomize_claims",
  "retrieve_evidence",
  "evaluate_claims",
  "retrieve_evidence",
  "evaluate_claims",
  "synthesize_report",
];

// Distinct short snippets keep each page in its own estimated origin group.
function page(domain: string, score = 0.5): EvidenceItem {
  return EvidenceItemSchema.parse({ url: `https://${domain}/page`, domain, snippet: `Report ${domain}`, score });
}

function scored(truth: number, sufficiency: number, evidence: RankedEvidence[], stance: SourceStance = "supports") {
  return {
    evidence_sufficiency: sufficiency,
    raw_evidence_sufficiency: sufficiency,
    claim_truth: truth,
    raw_claim_truth: truth,
    source_stances: Object.fromEntries(
      evidence.map((_, i) => [i, { choice: stance, confidence: 1, probabilities: {} }]),
    ),
  } satisfies JevClaimEvaluation;
}

interface Script {
  claims?: string[];
  atomized?: Partial<AtomizedClaimsOutput>;
  search: (query: string, topic: SearchTopic, referenceDate: string | null) => EvidenceItem[];
  score: (evidence: RankedEvidence[], call: number, text: string) => JevClaimEvaluation;
  explanation?: GroundedExplanation;
}

async function check(script: Script, options: VerificationOptions = {}) {
  const claims = script.claims ?? [claim];
  const queries: { query: string; topic: SearchTopic }[] = [];
  const scorings: RankedEvidence[][] = [];
  const result = await runVerificationPipeline(
    extractFromText(claims.join(" ")),
    settings,
    {
      atomizer: {
        async atomizeClaims() {
          return { claims, ...script.atomized };
        },
      },
      retriever: {
        async search(query, referenceDate, _signal, topic = "general") {
          queries.push({ query, topic });
          return script.search(query, topic, referenceDate ?? null);
        },
      },
      scorer: {
        async scoreCheckability() {
          return Object.fromEntries(claims.map((_, i) => [i, 1]));
        },
        async evaluateClaim(text, evidence) {
          scorings.push(evidence);
          return script.score(evidence, scorings.length, text);
        },
      },
      explainer: {
        async generateExplanation() {
          return script.explanation ?? { reasoning: "The records agree.", cited_urls: [] };
        },
      },
      asOfDate,
    },
    options,
  );
  return { ...result, queries, scorings };
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected fetch"))));
afterEach(() => vi.unstubAllGlobals());

describe("Source policy", () => {
  it("assigns publisher tiers from the domain and its parents", () => {
    expect(sourceTier("www.reuters.com")).toBe("reference");
    expect(sourceTier("science.nasa.gov")).toBe("reference");
    expect(sourceTier("en.wikipedia.org")).toBe("established");
    expect(sourceTier("nytimes.com")).toBe("established");
    // Institutional suffixes, including country forms, are established and never reference.
    for (const host of ["irs.example.gov", "gov.uk", "ox.ac.uk", "sydney.edu.au", "sante.gouv.fr"]) {
      expect(sourceTier(host)).toBe("established");
    }
    expect(sourceTier("writer.medium.com")).toBe("low");
    expect(sourceTier("somebody.substack.com")).toBe("low");
    // A lookalike name is not the publisher.
    for (const host of ["notreuters.com", "reuters.com.example", "government.example", ""]) {
      expect(sourceTier(host)).toBe("unknown");
    }
  });

  it("blocks question-and-answer, social and AI answer sites, within Tavily's limits", () => {
    for (const host of ["brainly.com", "www.instagram.com", "answers.com", "cliffsnotes.com", "perplexity.ai"]) {
      expect(isBlockedDomain(host)).toBe(true);
    }
    expect(isBlockedDomain("britannica.com")).toBe(false);
    expect(BLOCKED_DOMAINS.length).toBeLessThanOrEqual(150);
    expect(PREFERRED_DOMAINS.length).toBeLessThanOrEqual(300);
    expect(new Set(BLOCKED_DOMAINS).size).toBe(BLOCKED_DOMAINS.length);
    expect(PREFERRED_DOMAINS.some(isBlockedDomain)).toBe(false);
  });

  it("corroborates each direction separately and never from unknown or self-published pages", () => {
    const cited = (domain: string, stance: SourceStance, origin_group: string): CitedSource =>
      CitedSourceSchema.parse({ ...page(domain), stance, stance_confidence: 1, origin_group });
    const snopes = cited("snopes.com", "refutes", "a");
    expect(hasCorroboration([snopes], "refutes")).toBe(true);
    expect(hasCorroboration([snopes], "supports")).toBe(false);
    expect(
      hasCorroboration([cited("one.example", "refutes", "a"), cited("two.example", "refutes", "b")], "refutes"),
    ).toBe(false);
    expect(
      hasCorroboration([cited("a.medium.com", "supports", "a"), cited("npr.org", "supports", "b")], "supports"),
    ).toBe(false);
    const outlets = [cited("npr.org", "supports", "a"), cited("cnn.com", "supports", "b")];
    expect(hasCorroboration(outlets, "supports")).toBe(true);
    // Two established outlets repeating one origin are one voice.
    expect(hasCorroboration([outlets[0], { ...outlets[1], origin_group: "a" }], "supports")).toBe(false);
  });
});

describe("Evidence selection", () => {
  it("puts strong publishers ahead of better-ranked unknown pages and drops blocked ones", async () => {
    const blogs = [1, 2, 3, 4, 5].map(n => page(`blog${n}.example`, 0.9));
    const { report } = await check({
      search: () => [
        ...blogs,
        page("brainly.com", 0.99),
        page("writer.medium.com", 0.95),
        page("nytimes.com", 0.4),
        page("reuters.com", 0.3),
      ],
      score: evidence => scored(0.95, 0.9, evidence),
    });
    const [verdict] = report.claims;
    expect(verdict.sources.map(item => item.domain)).toEqual([
      "reuters.com",
      "nytimes.com",
      "blog1.example",
      "blog2.example",
      "blog3.example",
    ]);
    expect(verdict.sources.map(item => item.tier)).toEqual([
      "reference",
      "established",
      "unknown",
      "unknown",
      "unknown",
    ]);
    expect(verdict.tier).toBe("VERIFIED");
  });

  it("selects a self-published page only when nothing else is left", async () => {
    const { scorings } = await check({
      search: () => [
        page("writer.medium.com", 0.99),
        ...["a", "b", "c", "d", "e"].map(n => page(`${n}.blog.example`, 0.1)),
      ],
      score: evidence => scored(0.7, 0.9, evidence),
    });
    expect(scorings[0]).toHaveLength(5);
    expect(scorings[0].every(item => item.tier === "unknown")).toBe(true);
  });

  it("considers the strongest candidates of a large pool, wherever the provider ranked them", async () => {
    let call = 0;
    const { report, scorings } = await check(
      {
        search: () => {
          const batch = Array.from({ length: 20 }, (_, n) => page(`pool${call}x${n}.example`, 0.9 - n / 100));
          call += 1;
          return call === 3 ? [...batch.slice(0, 19), page("apnews.com", 0.01)] : batch;
        },
        score: evidence => scored(0.95, 0.9, evidence),
      },
      { mode: "deep" },
    );
    expect(scorings[0]).toHaveLength(8);
    expect(scorings[0][0]).toMatchObject({ domain: "apnews.com", tier: "reference" });
    // The rest are the best-scored pages, not the first ones returned.
    expect(scorings[0].slice(1).every(item => item.score >= 0.88)).toBe(true);
    expect(report.claims[0].tier).toBe("VERIFIED");
  });

  it("lets deeper modes keep up to eight sources", async () => {
    const pages = Array.from({ length: 12 }, (_, n) => page(`site${n}.example`));
    const { report } = await check(
      { search: () => pages, score: evidence => scored(0.7, 0.9, evidence) },
      { mode: "deep" },
    );
    expect(report.claims[0].sources).toHaveLength(8);
  });
});

describe("Bounded second pass", () => {
  it("runs once for a claim the gates could not settle and rescores the merged evidence", async () => {
    const { report, executedNodes, queries, scorings } = await check({
      search: query =>
        query === claim ? [page("blog.example")] : query.includes("counterevidence") ? [page("britannica.com")] : [],
      score: evidence =>
        evidence.some(item => item.tier === "reference") ? scored(0.96, 0.9, evidence) : scored(0.9, 0.4, evidence),
    });
    expect(executedNodes).toEqual(twoPasses);
    expect(queries.map(item => item.query)).toEqual([
      claim,
      expect.stringContaining("counterevidence"),
      expect.stringContaining("primary records"),
    ]);
    expect(scorings).toHaveLength(2);
    expect(report.claims[0]).toMatchObject({
      tier: "VERIFIED",
      outcome: "assessed",
      investigation: { second_pass: true, searches_attempted: 3, searches_failed: 0 },
    });
    expect(report.claims[0].sources.map(item => item.domain)).toEqual(["britannica.com", "blog.example"]);
  });

  it("does not run when the first pass settles the claim", async () => {
    const { report, executedNodes, queries } = await check({
      search: () => [page("reuters.com")],
      score: evidence => scored(0.05, 0.9, evidence, "refutes"),
    });
    expect(executedNodes).toEqual(stages);
    expect(queries).toHaveLength(1);
    expect(report.claims[0]).toMatchObject({ tier: "FALSE", investigation: { second_pass: false } });
    expect(report.claims[0].investigation?.signals.join(" ")).not.toContain("Sourcing:");
  });

  it("looks again for a thinly sourced FALSE, and keeps the label with a note if nothing more is found", async () => {
    const { report, executedNodes, scorings } = await check({
      search: () => [page("myths.example")],
      score: evidence => scored(0.05, 0.9, evidence, "refutes"),
    });
    expect(executedNodes).toEqual(twoPasses);
    // The same evidence is not scored twice.
    expect(scorings).toHaveLength(1);
    expect(report.claims[0]).toMatchObject({
      tier: "FALSE",
      truth_score: 5,
      outcome: "assessed",
      investigation: { second_pass: true, searches_attempted: 3 },
    });
    expect(report.claims[0].investigation?.signals.filter(text => text.startsWith("Sourcing:"))).toHaveLength(1);
    expect(report.overall_tier).toBe("FALSE");
  });

  it("looks again when the first result is mixed, and keeps it if nothing more is found", async () => {
    const settled = await check({
      search: query => [page(query === claim ? "reuters.com" : "apnews.com")],
      score: evidence => scored(evidence.length > 1 ? 0.95 : 0.5, 0.9, evidence),
    });
    expect(settled.executedNodes).toEqual(twoPasses);
    expect(settled.scorings).toHaveLength(2);
    expect(settled.report.claims[0]).toMatchObject({
      tier: "VERIFIED",
      outcome: "assessed",
      investigation: { second_pass: true, searches_attempted: 3 },
    });

    const unchanged = await check({
      search: () => [page("reuters.com")],
      score: evidence => scored(0.5, 0.9, evidence),
    });
    expect(unchanged.executedNodes).toEqual(twoPasses);
    expect(unchanged.scorings).toHaveLength(1);
    expect(unchanged.report.claims[0]).toMatchObject({
      tier: "MIXED",
      truth_score: 50,
      outcome: "assessed",
      investigation: { second_pass: true, searches_attempted: 3 },
    });
  });

  it("keeps the first assessment when the second pass cannot be scored or searched", async () => {
    const outage = await check({
      search: query => [page(query === claim ? "blog.example" : "other.example")],
      score: (evidence, call) => {
        if (call > 1) throw new Error("scoring outage");
        return scored(0.9, 0.4, evidence);
      },
    });
    expect(outage.report.claims[0]).toMatchObject({
      outcome: "insufficient_evidence",
      investigation: { second_pass: true, searches_attempted: 3 },
    });
    expect(outage.report.claims[0].sources.map(item => item.domain)).toEqual(["blog.example"]);

    const offline = await check({
      search: query => {
        if (query !== claim) throw new Error("search outage");
        return [page("blog.example")];
      },
      score: evidence => scored(0.9, 0.4, evidence),
    });
    expect(offline.scorings).toHaveLength(1);
    expect(offline.report.claims[0]).toMatchObject({
      outcome: "insufficient_evidence",
      investigation: { second_pass: true, searches_attempted: 3, searches_failed: 2 },
    });
  });

  it("has nothing left to search after an Investigative check", async () => {
    const { executedNodes, queries } = await check(
      { search: () => [page("blog.example")], score: evidence => scored(0.9, 0.4, evidence) },
      { mode: "investigative" },
    );
    expect(executedNodes).toEqual(stages);
    expect(queries).toHaveLength(5);
  });

  it("does not retry a cutoff check that found nothing dated in time", async () => {
    const { report, executedNodes } = await check(
      { search: () => [], score: evidence => scored(0.9, 0.9, evidence) },
      { reference_date: "2026-06-01" },
    );
    expect(executedNodes).toEqual(stages);
    expect(report.claims[0].outcome).toBe("historical_gap");
  });

  it("stays inside the 50-subrequest budget on a full post", async () => {
    const claims = Array.from({ length: 8 }, (_, n) => `Statement number ${n} happened.`);
    const { report, queries, scorings } = await check({
      claims,
      search: query => [page(claims.includes(query) ? `first${claims.indexOf(query)}.example` : "second.example")],
      score: evidence => scored(0.9, 0.4, evidence),
    });
    const again = report.claims.filter(item => item.investigation?.second_pass);
    // Eight claims leave room for one second pass, taken in claim order.
    expect(again.map(item => item.claim_id)).toEqual(["claim_1"]);
    expect(queries).toHaveLength(8 + 2);
    expect(scorings).toHaveLength(8 + 1);
    // Worst case with retries: atomize and checkability, then scoring and explanation, plus searches.
    const attempts = 2;
    expect(attempts * (2 + scorings.length + claims.length) + queries.length).toBeLessThanOrEqual(50);
  });

  it("gives a scarce second pass to a withheld claim before a mixed one", async () => {
    const claims = Array.from({ length: 8 }, (_, n) => `Statement number ${n} happened.`);
    const { report, queries } = await check({
      claims,
      search: query => [page(claims.includes(query) ? `first${claims.indexOf(query)}.example` : "second.example")],
      // The first claim is mixed, the second is withheld and the rest are settled.
      score: (evidence, _call, text) => {
        if (text === claims[0]) return scored(0.5, 0.9, evidence);
        return text === claims[1] ? scored(0.9, 0.4, evidence) : scored(0.7, 0.9, evidence);
      },
    });
    expect(report.claims.map(item => item.tier).slice(0, 3)).toEqual(["MIXED", "UNVERIFIED", "MOSTLY_TRUE"]);
    expect(report.claims.filter(item => item.investigation?.second_pass).map(item => item.claim_id)).toEqual([
      "claim_2",
    ]);
    expect(queries).toHaveLength(8 + 2);
  });
});

describe("Time scope", () => {
  it("reads the atomizer's event date against the check date", () => {
    expect(eventTiming("2026-07-19", asOfDate)).toEqual({ dated: true, recent: true, future: false });
    expect(eventTiming("2026-12-21", asOfDate)).toEqual({ dated: true, recent: true, future: true });
    expect(eventTiming("2030", asOfDate)).toEqual({ dated: true, recent: false, future: true });
    expect(eventTiming("2025", asOfDate).recent).toBe(true);
    expect(eventTiming("2025-11", asOfDate).recent).toBe(false);
    expect(eventTiming("1937-05-27", asOfDate)).toEqual({ dated: true, recent: false, future: false });
    for (const value of ["", "July 2026", "2026-13", "0000", undefined]) {
      expect(eventTiming(value, asOfDate)).toEqual({ dated: false, recent: false, future: false });
    }
  });

  it("leads with a news search for a claim about the past year", async () => {
    const recent = { event_dates: ["2026-07-19"], kinds: ["factual"] };
    const search = () => [page("reuters.com")];
    const score = (evidence: RankedEvidence[]) => scored(0.95, 0.9, evidence);

    const standard = await check({ atomized: recent, search, score });
    expect(standard.queries).toEqual([{ query: claim, topic: "news" }]);

    const deep = await check({ atomized: recent, search, score }, { mode: "deep" });
    expect(deep.queries.map(item => item.topic)).toEqual(["news", "general", "general"]);
    expect(deep.queries[1].query).toBe(claim);
    expect(deep.queries[2].query).toContain("counterevidence");

    // A cutoff asks what was known then, so the recent-news index does not apply.
    const cutoff = await check({ atomized: recent, search, score }, { reference_date: "2026-08-01" });
    expect(cutoff.queries).toEqual([{ query: `${claim} as of 2026-08-01`, topic: "general" }]);

    for (const atomized of [{ event_dates: ["1937-05-27"] }, { event_dates: [""] }, {}]) {
      expect((await check({ atomized, search, score })).queries).toEqual([{ query: claim, topic: "general" }]);
    }
  });

  it("follows a thin news search with the general index on the second pass", async () => {
    const { queries, report } = await check({
      atomized: { event_dates: ["2026-11"] },
      search: (_, topic) => (topic === "news" ? [] : [page("apnews.com")]),
      score: evidence => scored(0.95, 0.9, evidence),
    });
    expect(queries.map(item => item.topic)).toEqual(["news", "general", "general"]);
    expect(queries[1].query).toBe(claim);
    expect(report.claims[0]).toMatchObject({ tier: "VERIFIED", investigation: { second_pass: true } });
  });

  it("labels predictions and untestable claims without changing how they are scored", async () => {
    expect(claimKind("untestable", { dated: true, future: true })).toBe("untestable");
    expect(claimKind("factual", { dated: true, future: true })).toBe("prediction");
    expect(claimKind("prediction", { dated: false, future: false })).toBe("prediction");
    // "Will" about a date that has passed can be checked.
    expect(claimKind("prediction", { dated: true, future: false })).toBe("factual");
    expect(claimKind(undefined, { dated: false, future: false })).toBe("factual");
    expect(claimKind("anything else", { dated: false, future: false })).toBe("factual");

    const withheld = await check({
      atomized: { event_dates: ["2030"], kinds: ["factual"] },
      search: () => [],
      score: evidence => scored(0.5, 0.5, evidence),
    });
    expect(withheld.report.claims[0]).toMatchObject({ kind: "prediction", outcome: "no_sources", tier: "UNVERIFIED" });

    // The label is copy only: a claim tagged untestable with strong evidence is still assessed.
    const assessed = await check({
      atomized: { kinds: ["untestable"] },
      search: () => [page("reuters.com")],
      score: evidence => scored(0.95, 0.9, evidence),
    });
    expect(assessed.report.claims[0]).toMatchObject({ kind: "untestable", outcome: "assessed", tier: "VERIFIED" });
  });
});

describe("Explanations", () => {
  it.each([
    ["FALSE. The bridge never opened.", "VERIFIED", true],
    ["False.", "MOSTLY_TRUE", true],
    ["The claim is not true.", "VERIFIED", true],
    ["This claim is mostly false because the dates differ.", "MOSTLY_TRUE", true],
    ["A myth: the records show otherwise.", "VERIFIED", true],
    ["The claim is TRUE.", "FALSE", true],
    ["Correct: the bridge opened then.", "FALSE", true],
    ["The statement is accurate.", "FALSE", true],
    ["False claims about the bridge circulated, but the opening is documented.", "VERIFIED", false],
    ["True figures, wrong conclusion.", "FALSE", false],
    ["The claim is not true.", "FALSE", false],
    ["The claim is TRUE.", "VERIFIED", false],
    ["Records show the bridge opened in May.", "VERIFIED", false],
    // Middle tiers can open either way.
    ["True, but it leaves out the delay.", "MISLEADING", false],
    ["False.", "MIXED", false],
  ] as const)("checks whether %j contradicts %s", (text, tier, expected) => {
    expect(contradictsTier(text, tier)).toBe(expected);
  });

  it("replaces an explanation that announces the opposite verdict, with its citations", async () => {
    const source = page("reuters.com");
    const { report } = await check({
      search: () => [source],
      score: evidence => scored(0.95, 0.9, evidence),
      explanation: { reasoning: "FALSE. The bridge never opened.", cited_urls: [source.url] },
    });
    expect(report.claims[0]).toMatchObject({
      tier: "VERIFIED",
      reasoning: "An explanation is unavailable. You can review the sources below.",
      citations: [],
      citation_passages: [],
    });
    expect(report.claims[0].sources).toHaveLength(1);
  });

  it("tells the explainer what the verdict means instead of asking it to restate the label", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        choices: [{ message: { content: JSON.stringify({ reasoning: "It opened.", cited_urls: [] }) } }],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const cited = CitedSourceSchema.parse({ ...page("reuters.com"), stance: "supports", stance_confidence: 1 });
    await new OpenAIVerificationAdapter(settings).generateExplanation(claim, "MOSTLY_TRUE", 70, [cited], asOfDate);
    const { messages } = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(messages[0].content).toMatch(/do not open with or state a verdict word/);
    expect(messages[1].content).toContain("MOSTLY_TRUE (the evidence supports the claim, with caveats");
  });
});

describe("Provider requests", () => {
  function tavily() {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        results: [
          { url: "https://brainly.com/question/1", title: "Answer", content: "Yes", score: 0.99 },
          { url: "https://www.reuters.com/world/a", title: "Report", content: "It opened.", score: 0.5 },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const sent = () => {
      const init = fetchMock.mock.calls.at(-1)![1];
      return { headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
    };
    return { sent };
  }

  it("asks Tavily for dated results from preferred publishers and never sends the key in the body", async () => {
    const { sent } = tavily();
    const items = await new TavilySearchClient(settings).search(claim, null, undefined, "news");
    expect(items.map(item => item.domain)).toEqual(["reuters.com"]);
    const { headers, body } = sent();
    expect(headers.Authorization).toBe("Bearer test");
    expect(JSON.stringify(body)).not.toContain("api_key");
    expect(body).toMatchObject({
      query: claim,
      topic: "news",
      max_results: 15,
      include_published_date: true,
      include_domains_mode: "prefer",
    });
    expect(body.exclude_domains).toEqual(expect.arrayContaining(["brainly.com", "instagram.com", "answers.com"]));
    expect(body.include_domains).toEqual(expect.arrayContaining(["reuters.com", "britannica.com"]));
    expect(body.end_date).toBeUndefined();
  });

  it("keeps an operator allowlist strict and lets the preference be switched off", async () => {
    const { sent } = tavily();
    await new TavilySearchClient(resolveConfig({ ...env, TRUSTED_DOMAINS: "nasa.gov" })).search(claim, "2026-06-01");
    expect(sent().body).toMatchObject({ topic: "general", include_domains: ["nasa.gov"], end_date: "2026-06-01" });
    expect(sent().body.include_domains_mode).toBeUndefined();

    await new TavilySearchClient(resolveConfig({ ...env, TAVILY_PREFER_DOMAINS: "off" })).search(claim);
    expect(sent().body.include_domains).toBeUndefined();
    expect(sent().body.include_domains_mode).toBeUndefined();
    expect(sent().body.exclude_domains).toContain("brainly.com");
  });

  it("does not vouch for a search provider's publication date under a cutoff", async () => {
    // A page first published in 2024 that now describes a July 2026 event.
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        results: [
          {
            url: "https://www.britannica.com/event/final",
            title: "Final",
            content: "Spain won the final in July 2026.",
            score: 0.9,
            published_date: "2024-12-04",
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const retriever = new TavilySearchClient(settings);
    expect((await retriever.search(claim))[0].published_date).toBe("2024-12-04");
    expect((await retriever.search(claim, "2026-06-01"))[0].published_date).toBeNull();

    const evaluateClaim = vi.fn();
    const { report } = await runVerificationPipeline(
      extractFromText(claim),
      settings,
      {
        atomizer: { atomizeClaims: async () => ({ claims: [claim] }) },
        scorer: { scoreCheckability: async () => ({ 0: 1 }), evaluateClaim },
        explainer: { generateExplanation: async () => ({ reasoning: "Spain won.", cited_urls: [] }) },
        retriever,
        asOfDate,
      },
      { reference_date: "2026-06-01" },
    );
    expect(evaluateClaim).not.toHaveBeenCalled();
    expect(report.overall_tier).toBe("UNVERIFIED");
    expect(report.claims[0]).toMatchObject({
      tier: "UNVERIFIED",
      outcome: "historical_gap",
      sources: [],
      investigation: { historical_excluded: 1 },
    });
  });

  it("gives the scorer the policy tier and asks it about the text, not the publisher", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({
        answers: {
          evidence_sufficient: { noul: 0.9 },
          claim_truth: { noul: 0.9 },
          source_0_stance: { choice: "supports", confidence: 1 },
          source_1_stance: { choice: "supports", confidence: 1 },
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const evidence: RankedEvidence[] = [{ ...page("reuters.com"), tier: "reference" }, page("blog.example")];
    await new JevClient(settings).evaluateClaim(claim, evidence, asOfDate);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.state.sources.map((item: { tier: string }) => item.tier)).toEqual(["reference", "unknown"]);

    const instruction = buildJevSufficiencyInstruction(asOfDate);
    expect(instruction).toMatch(/publisher tier assigned by policy/);
    expect(instruction).not.toMatch(/authoritative reporting|primary records sufficient/);
    expect(PROMPT_VERSION).toBe("v1.5.0");
  });

  it("reports on health whether the Investigative reviewer is configured", async () => {
    const providers = async (vars: Record<string, string>) => {
      const response = await onRequestGet({ env: vars } as Parameters<typeof onRequestGet>[0]);
      return ((await response.json()) as { configured_providers: Record<string, boolean> }).configured_providers;
    };
    expect((await providers({})).reviewer).toBe(false);
    expect((await providers({ REVIEW_MODEL: "model" })).reviewer).toBe(false);
    expect((await providers({ REVIEW_MODEL: "model", REVIEW_API_KEY: "key" })).reviewer).toBe(true);
  });
});
