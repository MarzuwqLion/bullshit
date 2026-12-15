import React, { useEffect, useRef } from "react";

export type BackgroundClip = 1 | 2 | 3;

interface ClipMedia {
  desktop: string;
  mobile?: string;
}

const CLIP_MEDIA: Record<BackgroundClip, ClipMedia> = {
  1: { desktop: "/media/1.mp4" },
  2: { desktop: "/media/2.mp4" },
  3: { desktop: "/media/3.mp4" },
};

const CLIPS: BackgroundClip[] = [1, 2, 3];

interface BackgroundVideoProps {
  clip: BackgroundClip;
}

export const BackgroundVideo: React.FC<BackgroundVideoProps> = ({ clip: activeClip }) => {
  const videoRefs = useRef<Record<BackgroundClip, HTMLVideoElement | null>>({
    1: null,
    2: null,
    3: null,
  });

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    for (const clip of CLIPS) {
      const el = videoRefs.current[clip];
      if (!el) continue;

      if (prefersReducedMotion) {
        el.pause();
        continue;
      }

      if (clip === activeClip) {
        const playPromise = el.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {
            // Autoplay fallback if browser blocks playback
          });
        }
      } else {
        el.pause();
      }
    }
  }, [activeClip]);

  const nextExpectedClip: BackgroundClip = activeClip === 1 ? 2 : activeClip === 2 ? 3 : 1;

  return (
    <div className="character-stage-frame" aria-hidden="true">
      {CLIPS.map((clip) => {
        const isActive = clip === activeClip;
        const shouldPreload = isActive || clip === nextExpectedClip;
        return (
          <video
            key={clip}
            ref={(el) => {
              videoRefs.current[clip] = el;
            }}
            className={`stage-video-el ${isActive ? "is-active" : ""}`}
            src={CLIP_MEDIA[clip].desktop}
            autoPlay={isActive}
            loop
            muted
            playsInline
            preload={shouldPreload ? "auto" : "metadata"}
          />
        );
      })}
    </div>
  );
};
