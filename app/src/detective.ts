import { MathUtils } from "three";
import { type CastView, createStudio } from "./studio";

const canvas = document.querySelector("canvas")!;
const video = document.querySelector("video")!;
const status = document.querySelector("p")!;

async function preview() {
  const controller = new AbortController();
  const studio = await createStudio(canvas, controller.signal);
  const { cast, renderer } = studio;
  let portrait = false;
  let team = true;
  let selection: CastView = "team";
  const main = document.querySelector("main")!;
  const download = document.querySelector("a")!;
  const buttons = document.querySelectorAll<HTMLButtonElement>("[data-view]");
  function select(view: CastView) {
    selection = view;
    team = view === "team";
    main.classList.toggle("team", team);
    portrait = false;
    pitch = 0.162;
    cast.rotation.y = 0;
    video.style.transform = "";
    zoom.textContent = "Close-up";
    for (const button of Array.from(buttons)) button.setAttribute("aria-pressed", String(button.dataset.view === view));
    studio.select(view);
    if (!team) download.href = `/media/${view}.glb`;
    resize();
  }
  let pitch = 0.162;
  function orbit() {
    studio.orbit(pitch, portrait, team);
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    const side = selection === "reporter" ? -1 : 1;
    const travel = (h * 16) / 9 - w;
    const offset = team || selection === "detective" || travel <= 0 ? 0 : side * Math.min(0.5, (0.4 * h) / travel);
    video.style.objectPosition = `${50 + 100 * offset}% center`;
    studio.resize(portrait);
    orbit();
  }
  new ResizeObserver(resize).observe(canvas);
  const zoom = document.querySelector("#zoom")!;
  zoom.addEventListener("click", () => {
    portrait = !portrait;
    video.style.transform = portrait ? "scale(1.82)" : "";
    zoom.textContent = portrait ? "Full figure" : "Close-up";
    resize();
  });
  for (const button of Array.from(buttons)) button.onclick = () => select(button.dataset.view as CastView);
  select("team");
  let last = 0,
    lastY = 0;
  canvas.onpointerdown = e => {
    canvas.setPointerCapture(e.pointerId);
    last = e.clientX;
    lastY = e.clientY;
  };
  canvas.onpointermove = e => {
    if (canvas.hasPointerCapture(e.pointerId)) {
      cast.rotation.y += (e.clientX - last) * 0.012;
      pitch = MathUtils.clamp(pitch + (e.clientY - lastY) * 0.007, -0.42, 1.12);
      last = e.clientX;
      lastY = e.clientY;
      orbit();
    }
  };
  canvas.onkeydown = e => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      pitch = MathUtils.clamp(pitch + (e.key === "ArrowUp" ? 0.13 : -0.13), -0.42, 1.12);
      orbit();
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      cast.rotation.y += e.key === "ArrowLeft" ? -0.15 : 0.15;
      orbit();
    }
  };
  document.querySelector("#reset")!.addEventListener("click", () => {
    cast.rotation.y = 0;
    pitch = 0.162;
    orbit();
  });
  let clip: 1 | 2 | 3 = 1;
  let elapsed = 0;
  let started = 0;
  let lastFrame = -Infinity;
  function animate(now: number) {
    // Match the clip's 24 fps, including on high refresh rate displays.
    const clock = video.paused ? (elapsed + now - started) / 1000 : video.currentTime;
    const frame = Math.floor(clock * 24);
    if (frame === lastFrame) return;
    lastFrame = frame;
    const t = (frame / 24) % 10;
    studio.pose(t, clip);
  }
  let playing = false;
  function play(active: boolean) {
    if (playing === active) return;
    playing = active;

    if (active) {
      started = performance.now();
      void video.play().catch(() => {
        status.textContent = "Reference playback unavailable. Drag the model to turn it.";
      });
      renderer.setAnimationLoop(animate);
    } else {
      elapsed += performance.now() - started;
      video.pause();
      renderer.setAnimationLoop(null);
    }
  }
  const choices = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-clip]"));
  for (const choice of choices)
    choice.onclick = () => {
      const resume = playing;
      play(false);
      clip = Number(choice.dataset.clip) as 1 | 2 | 3;
      for (const item of choices) item.setAttribute("aria-pressed", String(item === choice));
      // The source files put the celebration first and idle last.
      video.src = `/media/${4 - clip}.mp4#t=0.01`;
      elapsed = 0;
      lastFrame = -Infinity;
      studio.pose(0, clip);
      play(resume);
    };

  status.textContent = "Drag sideways to rotate or vertically to tilt. Arrow keys work too.";
  animate(0);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  reduced.addEventListener("change", () => play(!reduced.matches));
  play(!reduced.matches);
}
preview().catch(() => {
  status.textContent = "Unable to load the model. Try a browser with WebGL 2 enabled or download the GLB.";
});
