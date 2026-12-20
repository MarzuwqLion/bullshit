import { type AppEnv, resolveConfig } from "../_lib/config";
import { jsonResponse } from "../_lib/http";
import { HealthResponseSchema } from "../_lib/schemas";

export const onRequestGet: PagesFunction<AppEnv> = async ({ env }) => {
  const config = resolveConfig(env);
  const body = HealthResponseSchema.parse({
    status: "ok",
    claim_limit: config.maxClaims,
    configured_providers: {
      openai: Boolean(config.openaiApiKey),
      tavily: Boolean(config.tavilyApiKey),
      typesafe: Boolean(config.typesafeApiKey),
      // Investigative mode only adds a second assessment when this is true.
      reviewer: Boolean(config.reviewModel && config.reviewApiKey),
    },
  });
  return jsonResponse(body, 200);
};
