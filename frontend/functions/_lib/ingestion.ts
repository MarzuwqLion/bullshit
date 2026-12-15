import type { PipelineConfig } from "./config";
import type { VisionTranscriberPort } from "./ports";
import { VISION_EXTRACTION_SYSTEM_PROMPT, VISION_EXTRACTION_USER_PROMPT } from "./prompts";
import { HttpStatusError, runWithRetries } from "./retry";
import { ExtractedInputSchema, type ExtractedInput } from "./schemas";

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export class OpenAIVisionTranscriber implements VisionTranscriberPort {
  constructor(private readonly config: PipelineConfig) {
    if (!config.openaiApiKey) {
      throw new Error("OPENAI_API_KEY is required for screenshot extraction.");
    }
  }

  async transcribeImage(dataUri: string): Promise<string> {
    return runWithRetries(
      async () => {
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.openaiApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: this.config.openaiVisionModel,
            temperature: 0,
            messages: [
              { role: "system", content: VISION_EXTRACTION_SYSTEM_PROMPT },
              {
                role: "user",
                content: [
                  { type: "text", text: VISION_EXTRACTION_USER_PROMPT },
                  { type: "image_url", image_url: { url: dataUri } },
                ],
              },
            ],
          }),
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new HttpStatusError(
            response.status,
            `OpenAI Vision request failed (${response.status}): ${detail.slice(0, 300)}`
          );
        }
        const data = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return data.choices?.[0]?.message?.content ?? "";
      },
      this.config.providerMaxRetries,
      this.config.providerRetryBaseDelayMs
    );
  }
}

export function extractFromText(rawText: string): ExtractedInput {
  const normalized = normalizeWhitespace(rawText);
  if (!normalized) {
    throw new Error("Input text cannot be empty after normalization.");
  }
  return ExtractedInputSchema.parse({
    input_type: "text",
    extracted_text: normalized,
    raw_char_count: rawText.length,
  });
}

export async function extractFromImage(
  imageBytes: Uint8Array,
  mimeType: string,
  config: PipelineConfig,
  transcriber?: VisionTranscriberPort
): Promise<ExtractedInput> {
  if (imageBytes.byteLength === 0) {
    throw new Error("Uploaded image is empty.");
  }
  const adapter = transcriber ?? new OpenAIVisionTranscriber(config);
  const dataUri = `data:${mimeType};base64,${bytesToBase64(imageBytes)}`;
  const rawContent = await adapter.transcribeImage(dataUri);
  const normalized = normalizeWhitespace(rawContent);
  if (!normalized) {
    throw new Error("Vision model could not extract any readable text from the screenshot.");
  }
  return ExtractedInputSchema.parse({
    input_type: "screenshot",
    extracted_text: normalized,
    raw_char_count: rawContent.length,
  });
}
