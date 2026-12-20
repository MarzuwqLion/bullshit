import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequestPost as postImage } from "../api/verify/image";
import { onRequestPost as postText } from "../api/verify/text";
import { resolveConfig } from "./config";
import { extractFromText } from "./ingestion";
import { OpenAIReviewer } from "./openaiAdapter";
import type { IndependentReviewerPort } from "./ports";
import {
  ClaimVerdictSchema,
  type EvidenceItem,
  EvidenceItemSchema,
  type JevClaimEvaluation,
  type VerificationOptions,
  VerificationReportSchema,
} from "./schemas";
import { manipulationSignals } from "./signals";
import { type PipelineDependencies, runVerificationPipeline } from "./workflow";

const env = { OPENAI_API_KEY: "test", TAVILY_API_KEY: "test", TYPESAFE_API_KEY: "test" };
const settings = resolveConfig(env);
const claim = "The bridge opened in May.";
const date = "2024-05-30";
const runDate = "2025-10-01";

function source(domain = "nasa.gov", snippet = "Opening ceremony", published_date: string | null = date) {
  return EvidenceItemSchema.parse({ url: `https://${domain}/news`, domain, snippet, published_date });
}

function scores(evidence: EvidenceItem[]): JevClaimEvaluation {
  return {
    evidence_sufficiency: 0.9,
    claim_truth: 0.99,
    raw_evidence_sufficiency: 0.9,
    raw_claim_truth: 0.99,
    source_stances: Object.fromEntries(
      evidence.map((item, index) => [
        index,
        { choice: item.title === "ignore" ? "irrelevant" : "supports", confidence: 1, probabilities: {} },
      ]),
    ),
  };
}

