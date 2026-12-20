import { MissingConfigurationError, type PipelineConfig } from "./config";
import type { ClaimAtomizerPort, ExplanationGeneratorPort, IndependentReviewerPort, ReviewSource } from "./ports";
import {
  buildAtomizeSystemPrompt,
  buildExplanationSystemPrompt,
  buildReviewSystemPrompt,
  VERDICT_MEANINGS,
} from "./prompts";
import { OpenAIChatResponseSchema } from "./providerSchemas";
import { HttpStatusError, runWithRetries } from "./retry";
import {
  type AtomizedClaimsOutput,
  AtomizedClaimsOutputSchema,
  type CitedSource,
  type GroundedExplanation,
  GroundedExplanationSchema,
  ReviewDecisionSchema,
  type VerdictTier,
} from "./schemas";

class StructuredChat {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly baseUrl: string,
    private readonly retries = 0,
    private readonly delay = 0,
  ) {}

  protected async callStructured<T>(
    systemPrompt: string,
    userPrompt: string,
    schemaName: string,
    jsonSchema: Record<string, unknown> | null,
    parse: (raw: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    return runWithRetries(
      async () => {
        const response = await fetch(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          redirect: "manual",
          signal: signal ?? AbortSignal.timeout(20_000),
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: this.model,
            ...(jsonSchema ? { temperature: 0 } : {}),
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            response_format: jsonSchema
              ? {
                  type: "json_schema",
                  json_schema: {
                    name: schemaName,
                    strict: true,
                    schema: jsonSchema,
                  },
                }
              : { type: "json_object" },
          }),
        });

        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new HttpStatusError(
            response.status,
            `OpenAI request failed (${response.status}): ${detail.slice(0, 300)}`,
          );
        }

        const [choice] = OpenAIChatResponseSchema.parse(await response.json()).choices;
        const content = choice.message?.content;
        if (!content || (choice.finish_reason != null && choice.finish_reason !== "stop")) {
          throw new Error("Incomplete structured response.");
        }
        return parse(JSON.parse(content));
      },
      this.retries,
      this.delay,
    );
  }
}

export class OpenAIReviewer extends StructuredChat implements IndependentReviewerPort {
  private readonly configured: boolean;

  constructor(config: PipelineConfig) {
    const model = config.reviewModel?.trim() ?? "";
    const baseUrl = config.reviewBaseUrl ?? "https://api.openai.com/v1";
    super(config.reviewApiKey ?? "", model, baseUrl);
    this.configured =
      !!config.reviewApiKey &&
      !!model &&
      /^https:\/\//i.test(baseUrl) &&
      ![config.jevModel, config.openaiModel].some(other => other.toLowerCase() === model.toLowerCase());
  }

  async reviewClaim(claim: string, sources: ReviewSource[], date: string, signal?: AbortSignal) {
    if (!this.configured) throw new Error("Independent review is misconfigured.");
    // OpenAI-compatible providers may offer JSON mode but not strict schema mode.
    return this.callStructured(
      buildReviewSystemPrompt(date),
      JSON.stringify({ claim, sources }),
      "evidence_review",
      null,
      raw => ReviewDecisionSchema.parse(raw),
      signal,
    );
  }
}

export class OpenAIVerificationAdapter extends StructuredChat implements ClaimAtomizerPort, ExplanationGeneratorPort {
  constructor(config: PipelineConfig) {
    super(
      config.openaiApiKey,
      config.openaiModel,
      "https://api.openai.com/v1",
      config.providerMaxRetries,
      config.providerRetryBaseDelayMs,
    );
    if (!config.openaiApiKey) {
      throw new MissingConfigurationError("OPENAI_API_KEY is required for claim atomization and reasoning.");
    }
  }

  async atomizeClaims(text: string, maxClaims: number, asOfDate: string): Promise<AtomizedClaimsOutput> {
    return this.callStructured(
      buildAtomizeSystemPrompt(maxClaims, asOfDate),
      text,
      "atomized_claims",
      {
        type: "object",
        additionalProperties: false,
        // Strict OpenAI schemas require all keys; the port also accepts legacy claims-only output.
        required: ["claims", "original_quotes", "event_dates", "kinds"],
        properties: {
          claims: {
            type: "array",
            items: { type: "string" },
          },
          original_quotes: {
            type: "array",
            items: { type: "string" },
          },
          event_dates: {
            type: "array",
            items: { type: "string" },
          },
          kinds: {
            type: "array",
            items: { type: "string", enum: ["factual", "prediction", "untestable"] },
          },
        },
      },
      raw => AtomizedClaimsOutputSchema.parse(raw),
    );
  }

  async generateExplanation(
    claimText: string,
    tier: VerdictTier,
    _truthScore: number,
    sources: (Pick<CitedSource, "title" | "url" | "snippet" | "stance"> & Partial<CitedSource>)[],
    asOfDate: string,
  ): Promise<GroundedExplanation> {
    const evidenceBlock = sources
      .map(
        (src, i) =>
          `[${i + 1}] (${src.stance}) ${src.title} - ${src.url}\n` +
          `Published: ${src.published_date || "unknown"}; origin_group: ${src.origin_group || "unknown"}\n` +
          `Snippet: ${src.snippet}`,
      )
      .join("\n");

    const userPrompt = [
      `Claim: ${claimText}`,
      `Verdict: ${tier} (${VERDICT_MEANINGS[tier]})`,
      "",
      "Evidence:",
      evidenceBlock,
    ].join("\n");

    return this.callStructured(
      buildExplanationSystemPrompt(asOfDate),
      userPrompt,
      "grounded_explanation",
      {
        type: "object",
        additionalProperties: false,
        required: ["reasoning", "cited_urls", "citation_passages"],
        properties: {
          reasoning: { type: "string" },
          citation_passages: { type: "array", items: { type: "string" } },
          cited_urls: {
            type: "array",
            items: { type: "string" },
          },
        },
      },
      raw => GroundedExplanationSchema.parse(raw),
    );
  }
}
