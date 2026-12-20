// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DetectiveStudio } from "./DetectiveStudio";

const load = vi.hoisted(() => vi.fn());
vi.mock("../studio", () => ({ createStudio: load }));

beforeEach(() => {
  load.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("autoplays each screen in one scene and stops after one report cycle", async () => {
  const setAnimationLoop = vi.fn<(frame: ((now: number) => void) | null) => void>();
  const studio = { renderer: { setAnimationLoop }, pose: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
  load.mockResolvedValue(studio);
  const page = render(<DetectiveStudio screen="draft" />);
  await waitFor(() => expect(studio.pose).toHaveBeenCalledWith(0, 1));
  expect(setAnimationLoop).toHaveBeenLastCalledWith(expect.any(Function));
  expect(page.queryByRole("button")).toBeNull();
  page.rerender(<DetectiveStudio screen="checking" />);
  expect(studio.pose).toHaveBeenLastCalledWith(0, 2);
  act(() => setAnimationLoop.mock.lastCall![0]!(performance.now() + 11000));
  expect(setAnimationLoop).toHaveBeenLastCalledWith(expect.any(Function));
  page.rerender(<DetectiveStudio screen="report" />);
  expect(studio.pose).toHaveBeenLastCalledWith(0, 3);
  act(() => setAnimationLoop.mock.lastCall![0]!(performance.now() + 11000));
  expect(studio.pose).toHaveBeenLastCalledWith(10, 3);
  expect(setAnimationLoop).toHaveBeenLastCalledWith(null);
  expect(load).toHaveBeenCalledTimes(1);
  expect(page.container.querySelector("video")).toBeNull();
  page.unmount();
  expect(studio.dispose).toHaveBeenCalledOnce();
});

it("falls back to the screen's still pose on a loading failure", async () => {
  load.mockRejectedValue(new Error("Failed to load character"));
  const page = render(<DetectiveStudio screen="checking" />);
  await waitFor(() => expect(page.container.querySelector("img")?.src).toContain("/media/investigating.jpg"));
  expect(page.container.querySelector("video")).toBeNull();
  page.rerender(<DetectiveStudio screen="report" />);
  expect(page.container.querySelector("img")?.src).toContain("/media/success.jpg");
  expect(page.queryByRole("button")).toBeNull();
});
it("shows the final gesture without starting playback under reduced motion", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const studio = { renderer: { setAnimationLoop: vi.fn() }, pose: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
  load.mockResolvedValue(studio);
  render(<DetectiveStudio screen="report" />);
  await waitFor(() => expect(studio.pose).toHaveBeenCalledWith(3, 3));
  expect(studio.renderer.setAnimationLoop).not.toHaveBeenCalled();
});
