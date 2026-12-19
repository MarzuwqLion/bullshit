import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onRequestPost as postImage } from "../api/verify/image";
import { onRequestPost as postText } from "../api/verify/text";
import { resolveConfig } from "./config";
import type { RateLimiterService } from "./rateLimit";

const address = "203.0.113.7";

function post(image: boolean, limiter?: RateLimiterService) {
  const form = new FormData();
  form.set("mode", "experimental");
  const request = new Request("https://local.test/api/verify", {
    method: "POST",
    headers: { "CF-Connecting-IP": address },
    body: image ? form : JSON.stringify({ text: "", mode: "experimental" }),
  });
  const handler = image ? postImage : postText;
  return handler({ request, env: { RATE_LIMITER: limiter } } as Parameters<typeof handler>[0]);
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected fetch"))));
afterEach(() => vi.unstubAllGlobals());

describe("Paid route rate limiting", () => {
  it.each([false, true])("rejects limited clients before parsing or provider calls (image=%s)", async image => {
    const limit = vi.fn<RateLimiterService["limit"]>(async () => false);
    const response = await post(image, { limit });
    expect(response.status).toBe(429);
    expect(fetch).not.toHaveBeenCalled();
    const [key] = limit.mock.calls[0];
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain(address);
  });

  it.each([
    ["allowed", async () => true],
    ["unbound", undefined],
    ["failing", async () => Promise.reject(new Error("limiter down"))],
  ] as const)("lets %s requests through to validation", async (_, limit) => {
    const response = await post(false, limit && { limit });
    expect(response.status).toBe(400);
  });

  it("reserves one pipeline subrequest only when the limiter is bound", () => {
    expect(resolveConfig({}).reservedSubrequests).toBe(0);
    expect(resolveConfig({ RATE_LIMITER: { limit: async () => true } }).reservedSubrequests).toBe(1);
  });
});
