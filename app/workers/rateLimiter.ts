import { WorkerEntrypoint } from "cloudflare:workers";

interface Env {
  VERIFY_LIMIT: RateLimit;
}

// Bound to Pages as RATE_LIMITER (see functions/_lib/rateLimit.ts). It has no public route.
export default class VerifyRateLimiter extends WorkerEntrypoint<Env> {
  async limit(key: string): Promise<boolean> {
    const { success } = await this.env.VERIFY_LIMIT.limit({ key });
    return success;
  }
}
