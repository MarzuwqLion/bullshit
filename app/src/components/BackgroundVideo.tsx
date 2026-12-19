import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function BackgroundVideo({ clip }: { clip: 1 | 2 | 3 }) {
  const video = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setPaused(motion.matches);
    motion.addEventListener("change", update);
    return () => motion.removeEventListener("change", update);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new clip remounts the <video>, so playback must restart.
  useEffect(() => {
    setEnded(false);
    const el = video.current;
    if (!el) return;
    let active = true;
    if (paused) el.pause();
    else
      void el.play().catch(() => {
        if (active) setPaused(true);
      });
    return () => {
      active = false;
      el.pause();
    };
  }, [clip, paused]);

  return (
    <div className="studio">
      <video
        key={clip}
        ref={video}
        src={`/media/${clip}.mp4#t=0.01`}
        muted
        playsInline
        aria-hidden="true"
        tabIndex={-1}
        loop={clip !== 3}
        onEnded={() => setEnded(true)}
      />
      <button
        type="button"
        className="motion"
        aria-label={paused || ended ? "Play animation" : "Pause animation"}
        onClick={() => {
          if (!ended) setPaused(!paused);
          else
            void video.current
              ?.play()
              .then(() => setEnded(false))
              .catch(() => setPaused(true));
        }}
      >
        {paused || ended ? <Play size={15} /> : <Pause size={15} />}
      </button>
    </div>
  );
}
