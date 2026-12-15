import type { PipelineConfig } from "./config";
import type { ClaimAtomizerPort, ExplanationGeneratorPort } from "./ports";
import { buildAtomizeSystemPrompt, buildExplanationSystemPrompt } from "./prompts";
import { HttpStatusError, runWithRetries } from "./retry";
import {
  AtomizedClaimsOutputSchema,
  GroundedExplanationSchema,
  type AtomizedClaimsOutput,
  type CitedSource,
  type GroundedExplanation,
  type VerdictTier,
} from "./schemas";

interface OpenAIChatResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
}

export class OpenAIVerificationAdapter
  implements ClaimAtomizerPort, ExplanationGeneratorPort
{
  constructor(private readonly config: PipelineConfig) {
    if (!config.openaiApiKey) {
      throw new Error("OPENAI_API_KEY is required for claim atomization and reasoning.");
    }
  }

  private async callStructured<T>(
    systemPrompt: string,
    userPrompt: string,
    schemaName: string,
    jsonSchema: Record<string, unknown>,
    parse: (raw: unknown) => T
  ): Promise<T> {
    return runWithRetries(
      async () => {
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.openaiApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: this.config.openaiModel,
            temperature: 0,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            response_format: {
              type: "json_schema",
              json_schema: {
                name: schemaName,
                strict: true,
                schema: jsonSchema,
              },
            },
          }),
        });

        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new HttpStatusError(
            response.status,
            `OpenAI request failed (${response.status}): ${detail.slice(0, 300)}`
          );
        }

        const data = (await response.json()) as OpenAIChatResponse;
        const content = data.choices?.[0]?.message?.content;
        if (!content) {
          throw new Error("OpenAI returned an empty structured response.");
        }
        return parse(JSON.parse(content));
      },
      this.config.providerMaxRetries,
      this.config.providerRetryBaseDelayMs
    );
  }

  async atomizeClaims(
    text: string,
    maxClaims: number,
    asOfDate: string
  ): Promise<AtomizedClaimsOutput> {
    return this.callStructured(
      buildAtomizeSystemPrompt(maxClaims, asOfDate),
      text,
      "atomized_claims",
      {
        type: "object",
        additionalProperties: false,
        required: ["claims"],
        properties: {
          claims: {
            type: "array",
            items: { type: "string" },
          },
        },
      },
      (raw) => AtomizedClaimsOutputSchema.parse(raw)
    );
  }

  async generateExplanation(
    claimText: string,
    tier: VerdictTier,
    truthScore: number,
    sources: CitedSource[],
    asOfDate: string
  ): Promise<GroundedExplanation> {
    const evidenceBlock = sources
      .map(
        (src, i) =>
          `[${i + 1}] (${src.stance}) ${src.title} - ${src.url}\nSnippet: ${src.snippet}`
      )
      .join("\n");

    const userPrompt = [
      `Claim: ${claimText}`,
      `Calibrated Verdict: ${tier} (truth_score=${truthScore}/100)`,
      "",
      "Verified Sources:",
      evidenceBlock,
    ].join("\n");

    return this.callStructured(
      buildExplanationSystemPrompt(asOfDate),
      userPrompt,
      "grounded_explanation",
      {
        type: "object",
        additionalProperties: false,
        required: ["reasoning", "cited_urls"],
        properties: {
          reasoning: { type: "string" },
          cited_urls: {
            type: "array",
            items: { type: "string" },
          },
        },
      },
      (raw) => GroundedExplanationSchema.parse(raw)
    );
  }
}
