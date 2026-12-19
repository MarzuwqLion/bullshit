import { z } from "zod";
import { JEV_SOURCE_STANCE_CRITERIA } from "./prompts";

// Wire formats of external providers. Responses are parsed here, at the
// boundary, so adapters only handle typed data. A malformed Jev or OpenAI
// answer is a provider failure; a malformed search result is skipped.

export const OpenAIChatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string().nullish() }).nullish(),
      }),
    )
    .min(1),
});

export const JevResponseSchema = z.object({
  answers: z.record(z.unknown()).default({}),
});

export const JevNoulAnswerSchema = z.object({
  noul: z.number().finite().min(0).max(1),
});

export const JevChoiceAnswerSchema = z.object({
  choice: z
    .string()
    .transform(choice => choice.toLowerCase())
    .refine(choice => Object.hasOwn(JEV_SOURCE_STANCE_CRITERIA, choice)),
  confidence: z.coerce.number().optional(),
  probabilities: z
    .record(z.coerce.number())
    .default({})
    .transform(probs => Object.fromEntries(Object.entries(probs).map(([key, value]) => [key.toLowerCase(), value]))),
});

export const TavilyResponseSchema = z.object({
  results: z.array(
    z.object({
      url: z.string().catch(""),
      title: z.string().catch(""),
      content: z.string().catch(""),
      score: z.coerce.number().nonnegative().catch(0),
      published_date: z.string().nullish().catch(null),
    }),
  ),
});
