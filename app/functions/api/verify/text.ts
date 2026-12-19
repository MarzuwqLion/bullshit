import { type AppEnv, resolveConfig } from "../../_lib/config";
import { errorResponse, jsonResponse } from "../../_lib/http";
import { extractFromText } from "../../_lib/ingestion";
import { rejectIfLimited } from "../../_lib/rateLimit";
import { TextVerifyRequestSchema } from "../../_lib/schemas";
import { telemetrySink } from "../../_lib/telemetry";
import { runVerificationPipeline } from "../../_lib/workflow";

export const onRequestPost: PagesFunction<AppEnv> = async ({ request, env }) => {
  const limited = await rejectIfLimited(env, request);
  if (limited) return limited;
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ detail: "Request body must be valid JSON." }, 400);
    }

    const payload = TextVerifyRequestSchema.safeParse(rawBody);
    if (!payload.success) {
      if (payload.error.issues.some(issue => issue.path[0] !== "text")) {
        return jsonResponse(
          { detail: "Use standard, deep or investigative mode and a valid non-future date (YYYY-MM-DD)." },
          400,
        );
      }
      return jsonResponse({ detail: "Enter between 1 and 15,000 characters to check." }, 400);
    }
    const { text, ...options } = payload.data;
    const extracted = extractFromText(text);
    const config = resolveConfig(env);
    const { report } = await runVerificationPipeline(extracted, config, { telemetry: telemetrySink(env) }, options);
    return jsonResponse(report, 200);
  } catch (err) {
    return errorResponse(err);
  }
};
