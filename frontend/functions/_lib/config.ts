export interface AppEnv {
  OPENAI_API_KEY?: string;
  TAVILY_API_KEY?: string;
  TYPESAFE_API_KEY?: string;
  PIPELINE_VERSION?: string;
  OPENAI_MODEL?: string;
  OPENAI_VISION_MODEL?: string;
  TYPESAFE_API_BASE_URL?: string;
  JEV_MODEL?: string;
  JEV_TEMPERATURE?: string;
  JEV_TIMEOUT_SECONDS?: string;
  MAX_CLAIMS?: string;
  TAVILY_MAX_RESULTS?: string;
  EVIDENCE_SUFFICIENCY_THRESHOLD?: string;
  CHECKABILITY_THRESHOLD?: string;
  UNVERIFIED_MAX_SCORE?: string;
  PROVIDER_MAX_RETRIES?: string;
  PROVIDER_RETRY_BASE_DELAY?: string;
  TRUSTED_DOMAINS?: string;
  CORS_ORIGINS?: string;
}

export interface PipelineConfig {
  pipelineVersion: string;
  openaiApiKey: string;
  tavilyApiKey: string;
  typesafeApiKey: string;
  openaiModel: string;
  openaiVisionModel: string;
  typesafeApiBaseUrl: string;
  jevModel: string;
  jevTemperature: number;
  jevTimeoutMs: number;
  maxClaims: number;
  tavilyMaxResults: number;
  evidenceSufficiencyThreshold: number;
  checkabilityThreshold: number;
  unverifiedMaxScore: number;
  providerMaxRetries: number;
  providerRetryBaseDelayMs: number;
  trustedDomains: string[];
}

function parseNum(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function resolveConfig(env: AppEnv): PipelineConfig {
  return {
    pipelineVersion: env.PIPELINE_VERSION?.trim() || "0.3.0-cf",
    openaiApiKey: env.OPENAI_API_KEY?.trim() || "",
    tavilyApiKey: env.TAVILY_API_KEY?.trim() || "",
    typesafeApiKey: env.TYPESAFE_API_KEY?.trim() || "",
    openaiModel: env.OPENAI_MODEL?.trim() || "gpt-4o",
    openaiVisionModel: env.OPENAI_VISION_MODEL?.trim() || "gpt-4o",
    typesafeApiBaseUrl: (env.TYPESAFE_API_BASE_URL?.trim() || "https://api.typesafe.ai/v1").replace(
      /\/+$/,
      ""
    ),
    jevModel: env.JEV_MODEL?.trim() || "jev-latest",
    jevTemperature: parseNum(env.JEV_TEMPERATURE, 1.0),
    jevTimeoutMs: parseNum(env.JEV_TIMEOUT_SECONDS, 20) * 1000,
    maxClaims: Math.max(1, Math.floor(parseNum(env.MAX_CLAIMS, 8))),
    tavilyMaxResults: Math.max(1, Math.floor(parseNum(env.TAVILY_MAX_RESULTS, 5))),
    evidenceSufficiencyThreshold: parseNum(env.EVIDENCE_SUFFICIENCY_THRESHOLD, 0.5),
    checkabilityThreshold: parseNum(env.CHECKABILITY_THRESHOLD, 0.5),
    unverifiedMaxScore: Math.max(0, Math.min(100, Math.floor(parseNum(env.UNVERIFIED_MAX_SCORE, 25)))),
    providerMaxRetries: Math.max(0, Math.floor(parseNum(env.PROVIDER_MAX_RETRIES, 2))),
    providerRetryBaseDelayMs: parseNum(env.PROVIDER_RETRY_BASE_DELAY, 0.5) * 1000,
    trustedDomains: (env.TRUSTED_DOMAINS || "")
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
  };
}
