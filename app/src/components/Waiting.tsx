import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import "./Waiting.css";

export function Waiting({ image, started, stop }: { image: boolean; started: number; stop: () => void }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [started]);
  return (
    <div className="waiting">
      <h1>Checking your {image ? "screenshot" : "text"}…</h1>
      <p role="status">We’re checking factual claims against web sources. A longer post may take more time.</p>
      <p className="timer">
        <Search size={18} /> {seconds} seconds elapsed
      </p>
      <button type="button" className="secondary" onClick={stop}>
        Stop waiting
      </button>
      <small>Your draft will stay here. Processing may continue on the server.</small>
    </div>
  );
}
