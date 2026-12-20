// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { examples } from "../examples";
import { VerdictFlood } from "./VerdictFlood";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["VERIFIED", "✅"],
  ["MOSTLY_TRUE", "✅"],
  ["FALSE", "🐂💩"],
  ["UNVERIFIED", "🤷"],
] as const)("plays the %s effect once per result and clears it", (tier, icons) => {
  const report = { ...examples[0], overall_tier: tier };
  const page = render(<VerdictFlood report={report} />);
  act(() => vi.advanceTimersByTime(32));
  const flood = page.container.querySelector(".verdict-flood");
  expect(flood?.getAttribute("aria-hidden")).toBe("true");
  expect(flood?.classList.contains(tier)).toBe(true);
  expect(new Set(flood?.textContent)).toEqual(new Set(icons));
  act(() => vi.advanceTimersByTime(2700));
  expect(page.container.firstChild).toBeNull();
  page.rerender(<VerdictFlood />);
  page.rerender(<VerdictFlood report={report} />);
  act(() => vi.advanceTimersByTime(32));
  expect(page.container.firstChild).toBeNull();
});

it("does not animate reduced motion, empty, interrupted or mixed reports", () => {
  const sample = examples[0];
  const page = render(<VerdictFlood report={examples[2]} />);
  act(() => vi.advanceTimersByTime(32));
  expect(page.container.firstChild).toBeNull();
  page.rerender(<VerdictFlood report={{ ...sample, claims: [] }} />);
  act(() => vi.advanceTimersByTime(32));
  expect(page.container.firstChild).toBeNull();
  page.rerender(
    <VerdictFlood
      report={{
        ...sample,
        overall_tier: "UNVERIFIED",
        claims: [{ ...sample.claims[0], tier: "UNVERIFIED", outcome: "search_unavailable" }],
      }}
    />,
  );
  act(() => vi.advanceTimersByTime(32));
  expect(page.container.firstChild).toBeNull();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  page.rerender(<VerdictFlood report={sample} />);
  act(() => vi.advanceTimersByTime(32));
  expect(page.container.firstChild).toBeNull();
});
