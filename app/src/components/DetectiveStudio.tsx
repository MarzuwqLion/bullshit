import { useEffect, useRef, useState } from "react";
import type { Studio } from "../studio";
import type { Screen } from "../useCheck";

const motionQuery = "(prefers-reduced-motion: reduce)";
const clips = { draft: 1, checking: 2, report: 3 } as const;

export function DetectiveStudio({ screen }: { screen: Screen }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const clip = clips[screen];
  const poster = `/media/${["", "detectives", "investigating", "success"][clip]}.jpg`;
  const [studio, setStudio] = useState<Studio>();
  const [fallback, setFallback] = useState(() => !window.WebGL2RenderingContext);
  const [reduced, setReduced] = useState(() => window.matchMedia(motionQuery).matches);

  const elapsed = useRef(0);
  useEffect(() => {
    const preference = window.matchMedia(motionQuery);
    const update = () => setReduced(preference.matches);
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (fallback || !element) return;
    const controller = new AbortController();
    let instance: Studio | undefined;
    let observer: ResizeObserver | undefined;
    const fail = () => {
      if (!controller.signal.aborted) setFallback(true);
    };
    element.addEventListener("webglcontextlost", fail);
    async function load(target: HTMLCanvasElement) {
      const { createStudio } = await import("../studio");
      if (controller.signal.aborted) return;
      instance = await createStudio(target, controller.signal);
      if (controller.signal.aborted) {
        instance.dispose();
        return;
      }
      instance.resize();
      observer = new ResizeObserver(() => instance?.resize());
      observer.observe(target);
      setStudio(instance);
    }
    void load(element).catch(fail);
    return () => {
      controller.abort();
      element.removeEventListener("webglcontextlost", fail);
      observer?.disconnect();
      instance?.dispose();
    };
  }, [fallback]);

  // A new screen starts a new take, but the same models and WebGL context persist.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset once per screen transition.
  useEffect(() => {
    elapsed.current = 0;
  }, [screen]);

  useEffect(() => {
    if (fallback || !studio) return;
    const render = () => {
      const time = elapsed.current / 1000;
      // Show the completed gesture immediately when motion is disabled.
      studio.pose(clip === 3 ? (reduced && time === 0 ? 3 : time) : time % 10, clip);
    };
    render();
    if (reduced || (clip === 3 && elapsed.current >= 10000)) return;
    let previous = performance.now();
    let lastFrame = -1;
    function animate(now: number) {
      elapsed.current += Math.max(0, now - previous);
      previous = now;
      if (screen === "report" && elapsed.current >= 10000) {
        elapsed.current = 10000;
        render();
        studio?.renderer.setAnimationLoop(null);

        return;
      }
      const frame = Math.floor((elapsed.current * 24) / 1000);
      if (frame !== lastFrame) {
        render();
        lastFrame = frame;
      }
    }
    const visibility = () => {
      previous = performance.now();
      studio.renderer.setAnimationLoop(document.hidden || (clip === 3 && elapsed.current >= 10000) ? null : animate);
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      studio.renderer.setAnimationLoop(null);
    };
  }, [studio, screen, clip, reduced, fallback]);

  return (
    <div className="studio" data-animation={clip}>
      {fallback ? (
        <img alt="" src={poster} />
      ) : (
        <canvas tabIndex={-1} aria-hidden="true" ref={canvas} style={{ backgroundImage: `url(${poster})` }} />
      )}
    </div>
  );
}
