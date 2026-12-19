import { z } from "zod";
import { prediction, type Submission, submission, text } from "./eval-contract";

const capture = submission.omit({ predictions: true }).extend({
  format: z.enum(["chat-completions", "messages", "generate-content"]),
  responses: z.array(
    z
      .object({
        id: text,
        elapsed_ms: z.number().int().nonnegative().optional(),
        cost_usd: z.number().finite().nonnegative().optional(),
        response: z.unknown().optional(),
        error: z.enum(["error", "timeout", "budget"]).optional(),
      })
      .strict()
      .refine(r => (r.response !== undefined) !== !!r.error, "Supply response or error"),
  ),
});

// Accept one complete structured answer only. Never pick the best of multiple candidates,
// scrape prose, or let model text set the request identifier, elapsed time or billed amount.
function extract(format: z.infer<typeof capture>["format"], response: unknown) {
  switch (format) {
    case "chat-completions":
      return z
        .object({
          choices: z.tuple([
            z.object({
              finish_reason: z.literal("stop"),
              message: z.object({ content: text }),
            }),
          ]),
        })
        .parse(response).choices[0].message.content;
    case "messages":
      return z
        .object({ stop_reason: z.literal("end_turn"), content: z.tuple([z.object({ type: z.literal("text"), text })]) })
        .parse(response).content[0].text;
    case "generate-content":
      return z
        .object({
          candidates: z.tuple([
            z.object({
              finishReason: z.literal("STOP"),
              content: z.object({ parts: z.tuple([z.object({ text })]) }),
            }),
          ]),
        })
        .parse(response).candidates[0].content.parts[0].text;
  }
}

export function importRun(input: unknown): Submission {
  if (!input || typeof input !== "object" || !("format" in input)) return submission.parse(input);
  const { format, responses, ...metadata } = capture.parse(input);
  return submission.parse({
    ...metadata,
    settings: { ...metadata.settings, capture_format: format },
    predictions: responses.map(({ response, error, ...timing }) => {
      if (error) return { ...timing, status: error };
      try {
        const value = z.record(z.unknown()).parse(JSON.parse(extract(format, response)));
        if (["id", "elapsed_ms", "cost_usd", "status"].some(k => k in value)) throw Error();
        return prediction.parse({ ...timing, status: "ok", ...value });
      } catch {
        // Malformed, truncated and refused responses must remain in the denominator.
        return { ...timing, status: "error" };
      }
    }),
  });
}
