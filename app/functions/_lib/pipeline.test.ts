import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { resolveConfig } from "./config";
import { hasVerifiedCorroboration, isBlockedDomain, sourceTier } from "./domainPolicy";
import { extractFromImage, extractFromText } from "./ingestion";
import { applyTemperatureScaling, JevClient } from "./jevClient";
import { PROMPT_VERSION } from "./prompts";
import { CitedSourceSchema, type EvidenceItem, EvidenceItemSchema, type JevClaimEvaluation } from "./schemas";
import { sanitizeInlineUrls } from "./verdicts";
import { runVerificationPipeline } from "./workflow";

const baseConfig = resolveConfig({
  OPENAI_API_KEY: "test",
  TAVILY_API_KEY: "test",
  TYPESAFE_API_KEY: "test",
  UNVERIFIED_MAX_SCORE: "25",
  EVIDENCE_SUFFICIENCY_THRESHOLD: "0.5",
});

describe("Architecture & security invariants", () => {
  it("keeps ingestion decoupled from workflow, Jev, and Tavily (ADR-001)", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(dir, "ingestion.ts"), "utf-8");
    expect(src).not.toMatch(/from\s+["']\.\/workflow["']/);
    expect(src).not.toMatch(/from\s+["']\.\/jevClient["']/);
    expect(src).not.toMatch(/from\s+["']\.\/tavilyClient["']/);
  });

  it("lets the UI import only types from the Pages contract, never server code", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
    const files = fs.readdirSync(root, { recursive: true, encoding: "utf-8" }).filter(file => /\.tsx?$/.test(file));
    const statement = /\b(import|export)(\s+type)?\b[^;]*?from\s+["']((?:\.\.\/)+functions\/[^"']+)["']/g;
    const imports = files.flatMap(file =>
      [...fs.readFileSync(path.join(root, file), "utf-8").matchAll(statement)].map(([, , typeOnly, target]) => ({
        file,
        typeOnly: !!typeOnly,
        target,
      })),
    );
    expect(imports.some(item => item.file === "types.ts")).toBe(true);
    expect(imports.filter(item => !item.typeOnly)).toEqual([]);
  });

  it("rejects unsafe URL schemes on EvidenceItem and CitedSource", () => {
    const unsafe = [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ftp://example.com/file",
      "not-a-url",
    ];
    for (const url of unsafe) {
      expect(() => EvidenceItemSchema.parse({ url })).toThrow();
      expect(() => CitedSourceSchema.parse({ url, stance: "context" })).toThrow();
    }
  });

  it("redacts unverified inline URLs while preserving retrieved URLs", () => {
    const allowed = new Set(["https://docs.python.org/3/faq/general.html"]);
    const prose = "See https://docs.python.org/3/faq/general.html. Also https://fake.example/made-up.";
    const cleaned = sanitizeInlineUrls(prose, allowed);
    expect(cleaned).toContain("https://docs.python.org/3/faq/general.html.");
    expect(cleaned).not.toContain("https://fake.example/made-up");
    expect(cleaned).toContain("[unverified-link-removed]");
  });

  it("blocks satire and social-echo domains and assigns publisher tiers", () => {
    expect(isBlockedDomain("theonion.com")).toBe(true);
    expect(isBlockedDomain("www.babylonbee.com")).toBe(true);
    expect(isBlockedDomain("old.reddit.com")).toBe(true);
    expect(isBlockedDomain("reuters.com")).toBe(false);

    expect(sourceTier("nasa.gov")).toBe("reference");
    expect(sourceTier("reuters.com")).toBe("reference");
    expect(sourceTier("mit.edu")).toBe("established");
    expect(sourceTier("random-blog.example")).toBe("unknown");
  });

  it("validates golden_cases.json v2 schema including symmetry pairs", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const evalsPath = path.resolve(dir, "..", "..", "..", "evals", "golden_cases.json");
    const dataset = JSON.parse(fs.readFileSync(evalsPath, "utf-8")) as {
      cases: Array<{ id: string; input: string; expected_overall_tier: string[] }>;
      symmetry_pairs: Array<{ id: string; kind: string; input_a: string; input_b: string }>;
    };
    expect(dataset.cases.length).toBeGreaterThanOrEqual(20);
    expect(dataset.symmetry_pairs.length).toBeGreaterThanOrEqual(3);
  });
});

describe("Decoupled ingestion", () => {
  it("normalizes raw text and transcribes screenshots via port", async () => {
    const textInput = extractFromText("  Water boils at 100C.\r\n\r\n\r\n  ");
    expect(textInput.input_type).toBe("text");
    expect(textInput.extracted_text).toBe("Water boils at 100C.");

    const imgInput = await extractFromImage(new Uint8Array([137, 80, 78, 71]), "image/png", baseConfig, {
      async transcribeImage(dataUri: string) {
        expect(dataUri.startsWith("data:image/png;base64,")).toBe(true);
        return "  NASA launched Artemis I in Nov 2022.  ";
      },
    });
    expect(imgInput.input_type).toBe("screenshot");
    expect(imgInput.extracted_text).toBe("NASA launched Artemis I in Nov 2022.");
  });
});

describe("Deterministic pipeline & anti-catastrophe guardrails", () => {
  it("runs all 4 stages in order, filters opinions, and grounds URLs", async () => {
    const validUrl = "https://docs.python.org/3/faq/general.html";
    const fakeUrl = "https://hallucinated.example/fake";
    const fact = "Python was first released in 1991.";
    const opinion = "Python is the most fun language.";

    const { report, executedNodes } = await runVerificationPipeline(extractFromText(`${fact} ${opinion}`), baseConfig, {
      atomizer: {
        async atomizeClaims() {
          return { claims: [fact, opinion] };
        },
      },
      scorer: {
        async scoreCheckability() {
          return { 0: 0.96, 1: 0.1 };
        },
        async evaluateClaim() {
          return {
            evidence_sufficiency: 0.94,
            claim_truth: 0.97,
            raw_evidence_sufficiency: 0.94,
            raw_claim_truth: 0.97,
            source_stances: {
              0: { choice: "supports", probabilities: { supports: 0.98 }, confidence: 0.98 },
            },
          };
        },
      },
      retriever: {
        async search() {
          return [
            {
              url: validUrl,
              title: "Python FAQ",
              domain: "docs.python.org",
              snippet: "Python was released in 1991.",
              score: 0.99,
            },
          ];
        },
      },
      explainer: {
        async generateExplanation() {
          return {
            reasoning: `Confirmed by ${validUrl}. Ignore ${fakeUrl}.`,
            cited_urls: [fakeUrl, validUrl],
          };
        },
      },
    });

    expect(executedNodes).toEqual(["atomize_claims", "retrieve_evidence", "evaluate_claims", "synthesize_report"]);
    expect(report.pipeline_metadata.prompt_version).toBe(PROMPT_VERSION);
    expect(report.claims).toHaveLength(1);
    expect(report.claims[0].tier).toBe("VERIFIED");
    expect(report.claims[0].truth_score).toBe(97);
    expect(report.claims[0].sources.map(s => s.url)).toEqual([validUrl]);
    expect(report.claims[0].reasoning).not.toContain(fakeUrl);
  });

  it("blocks truth-sandwich averaging from hiding a blatant FALSE claim", async () => {
    const claims = [
      "Paris is the capital of France.",
      "The Pacific is the largest ocean.",
      "Water freezes at 0C at standard pressure.",
      "Abraham Lincoln invented the iPhone in 1862.",
    ];
    const evals: Record<string, JevClaimEvaluation> = {
      [claims[0]]: {
        evidence_sufficiency: 0.95,
        claim_truth: 0.99,
        raw_evidence_sufficiency: 0.95,
        raw_claim_truth: 0.99,
        source_stances: { 0: { choice: "supports", probabilities: { supports: 0.99 }, confidence: 0.99 } },
      },
      [claims[1]]: {
        evidence_sufficiency: 0.95,
        claim_truth: 0.98,
        raw_evidence_sufficiency: 0.95,
        raw_claim_truth: 0.98,
        source_stances: { 0: { choice: "supports", probabilities: { supports: 0.98 }, confidence: 0.98 } },
      },
      [claims[2]]: {
        evidence_sufficiency: 0.95,
        claim_truth: 0.98,
        raw_evidence_sufficiency: 0.95,
        raw_claim_truth: 0.98,
        source_stances: { 0: { choice: "supports", probabilities: { supports: 0.98 }, confidence: 0.98 } },
      },
      [claims[3]]: {
        evidence_sufficiency: 0.95,
        claim_truth: 0.02,
        raw_evidence_sufficiency: 0.95,
        raw_claim_truth: 0.02,
        source_stances: { 0: { choice: "refutes", probabilities: { refutes: 0.99 }, confidence: 0.99 } },
      },
    };

    const { report } = await runVerificationPipeline(extractFromText(claims.join(" ")), baseConfig, {
      atomizer: {
        async atomizeClaims() {
          return { claims };
        },
      },
      scorer: {
        async scoreCheckability() {
          return { 0: 0.95, 1: 0.95, 2: 0.95, 3: 0.95 };
        },
        async evaluateClaim(text) {
          return evals[text];
        },
      },
      retriever: {
        async search() {
          return [
            {
              url: "https://www.britannica.com/ref",
              title: "Britannica",
              domain: "britannica.com",
              snippet: "Authoritative reference.",
              score: 0.95,
            },
          ];
        },
      },
      explainer: {
        async generateExplanation(_claim, tier) {
          return { reasoning: `Rated ${tier}.`, cited_urls: ["https://www.britannica.com/ref"] };
        },
      },
    });

    // Raw mean would be ~74 (MOSTLY_TRUE), but asymmetric guardrail caps it at <= 39 (MISLEADING).
    expect(report.overall_score).toBeLessThanOrEqual(39);
    expect(report.overall_tier).toBe("MISLEADING");
  });

  it("caps a single uncorroborated unknown source at 79 (MOSTLY_TRUE) and drops satire", async () => {
    const satireClaim = "NASA will turn off the Sun on Tuesday.";
    const blogClaim = "A niche town painted its water tower green.";

    const { report } = await runVerificationPipeline(extractFromText(`${satireClaim} ${blogClaim}`), baseConfig, {
      atomizer: {
        async atomizeClaims() {
          return { claims: [satireClaim, blogClaim] };
        },
      },
      scorer: {
        async scoreCheckability() {
          return { 0: 0.9, 1: 0.9 };
        },
        async evaluateClaim() {
          return {
            evidence_sufficiency: 0.9,
            claim_truth: 0.95,
            raw_evidence_sufficiency: 0.9,
            raw_claim_truth: 0.95,
            source_stances: {
              0: { choice: "supports", probabilities: { supports: 0.95 }, confidence: 0.95 },
            },
          };
        },
      },
      retriever: {
        async search(query): Promise<EvidenceItem[]> {
          // Every search for the satire claim, including second-pass angles, finds only satire.
          if (query.startsWith(satireClaim)) {
            return [
              {
                url: "https://www.theonion.com/nasa-sun-maintenance",
                title: "The Onion",
                domain: "theonion.com",
                snippet: "Satire article.",
                score: 0.9,
              },
            ];
          }
          return [
            {
              url: "https://random-personal-blog.example/green-tower",
              title: "Random Blog",
              domain: "random-personal-blog.example",
              snippet: "Local post.",
              score: 0.8,
            },
          ];
        },
      },
      explainer: {
        async generateExplanation() {
          return {
            reasoning: "Single local blog mentions the green water tower.",
            cited_urls: ["https://random-personal-blog.example/green-tower"],
          };
        },
      },
    });

    // Satire source stripped -> UNVERIFIED (0)
    expect(report.claims[0].tier).toBe("UNVERIFIED");
    expect(report.claims[0].truth_score).toBe(0);

    // A single unknown-tier blog is capped at 79 (MOSTLY_TRUE), not VERIFIED
    expect(hasVerifiedCorroboration(report.claims[1].sources)).toBe(false);
    expect(report.claims[1].truth_score).toBe(79);
    expect(report.claims[1].tier).toBe("MOSTLY_TRUE");
  });

  it("forces UNVERIFIED when evidence_sufficiency is below threshold and isolates per-claim errors", async () => {
    const lowSuff = "Secret lunar treaty signed in 1983.";
    const failingSearch = "Search throws network error.";
    const goodClaim = "Python was released in 1991.";

    const { report } = await runVerificationPipeline(
      extractFromText(`${lowSuff} ${failingSearch} ${goodClaim}`),
      baseConfig,
      {
        atomizer: {
          async atomizeClaims() {
            return { claims: [lowSuff, failingSearch, goodClaim] };
          },
        },
        scorer: {
          async scoreCheckability() {
            return { 0: 0.9, 1: 0.9, 2: 0.95 };
          },
          async evaluateClaim(claim) {
            if (claim === lowSuff) {
              return {
                evidence_sufficiency: 0.2,
                claim_truth: 0.93, // overconfident without evidence
                raw_evidence_sufficiency: 0.2,
                raw_claim_truth: 0.93,
                source_stances: {
                  0: { choice: "context", probabilities: { context: 0.8 }, confidence: 0.8 },
                },
              };
            }
            return {
              evidence_sufficiency: 0.95,
              claim_truth: 0.97,
              raw_evidence_sufficiency: 0.95,
              raw_claim_truth: 0.97,
              source_stances: {
                0: { choice: "supports", probabilities: { supports: 0.99 }, confidence: 0.99 },
              },
            };
          },
        },
        retriever: {
          async search(query) {
            if (query === failingSearch) throw new Error("Tavily timeout");
            if (query === lowSuff) {
              return [
                {
                  url: "https://nasa.gov/moon",
                  title: "Moon",
                  domain: "nasa.gov",
                  snippet: "General overview.",
                  score: 0.4,
                },
              ];
            }
            return [
              {
                url: "https://docs.python.org/3/faq/general.html",
                title: "Python FAQ",
                domain: "docs.python.org",
                snippet: "Released in 1991.",
                score: 0.99,
              },
            ];
          },
        },
        explainer: {
          async generateExplanation() {
            return {
              reasoning: "Confirmed by official Python documentation.",
              cited_urls: ["https://docs.python.org/3/faq/general.html"],
            };
          },
        },
      },
    );

    expect(report.claims[0].tier).toBe("UNVERIFIED");
    expect(report.claims[0].truth_score).toBeLessThanOrEqual(25);
    expect(report.claims[1].tier).toBe("UNVERIFIED");
    expect(report.claims[1].truth_score).toBe(0);
    expect(report.claims[2].tier).toBe("VERIFIED");
  });
});

describe("JevClient & temperature scaling", () => {
  it("calls POST /v1/systemone with criteria for Choice questions", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({
          model: "jev-latest",
          answers: {
            evidence_sufficient: { type: "noul", noul: 0.9 },
            claim_truth: { type: "noul", noul: 0.88 },
            source_0_stance: {
              type: "choice",
              choice: "supports",
              confidence: 0.96,
              probabilities: { supports: 0.96, refutes: 0.04 },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const client = new JevClient(baseConfig);
      const res = await client.evaluateClaim(
        "Water is H2O.",
        [
          {
            url: "https://britannica.com/water",
            title: "Water",
            domain: "britannica.com",
            snippet: "Water has chemical formula H2O.",
            score: 0.95,
          },
        ],
        "2026-12-14",
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0];
      expect(calledUrl).toBe("https://api.typesafe.ai/v1/systemone");
      const parsedBody = JSON.parse(String(calledInit?.body));
      expect(parsedBody.questions.source_0_stance.type).toBe("choice");
      expect(parsedBody.questions.source_0_stance.criteria).toBeDefined();
      expect(parsedBody.questions.source_0_stance.options).toBeUndefined();
      expect(res.claim_truth).toBe(0.88);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("softens probabilities when temperature > 1", () => {
    expect(applyTemperatureScaling(0.8, 1.0)).toBe(0.8);
    const softened = applyTemperatureScaling(0.9, 2.0);
    expect(softened).toBeGreaterThan(0.5);
    expect(softened).toBeLessThan(0.9);
  });
});