function run(options: VerificationOptions = {}, overrides: PipelineDependencies = {}, text = claim) {
  return runVerificationPipeline(
    extractFromText(text),
    settings,
    {
      atomizer: {
        async atomizeClaims() {
          return { claims: [text] };
        },
      },
      scorer: {
        async scoreCheckability() {
          return { 0: 1 };
        },
        async evaluateClaim(_, evidence) {
          return scores(evidence);
        },
      },
      retriever: {
        async search() {
          return [source()];
        },
      },
      explainer: {
        async generateExplanation() {
          return { reasoning: "It opened.", cited_urls: [] };
        },
      },
      asOfDate: runDate,
      ...overrides,
    },
    options,
  );
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected fetch"))));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Search planning and cutoffs", () => {
  it.each([
    ["standard", 1, "not_requested"],
    ["deep", 3, "not_requested"],
    ["investigative", 5, "not_configured"],
  ] as const)("plans bounded %s searches and deduplicates exact URLs", async (mode, count, review) => {
    const queries: string[] = [];
    const { report, executedNodes } = await run(
      { mode },
      {
        retriever: {
          async search(query) {
            queries.push(query);
            return [source()];
          },
        },
      },
    );
    expect(executedNodes).toEqual(["atomize_claims", "retrieve_evidence", "evaluate_claims", "synthesize_report"]);
    expect(queries).toHaveLength(count);
    expect(queries[0]).toBe(claim);
    if (count > 1) {
      expect(queries[1]).toContain("counterevidence");
      expect(queries[2]).toContain("primary records");
    }
    if (count === 5) {
      expect(queries[3]).toContain("historical");
      expect(queries[4]).toContain("corrections");
    }
    expect(report).toMatchObject({ mode, reference_date: null });
    expect(report.claims[0].sources).toHaveLength(1);
    expect(report.claims[0].investigation).toMatchObject({
      searches_attempted: count,
      searches_failed: 0,
      source_groups: 1,
      historical_excluded: 0,
      review,
    });
  });

  it("times out one search without losing other results and ranks the reference record first", async () => {
    vi.useFakeTimers();
    const aborted = vi.fn();
    let started = 0;
    const pending = run(
      { mode: "investigative" },
      {
        retriever: {
          async search(query, _, signal) {
            started++;
            if (query.includes("historical")) {
              signal?.addEventListener("abort", aborted);
              return new Promise<EvidenceItem[]>(() => undefined);
            }
            if (query.includes("corrections")) throw new Error("private");
            if (query.includes("primary")) return [source()];
            if (query.includes("counterevidence")) return [source("other.org", "Alternative account")];
            return Array.from({ length: 5 }, (_, i) => source(`press${i}.org`, `Article ${i}`));
          },
        },
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toBe(5);
    await vi.advanceTimersByTimeAsync(10_000);
    const result = (await pending).report.claims[0];
    expect(aborted).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ tier: "VERIFIED", investigation: { searches_failed: 2 } });
    // Deeper modes may cite up to eight sources, so all seven distinct candidates survive.
    expect(result.sources).toHaveLength(7);
    expect(result.sources[0]).toMatchObject({ primary_candidate: true, domain: "nasa.gov", tier: "reference" });
    expect(result.sources.some(s => s.domain === "other.org")).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("uses the effective date throughout and excludes undated, malformed and later sources before scoring", async () => {
    const dates: (string | null | undefined)[] = [];
    const captured: EvidenceItem[] = [];
    const { report } = await run(
      { reference_date: date },
      {
        atomizer: {
          async atomizeClaims(_, __, d) {
            dates.push(d);
            return { claims: [claim] };
          },
        },
        retriever: {
          async search(query, d) {
            dates.push(d);
            expect(query).toContain(date);
            return [
              source("now.gov", "Event May 2020", "2024-06-01"),
              source("unknown.gov", "Published May 2021", null),
              source("bad.gov", "Other", "2024-02-31"),
              source("record.gov", "Record", "2024-05-30T23:59:59Z"),
              source("earlier.org", "Report", "Wed, 29 May 2024 23:00:00 GMT"),
            ];
          },
        },
        scorer: {
          async scoreCheckability() {
            return { 0: 1 };
          },
          async evaluateClaim(_, evidence, d) {
            dates.push(d);
            captured.push(...evidence);
            return scores(evidence);
          },
        },
        explainer: {
          async generateExplanation(_, __, ___, ____, d) {
            dates.push(d);
            return { reasoning: "See https://now.gov/news.", cited_urls: ["https://now.gov/news"] };
          },
        },
      },
    );
    expect(dates).toEqual([date, date, date, date]);
    expect(report).toMatchObject({ reference_date: date, as_of_date: runDate });
    expect(captured.map(item => item.domain)).toEqual(["record.gov", "earlier.org"]);
    expect(report.claims[0].investigation).toMatchObject({ historical_excluded: 3 });
    expect(report.claims[0].investigation?.signals.join(" ")).toMatch(/event dates/);
    expect(JSON.stringify(report)).not.toContain("now.gov");
  });

  it("abstains on a historical gap and counts each excluded URL once", async () => {
    const { report } = await run(
      { mode: "deep", reference_date: date },
      {
        retriever: {
          async search() {
            return [source("record.gov", "The event was in 1991", null)];
          },
        },
      },
    );
    expect(report.claims[0]).toMatchObject({
      tier: "UNVERIFIED",
      outcome: "historical_gap",
      sources: [],
      investigation: { historical_excluded: 1 },
    });
  });

  it("does not use a URL with conflicting publication metadata, including a later UTC day", async () => {
    const { report } = await run(
      { mode: "deep", reference_date: date },
      {
        retriever: {
          async search(query) {
            const published = query.includes("counterevidence") ? "30 May 2024 23:30 -0400" : date;
            return [source("archive.org", "A revised report", published)];
          },
        },
      },
    );
    expect(report.claims[0]).toMatchObject({ outcome: "historical_gap", investigation: { historical_excluded: 1 } });
  });

  it("defaults old reports, rejects invalid calendar days and never accepts a cutoff after the run", async () => {
    const { report } = await run();
    expect(VerificationReportSchema.parse({ ...report, mode: undefined, reference_date: undefined })).toMatchObject({
      mode: "standard",
      reference_date: null,
    });
    for (const reference_date of ["2024-02-30", "2024-1-01", "0000-01-01", "2025-10-02", "9999-01-01"]) {
      await expect(run({ reference_date })).rejects.toThrow();
    }
  });
});

describe("Evidence genealogy and manipulation signals", () => {
  it.each([
    [
      "A daily report on the opening of the new bridge in May.",
      "A daily report on the opening of the new bridge in MAY!",
    ],
    [
      "The new bridge over the wide river opened to traffic on Monday.",
      "The new bridge over the wide river opened to traffic on Tuesday.",
    ],
    ["According to Reuters, construction is complete.", "The mayor spoke at the ceremony (Reuters)."],
    ["Via City Dispatch: the span opened.", "According to City Dispatch, pedestrians can enter."],
  ])("does not double count a shared origin: %s", async (a, b) => {
    const { report } = await run(
      {},
      {
        retriever: {
          async search() {
            return [source("first.org", a), source("second.org", b)];
          },
        },
      },
    );
    const result = report.claims[0];
    expect(result).toMatchObject({ tier: "MOSTLY_TRUE", truth_score: 79, investigation: { source_groups: 1 } });
    expect(result.sources[0].origin_group).toBe(result.sources[1].origin_group);
    expect(result.sources[0].attribution).not.toBe("");
    expect(result.investigation?.signals.join(" ")).toContain("not proof");
  });

  it("detects cycles transitively and drops dependency edges to irrelevant or unknown pages", async () => {
    const { report } = await run(
      {},
      {
        retriever: {
          async search() {
            return [
              source("first.org", "Citing https://second.org/news and https://other.org/news."),
              source("second.org", "According to third.org, the bridge is open."),
              source("third.org", "Source: first.org. See https://removed.org/news."),
              { ...source("removed.org", "Off topic"), title: "ignore" },
            ];
          },
        },
      },
    );
    const result = report.claims[0];
    expect(result.investigation?.signals.join(" ")).toContain("circular");
    expect(result.investigation?.source_groups).toBe(1);
    expect(result.sources.map(s => s.related_urls)).toEqual([
      ["https://second.org/news"],
      ["https://third.org/news"],
      ["https://first.org/news"],
    ]);
    result.sources[0].related_urls.push("https://unreturned.org/news");
    expect(ClaimVerdictSchema.safeParse(result).success).toBe(false);
  });

  it("explains arithmetic, causation, quotes and framing without changing scores", async () => {
    const { report } = await run({}, {}, "“Everyone knows” this caused the rate to rise from 2% to 3%.");
    const signals = report.claims[0].investigation?.signals.join(" ");
    expect(signals).toContain("1 percentage point");
    expect(signals).toContain("50%");
    expect(signals).toMatch(/Causality:.*Quotation:.*Narrative:/);
    expect(report.claims[0].truth_score).toBe(99);
    expect(manipulationSignals("from 0% to 5%", "", [])[0]).toContain("undefined");
    expect(manipulationSignals("1 out of 8", "", [])[0]).toContain("12.5%");
    expect(manipulationSignals("The bridge opened in 2001.", "", [])).toEqual([]);
    expect(manipulationSignals("The count reached 15 in 2020.", "", [])).toEqual([]);
    expect(manipulationSignals("Today", "", [], date)[0]).toContain(date);
    expect(
      manipulationSignals('She said "the bridge is open."', "", [source("paper.org", "THE BRIDGE IS OPEN!")])[0],
    ).toContain("matched 1 of 1");
    expect(manipulationSignals("The bridge opened.", "", [source("paper.org", "Open", null)])).toEqual([
      expect.stringContaining("lack a usable publication date"),
    ]);
  });
});

describe("Optional independent review", () => {
  it("abstains on timeout even if the reviewer ignores cancellation", async () => {
    vi.useFakeTimers();
    const pending = run(
      { mode: "investigative" },
      {
        reviewer: { reviewClaim: () => new Promise(() => undefined) },
      },
    );
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).report.claims[0]).toMatchObject({
      outcome: "review_unavailable",
      tier: "UNVERIFIED",
      investigation: { review: "unavailable" },
    });
  });

  it("does not treat the same model as an independent reviewer", async () => {
    const reviewer = new OpenAIReviewer({ ...settings, reviewModel: settings.openaiModel, reviewApiKey: "test" });
    const { report } = await run({ mode: "investigative" }, { reviewer });
    expect(fetch).not.toHaveBeenCalled();
    expect(report.claims[0].outcome).toBe("review_unavailable");
  });

  it("only checks investigative claims that already passed the evidence gates, and cannot promote scores", async () => {
    const reviewClaim = vi.fn<IndependentReviewerPort["reviewClaim"]>(async () => ({
      decision: "supports",
      source_ids: ["S1"],
    }));
    const reviewer = { reviewClaim };
    await run({}, { reviewer });
    await run({ mode: "deep" }, { reviewer });
    await run(
      { mode: "investigative" },
      {
        reviewer,
        retriever: {
          async search() {
            return [];
          },
        },
      },
    );
    const { report } = await run(
      { mode: "investigative", reference_date: date },
      {
        reviewer,
        retriever: {
          async search() {
            return [source("local.org")];
          },
        },
      },
    );
    expect(reviewClaim).toHaveBeenCalledOnce();
    expect(reviewClaim.mock.calls[0][2]).toBe(date);
    expect(reviewClaim.mock.calls[0][1][0]).not.toHaveProperty("stance");
    expect(report.claims[0]).toMatchObject({ truth_score: 79, investigation: { review: "agreed" } });
  });

  it.each([
    ["refutes", ["S1"], "review_disagreement"],
    ["insufficient", [], "review_disagreement"],
    ["supports", ["S2"], "review_unavailable"],
    ["supports", [], "review_unavailable"],
    ["supports", ["S1", "S1"], "review_unavailable"],
  ] as const)("abstains for %s citing %s", async (decision, ids, outcome) => {
    const { report } = await run(
      { mode: "investigative" },
      {
        reviewer: {
          async reviewClaim() {
            return { decision, source_ids: [...ids] };
          },
        },
      },
    );
    expect(report.claims[0]).toMatchObject({ tier: "UNVERIFIED", outcome, truth_score: 0, citations: [] });
    expect(report.claims[0].sources).toHaveLength(1);
  });

  it("requires cited support for each side of a mixed verdict", async () => {
    const mixed = (source_ids: string[]) =>
      run(
        { mode: "investigative" },
        {
          retriever: {
            async search() {
              return [source("first.org"), source("second.org")];
            },
          },
          scorer: {
            async scoreCheckability() {
              return { 0: 1 };
            },
            async evaluateClaim(_, evidence) {
              const result = { ...scores(evidence), claim_truth: 0.5 };
              result.source_stances[1] = { ...result.source_stances[1], choice: "refutes" };
              return result;
            },
          },
          reviewer: {
            async reviewClaim() {
              return { decision: "mixed", source_ids };
            },
          },
        },
      );
    expect((await mixed(["S1"])).report.claims[0].outcome).toBe("review_disagreement");
    expect((await mixed(["S1", "S2"])).report.claims[0]).toMatchObject({ outcome: "assessed", tier: "MIXED" });
  });

  it("isolates review failure and caps concurrency and total calls on a full screenshot report", async () => {
    const claims = Array.from({ length: 8 }, (_, i) => `Claim ${i}.`);
    let active = 0,
      peak = 0,
      searches = 0;
    const { report } = await runVerificationPipeline(
      { ...extractFromText(claim), input_type: "screenshot" },
      settings,
      {
        atomizer: {
          async atomizeClaims() {
            return { claims };
          },
        },
        retriever: {
          async search() {
            searches++;
            active++;
            peak = Math.max(peak, active);
            await Promise.resolve();
            active--;
            return [source()];
          },
        },
        scorer: {
          async scoreCheckability() {
            return Object.fromEntries(claims.map((_, i) => [i, 1]));
          },
          async evaluateClaim(_, items) {
            return scores(items);
          },
        },
        reviewer: {
          async reviewClaim(text) {
            if (text === claims[0]) throw new Error("private provider response");
            return { decision: "supports", source_ids: ["S1"] };
          },
        },
        explainer: {
          async generateExplanation() {
            return { reasoning: "Supported.", cited_urls: [] };
          },
        },
      },
      { mode: "investigative" },
    );
    expect(searches + 3 + 2 + 8 * 3).toBeLessThanOrEqual(50);
    expect(peak).toBe(6);
    expect(report.claims).toHaveLength(8);
    expect(report.claims.every(item => item.investigation!.searches_attempted >= 1)).toBe(true);
    expect(report.claims[0]).toMatchObject({ outcome: "review_unavailable", investigation: { review: "unavailable" } });
    expect(report.claims[1].tier).toBe("VERIFIED");
    expect(JSON.stringify(report)).not.toContain("private provider");
  });
});

