import { type CSSProperties, useEffect, useRef, useState } from "react";
import { interrupted } from "../findings";
import type { VerdictTier, VerificationReport } from "../types";
import "./VerdictFlood.css";

const reactions: Partial<Record<VerdictTier, string>> = {
  VERIFIED: "✅",
  MOSTLY_TRUE: "✅",
  UNVERIFIED: "🤷",
  FALSE: "🐂💩",
};

// Stagger a loose grid so that the wave fills narrow and wide displays evenly.
function particles(symbols: string) {
  const glyphs = Array.from(symbols);
  const size = Math.max(50, Math.sqrt((window.innerWidth * window.innerHeight) / 130));
  const columns = Math.ceil(window.innerWidth / size);
  const rows = Math.ceil(window.innerHeight / size);
  return Array.from({ length: columns * rows }, (_, i) => {
    const x = ((i % columns) + 0.17 + Math.random() * 0.66) / columns;
    const y = (Math.floor(i / columns) + 0.17 + Math.random() * 0.66) / rows;
    const depth = Math.random();
    const tilt = (Math.random() - 0.5) * 54;
    const style = {
      left: `${100 * x}%`,
      top: `${100 * y}%`,
      fontSize: `${size * (0.36 + depth * 0.61)}px`,
      animationDelay: `${(1 - y) * 470 + Math.abs(x - 0.5) * 280 + Math.random() * 260}ms`,
      animationDuration: `${1120 + depth * 500}ms`,
      "--tilt": `${tilt}deg`,
      "--drift": `${(x - 0.5) * 15 + Math.random() * 6 - 3}vw`,
      "--rise": `${12 + depth * 24}vh`,
    } as CSSProperties;
    return (
      <span key={`${x}-${y}`} style={style}>
        {glyphs[i % glyphs.length]}
      </span>
    );
  });
}

export function VerdictFlood({ report }: { report?: VerificationReport }) {
  const previous = useRef<string | undefined>(undefined);
  const [burst, setBurst] = useState<{ report: VerificationReport; items: ReturnType<typeof particles> }>();
  useEffect(() => {
    if (!report || report.report_id === previous.current) return;
    const symbols = reactions[report.overall_tier];
    if (!symbols || !report.claims.length || report.claims.every(interrupted)) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches) return;
    const clear = () => setBurst(undefined);
    let timer: number | undefined;
    const start = requestAnimationFrame(() => {
      previous.current = report.report_id;
      setBurst({ report, items: particles(symbols) });
      timer = window.setTimeout(clear, 2600);
    });
    reduced.addEventListener("change", clear);
    return () => {
      cancelAnimationFrame(start);
      clearTimeout(timer);
      reduced.removeEventListener("change", clear);
      clear();
    };
  }, [report]);
  if (!burst || burst.report !== report) return null;
  return (
    <div className={`verdict-flood ${report.overall_tier}`} aria-hidden="true">
      {burst.items}
    </div>
  );
}
