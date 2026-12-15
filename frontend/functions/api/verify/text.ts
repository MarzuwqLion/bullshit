import { resolveConfig, type AppEnv } from "../../_lib/config";
import { errorResponse, jsonResponse } from "../../_lib/http";
import { extractFromText } from "../../_lib/ingestion";
import { TextVerifyRequestSchema } from "../../_lib/schemas";
import { runVerificationPipeline } from "../../_lib/workflow";

export const onRequestPost: PagesFunction<AppEnv> = async ({ request, env }) => {
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ detail: "Request body must be valid JSON." }, 400);
    }

    const payload = TextVerifyRequestSchema.parse(rawBody);
    const extracted = extractFromText(payload.text);
    const config = resolveConfig(env);
    const { report } = await runVerificationPipeline(extracted, config);
    return jsonResponse(report, 200);
  } catch (err) {
    return errorResponse(err);
  }
};