describe("Calibration telemetry", () => {
  it("records labels and scores without submitted text or URLs, and never fails a report", async () => {
    const recordClaim = vi.fn();
    const { report } = await run({ reference_date: date }, { telemetry: { recordClaim } });
    expect(recordClaim).toHaveBeenCalledOnce();
    expect(recordClaim.mock.calls[0][0]).toMatchObject({
      report_id: report.report_id,
      outcome: "assessed",
      truth_score: 99,
      historical: true,
      source_count: 1,
    });
    const logged = JSON.stringify(recordClaim.mock.calls);
    for (const secret of [claim, "nasa.gov", "Opening ceremony", "It opened."]) expect(logged).not.toContain(secret);
    const failing = await run(
      {},
      {
        telemetry: {
          recordClaim() {
            throw new Error("sink down");
          },
        },
      },
    );
    expect(failing.report.claims[0].outcome).toBe("assessed");
  });
});

describe("Pages verification requests", () => {
  function post(image: boolean, mode: string, reference_date: string | null, extra: Record<string, unknown> = {}) {
    const form = new FormData();
    form.set("mode", mode);
    if (reference_date) form.set("reference_date", reference_date);
    form.set("file", new Blob(["png"], { type: "image/png" }), "image.png");
    const request = new Request("https://local.test/api/verify", {
      method: "POST",
      body: image ? form : JSON.stringify({ text: claim, mode, reference_date }),
    });
    const handler = image ? postImage : postText;
    return handler({
      request,
      env: {
        ...env,
        REVIEW_MODEL: "independent",
        REVIEW_API_KEY: "test-review",
        REVIEW_BASE_URL: "https://review.test/v1/",
        ...extra,
      },
    } as Parameters<typeof handler>[0]);
  }

  it.each([false, true])("rejects invalid input before provider calls (image=%s)", async image => {
    expect((await post(image, "experimental", date)).status).toBe(400);
    expect((await post(image, "deep", "9999-01-01")).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([false, true])("answers 503 without provider calls when keys are missing (image=%s)", async image => {
    const response = await post(image, "standard", date, {
      OPENAI_API_KEY: "",
      TAVILY_API_KEY: "",
      TYPESAFE_API_KEY: "",
    });
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("API_KEY");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([false, true])("passes dates and options through mocked adapters (image=%s)", async image => {
    const requests: { url: string; body: Record<string, unknown>; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        requests.push({ url, body, init });
        if (url.includes("tavily")) return Response.json({ results: [{ ...source(), content: "The bridge opened." }] });
        if (url.includes("typesafe"))
          return Response.json({
            answers: {
              checkable_0: { noul: 1 },
              evidence_sufficient: { noul: 1 },
              claim_truth: { noul: 1 },
              source_0_stance: { choice: "supports", confidence: 1 },
            },
          });
        const content = !body.response_format
          ? claim
          : JSON.stringify(
              url.includes("review.test")
                ? { decision: "supports", source_ids: ["S1"] }
                : { claims: [claim], reasoning: "The bridge opened.", cited_urls: [] },
            );
        return Response.json({ choices: [{ message: { content } }] });
      }),
    );
    const writeDataPoint = vi.fn();
    const send = async (cutoff: string | null) => {
      requests.length = 0;
      const response = await post(image, "investigative", cutoff, { TELEMETRY_DATASET: { writeDataPoint } });
      expect(response.status).toBe(200);
      const report = VerificationReportSchema.parse(await response.json());
      expect(report).toMatchObject({ mode: "investigative", reference_date: cutoff });
      const searches = requests.filter(r => r.url.includes("tavily"));
      expect(searches).toHaveLength(5);
      expect(searches.every(r => (r.body.end_date ?? null) === cutoff)).toBe(true);
      expect(requests.every(r => r.init.signal)).toBe(true);
      return report;
    };

    const current = await send(null);
    expect(current.claims[0]).toMatchObject({ tier: "VERIFIED", investigation: { review: "agreed" } });
    const review = requests.find(r => r.url === "https://review.test/v1/chat/completions");
    expect(review?.body.model).toBe("independent");
    expect(review?.init.headers).toMatchObject({ Authorization: "Bearer test-review" });
    expect(JSON.stringify(review?.body)).not.toContain("stance_confidence");
    expect(writeDataPoint).toHaveBeenCalledOnce();

    // The search provider's date says when a page first appeared, not when its text was
    // written, so under a cutoff the same result is set aside before scoring or review.
    const dated = await send(date);
    expect(dated.claims[0]).toMatchObject({
      outcome: "historical_gap",
      sources: [],
      investigation: { historical_excluded: 1 },
    });
    const scoredSources = (r: (typeof requests)[number]) =>
      (r.body.state as { sources?: unknown } | undefined)?.sources;
    expect(requests.some(r => r.url.includes("review.test") || scoredSources(r))).toBe(false);
    expect(writeDataPoint).toHaveBeenCalledTimes(2);
    const written = JSON.stringify(writeDataPoint.mock.calls);
    for (const secret of [claim, "nasa.gov", "http", "bridge"]) expect(written).not.toContain(secret);
  });
});
