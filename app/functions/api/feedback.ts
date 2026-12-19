import { jsonResponse } from "../_lib/http";
import { FeedbackRequestSchema, type FeedbackResponse } from "../_lib/schemas";

export const onRequestPost: PagesFunction = async ({ request }) => {
  const result = FeedbackRequestSchema.safeParse(await request.json().catch(() => null));
  if (!result.success) return jsonResponse({ detail: "Choose a feedback category." }, 400);
  // Log only fixed labels, never the request or report contents.
  console.info(JSON.stringify({ event: "finding_feedback", ...result.data }));
  return jsonResponse({ received: true } satisfies FeedbackResponse, 200);
};
