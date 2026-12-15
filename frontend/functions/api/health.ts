import { resolveConfig, type AppEnv } from "../_lib/config";
import { jsonResponse } from "../_lib/http";
import { HealthResponseSchema } from "../_lib/schemas";

export const onRequestGet: PagesFunction<AppEnv> = async ({ env }) => {
  const config = resolveConfig(env);
  const body = HealthResponseSchema.parse({
    status: "ok",
    configured_providers: {
      openai: Boolean(config.openaiApiKey),
      tavily: Boolean(config.tavilyApiKey),
      typesafe: Boolean(config.typesafeApiKey),
    },
  });
  return jsonResponse(body, 200);
};
