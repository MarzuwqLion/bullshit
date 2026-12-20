import { version } from "../../package.json";
import type { RateLimitEnv } from "./rateLimit";
import type { TelemetryEnv } from "./telemetry";

export interface AppEnv extends RateLimitEnv, TelemetryEnv {
  OPENAI_API_KEY?: string;
  REVIEW_MODEL?: string;
  REVIEW_API_KEY?: string;
  REVIEW_BASE_URL?: string;
  TAVILY_API_KEY?: string;
  TYPESAFE_API_KEY?: string;
  OPENAI_MODEL?: string;
  OPENAI_VISION_MODEL?: string;
  TYPESAFE_API_BASE_URL?: string;
  JEV_MODEL?: string;
  JEV_TEMPERATURE?: string;
  JEV_TIMEOUT_SECONDS?: string;
  MAX_CLAIMS?: string;
  TAVILY_MAX_RESULTS?: string;
  TAVILY_PREFER_DOMAINS?: string;
  EVIDENCE_SUFFICIENCY_THRESHOLD?: string;
  CHECKABILITY_THRESHOLD?: string;
  UNVERIFIED_MAX_SCORE?: string;
  PROVIDER_MAX_RETRIES?: string;
  PROVIDER_RETRY_BASE_DELAY?: string;
  TRUSTED_DOMAINS?: string;
  CORS_ORIGINS?: string;
}

export interface PipelineConfig {
  // package.json is the only version source; reports must not claim another build's version.
  pipelineVersion: string;
  openaiApiKey: string;
  reviewModel?: string;
  reviewApiKey?: string;
  reviewBaseUrl?: string;
  tavilyApiKey: string;
  typesafeApiKey: string;
  openaiModel: string;
  openaiVisionModel: string;
  typesafeApiBaseUrl: string;
  jevModel: string;
  jevTemperature: number;
  jevTimeoutMs: number;
  maxClaims: number;
  // Candidates fetched per search. Tavily bills per request, so a wider pool costs nothing extra.
  tavilyMaxResults: number;
  // Ask Tavily to favor reference and established publishers without hiding the rest of the web.
  preferDomains: boolean;
  evidenceSufficiencyThreshold: number;
  checkabilityThreshold: number;
  unverifiedMaxScore: number;
  providerMaxRetries: number;
  providerRetryBaseDelayMs: number;
  trustedDomains: string[];
  // Subrequests spent before the pipeline starts (the rate-limiter call).
  reservedSubrequests: number;
}

// A required provider key is absent. Routes answer 503 instead of a generic failure.
export class MissingConfigurationError extends Error {}

function parseNum(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function resolveConfig(env: AppEnv): PipelineConfig {
  return {
    pipelineVersion: version,
    openaiApiKey: env.OPENAI_API_KEY?.trim() || "",
    reviewModel: env.REVIEW_MODEL?.trim(),
    reviewApiKey: env.REVIEW_API_KEY?.trim(),
    reviewBaseUrl: (env.REVIEW_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, ""),
    tavilyApiKey: env.TAVILY_API_KEY?.trim() || "",
    typesafeApiKey: env.TYPESAFE_API_KEY?.trim() || "",
    openaiModel: env.OPENAI_MODEL?.trim() || "gpt-4o",
    openaiVisionModel: env.OPENAI_VISION_MODEL?.trim() || "gpt-4o",
    typesafeApiBaseUrl: (env.TYPESAFE_API_BASE_URL?.trim() || "https://api.typesafe.ai/v1").replace(/\/+$/, ""),
    jevModel: env.JEV_MODEL?.trim() || "jev-latest",
    jevTemperature: parseNum(env.JEV_TEMPERATURE, 1.0),
    jevTimeoutMs: parseNum(env.JEV_TIMEOUT_SECONDS, 20) * 1000,
    // Even the most expensive mode must fit at least one search, scoring,
    // review and explanation per claim under Pages' 50-subrequest limit.
    maxClaims: Math.min(11, Math.max(1, Math.floor(parseNum(env.MAX_CLAIMS, 8)))),
    tavilyMaxResults: Math.min(20, Math.max(1, Math.floor(parseNum(env.TAVILY_MAX_RESULTS, 15)))),
    preferDomains: env.TAVILY_PREFER_DOMAINS?.trim().toLowerCase() !== "off",
    evidenceSufficiencyThreshold: parseNum(env.EVIDENCE_SUFFICIENCY_THRESHOLD, 0.5),
    checkabilityThreshold: parseNum(env.CHECKABILITY_THRESHOLD, 0.5),
    unverifiedMaxScore: Math.max(0, Math.min(100, Math.floor(parseNum(env.UNVERIFIED_MAX_SCORE, 25)))),
    providerMaxRetries: Math.min(2, Math.max(0, Math.floor(parseNum(env.PROVIDER_MAX_RETRIES, 2)))),
    providerRetryBaseDelayMs: parseNum(env.PROVIDER_RETRY_BASE_DELAY, 0.5) * 1000,
    trustedDomains: (env.TRUSTED_DOMAINS || "")
      .split(",")
      .map(d => d.trim().toLowerCase())
      .filter(Boolean),
    reservedSubrequests: env.RATE_LIMITER ? 1 : 0,
  };
}
