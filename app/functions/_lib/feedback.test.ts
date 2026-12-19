import { expect, it, vi } from "vitest";
import { onRequestPost } from "../api/feedback";

it("only accepts fixed labels for feedback and never logs unexpected data", async () => {
  const log = vi.spyOn(console, "info").mockImplementation(vi.fn());
  function post(body: object) {
    const request = new Request("https://example.org/api/feedback", { method: "POST", body: JSON.stringify(body) });
    return onRequestPost({ request } as Parameters<typeof onRequestPost>[0]);
  }
  const labels = { issue: "irrelevant", tier: "FALSE", source_stance: "refutes", outcome: "assessed" };
  try {
    expect((await post({ ...labels, text: "private" })).status).toBe(400);
    expect((await post({ ...labels, issue: "private" })).status).toBe(400);
    expect(log).not.toHaveBeenCalled();
    expect(await (await post(labels)).json()).toEqual({ received: true });
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({ event: "finding_feedback", ...labels });
  } finally {
    log.mockRestore();
  }
});
