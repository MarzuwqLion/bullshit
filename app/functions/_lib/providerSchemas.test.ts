import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "./config";
import { JevClient } from "./jevClient";
import { OpenAIVerificationAdapter } from "./openaiAdapter";
import { EvidenceItemSchema } from "./schemas";
import { TavilySearchClient } from "./tavilyClient";

const config = {
  ...resolveConfig({ OPENAI_API_KEY: "k", TAVILY_API_KEY: "k", TYPESAFE_API_KEY: "k" }),
  providerMaxRetries: 0,
};
const respond = (body: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(body)),
  );
const evidence = [EvidenceItemSchema.parse({ url: "https://a.example/", snippet: "x" })];

afterEach(() => vi.unstubAllGlobals());

describe("Provider response boundaries", () => {
  it.each([
    {
      answers: {
        evidence_sufficient: { noul: 1.2 },
        claim_truth: { noul: 0.9 },
        source_0_stance: { choice: "supports" },
      },
    },
    {
      answers: { evidence_sufficient: { noul: 0.9 }, claim_truth: { noul: 0.9 }, source_0_stance: { choice: "maybe" } },
    },
    { answers: { evidence_sufficient: { noul: 0.9 } } },
  ])("rejects malformed Jev answers instead of scoring them", async body => {
    respond(body);
    await expect(new JevClient(config).evaluateClaim("claim", evidence, "2026-01-01")).rejects.toThrow();
  });

  it("normalizes Jev stance probabilities and confidence", async () => {
    respond({
      answers: {
        evidence_sufficient: { noul: 0.9 },
        claim_truth: { noul: 0.8 },
        source_0_stance: { choice: "SUPPORTS", probabilities: { Supports: "0.7" } },
      },
    });
    const result = await new JevClient(config).evaluateClaim("claim", evidence, "2026-01-01");
    expect(result.source_stances[0]).toEqual({ choice: "supports", probabilities: { supports: 0.7 }, confidence: 0.7 });
  });

  it("rejects chat responses without choices or with truncated output", async () => {
    const adapter = new OpenAIVerificationAdapter(config);
    respond({ choices: [] });
    await expect(adapter.atomizeClaims("text", 8, "2026-01-01")).rejects.toThrow();
    respond({ choices: [{ finish_reason: "length", message: { content: '{"claims":[]}' } }] });
    await expect(adapter.atomizeClaims("text", 8, "2026-01-01")).rejects.toThrow("Incomplete");
  });

  it("skips malformed search results but keeps valid ones", async () => {
    respond({
      results: [
        { url: 42, title: "bad" },
        { url: "javascript:alert(1)" },
        { url: "https://good.example/a", title: ["x"], content: "Snippet", score: "NaN", published_date: 7 },
      ],
    });
    const items = await new TavilySearchClient(config).search("query");
    expect(items).toEqual([
      expect.objectContaining({
        url: "https://good.example/a",
        title: "",
        snippet: "Snippet",
        score: 0,
        published_date: null,
      }),
    ]);
  });
});
