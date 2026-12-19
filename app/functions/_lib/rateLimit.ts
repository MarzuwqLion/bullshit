import { jsonResponse } from "./http";

// RPC surface of workers/rateLimiter.ts. Pages cannot bind Cloudflare's native
// rate limiter directly, so it reaches it through the RATE_LIMITER service binding.
export interface RateLimiterService {
  limit(key: string): Promise<boolean>;
}

export interface RateLimitEnv {
  RATE_LIMITER?: RateLimiterService;
}

async function clientKey(request: Request): Promise<string> {
  // The limiter only needs a stable per-client key, never the address itself.
  const address = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(address));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

// Paid routes call this before any provider. Without a binding every request is allowed.
export async function rejectIfLimited(env: RateLimitEnv, request: Request): Promise<Response | null> {
  if (!env.RATE_LIMITER) return null;
  try {
    if (await env.RATE_LIMITER.limit(await clientKey(request))) return null;
  } catch {
    // Fail open: a limiter outage must not take checking offline.
    return null;
  }
  return jsonResponse({ detail: "Too many checks. Wait a minute and try again." }, 429);
}
