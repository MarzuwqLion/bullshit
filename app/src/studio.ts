import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { type Clip, choreography } from "./choreography";

export const roles = ["reporter", "detective", "analyst"] as const;
export type CastView = "team" | (typeof roles)[number];

export async function createStudio(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const loader = new GLTFLoader();
  const figures = await Promise.all(
    roles.map(async role => {
      const url = `/media/${role}.glb`;
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error("Character unavailable");
      return (await loader.parseAsync(await response.arrayBuffer(), "/media/")).scene;
    }),
  );
  signal.throwIfAborted();
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.setClearColor(0xfbfbfb);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.VSMShadowMap;
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
  const center = 0.835;
  camera.position.set(0, center + 0.98, 6);
  camera.lookAt(0, center, 0);
  const light = new T.DirectionalLight(0xfff7ee, 2.15);
  light.position.set(4, 6, 5);
  light.castShadow = true;
  Object.assign(light.shadow.camera, { left: -2, right: 2, top: 2.6, far: 12, bottom: -1 });
  light.shadow.mapSize.set(512, 512);
  light.shadow.normalBias = 0.005;
  light.shadow.bias = -0.0002;
  light.shadow.radius = 5;
  const rim = new T.DirectionalLight(0xfff4de, 1.75);
  rim.position.set(-2, 3, -3);
  scene.add(light, rim, new T.HemisphereLight(0xfffaff, 0xf4e7dd, 1.65));
  const floor = new T.Mesh(
    new T.CylinderGeometry(1.82, 1.82, 0.1, 80),
    new T.MeshStandardMaterial({ color: 0xb1c3cb }),
  );
  floor.position.y = -0.05;
  floor.scale.set(0.91, 1, 0.54);
  floor.receiveShadow = true;
  scene.add(floor);
  const cast = new T.Group();
  scene.add(cast);
  const actors = roles.map((role, i) => {
    const figure = figures[i];
    figure.traverse(part => {
      part.castShadow = true;
      part.receiveShadow = true;
    });
    figure.getObjectByName("Hat")?.traverse(part => {
      part.receiveShadow = false;
    });
    cast.add(figure);
    const head = figure.getObjectByName("Head")!;
    const torso = figure.getObjectByName("Torso")!;
    const eyes = [-1, 1].map(side => figure.getObjectByName(`Eye${side}`)!);
    const gaze = [-1, 1].map(side => figure.getObjectByName(`Gaze${side}`)!);
    return {
      role,
      figure,
      head,
      torso,
      eyes,
      eyeHeights: eyes.map(eye => eye.scale.y),
      gaze,
      rest: gaze.map(node => node.position.clone()),
      start: head.quaternion.clone(),
      height: torso.position.y,
    };
  });
  const model = actors[1].figure;
  const pencil = actors[0].figure.getObjectByName("Pencil")!;
  const writingArm = actors[0].figure.getObjectByName("Arm-1")!;
  // Soft contact at the shoes anchors the figure as it turns.
  const patch = document.createElement("canvas");
  patch.width = patch.height = 128;
  const ctx = patch.getContext("2d")!;
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "rgba(36,24,18,0.6)");
  gradient.addColorStop(1, "rgba(36,24,18,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const contact = new T.MeshBasicMaterial({ map: new T.CanvasTexture(patch), transparent: true, depthWrite: false });
  for (const actor of actors)
    for (const sign of [-1, 1]) {
      const shade = new T.Mesh(new T.PlaneGeometry(0.48, 0.58), contact);
      shade.rotation.x = -Math.PI / 2;
      shade.position.set(sign * (actor.role === "detective" ? 0.17 : 0.1), 0.002, 0.055);
      actor.figure.add(shade);
    }

  const arm = model.getObjectByName("Arm1")!;
  const draw = () => renderer.render(scene, camera);
  function select(view: CastView) {
    for (const [i, actor] of actors.entries()) {
      actor.figure.visible = view === "team" || view === actor.role;
      actor.figure.position.set(view === "team" ? (i - 1) * 0.88 : 0, 0, view === "team" && i !== 1 ? -0.32 : 0);
    }
  }
  function resize(portrait = false) {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    const extent = portrait ? 0.6 : 1.13;
    const x = (extent * w) / h;
    Object.assign(camera, { left: -x, right: x, top: extent, bottom: -extent });
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    draw();
  }
  function orbit(pitch: number, portrait: boolean, team: boolean) {
    const target = portrait ? 1.41 : center;
    camera.position.set(0, target + 6 * Math.sin(pitch), 6 * Math.cos(pitch));
    camera.lookAt(0, target, 0);
    camera.zoom = team ? 1 / (1 + 0.21 * Math.max(0, Math.sin(pitch) - 0.25)) : 1;
    camera.updateProjectionMatrix();
    floor.visible = pitch >= 0;
    draw();
  }
  // Angles and timing follow the glances and brief lift in the 10-second reference.
  const elbow = model.getObjectByName("Elbow")!;
  const wrist = model.getObjectByName("WristTurn")!;
  const perform = choreography(figures);
  function pose(t: number, clip: Clip = 1) {
    const checking = clip === 2;
    const phase = (Math.PI * t) / 5;
    const ramp = (a: number, b: number) => T.MathUtils.smootherstep(t, a, b);
    const turn = (lead: number) =>
      ramp(1.13 - lead, 2.14 - lead) -
      ramp(5.12 - lead, 6.23 - lead) +
      ramp(8.02 - lead, 9.04 - lead) -
      ramp(9.24 - lead, 10 - lead);
    const lift = checking ? 0.88 + 0.12 * Math.sin(phase * 3) : ramp(4.34, 4.98) - ramp(5.17, 5.94);
    const notes = checking ? 0.9 + 0.1 * Math.cos(phase * 4) : 0;
    pencil.rotation.z = notes * 0.1 * Math.sin(phase * 24);
    writingArm.rotation.z = notes * (0.02 * Math.sin(phase * 12) + 0.025);
    const glance = turn(0.16);
    const facing = turn(0);
    for (const [i, actor] of actors.entries()) {
      const { head, torso, eyes, gaze, rest, height, start } = actor;
      head.quaternion.copy(start);
      if (actor.role === "detective") {
        head.rotateY(-0.22 * facing + 0.025 * Math.sin(phase * 3));
        head.rotateZ(-0.045 * facing + 0.018 * Math.sin(phase * 2));
        head.rotateX((checking ? 0.26 : 0.045) * lift + 0.019 * Math.sin(phase * 3));
        torso.position.y = height + 0.004 * Math.sin(phase * 2);
        arm.rotation.x = -0.12 * lift;
        arm.rotation.z = 0.05 * lift;
        elbow.rotation.x = -0.71 * lift;
        elbow.rotation.z = -0.25 * lift;
        wrist.rotation.z = -0.73 * lift;
        wrist.rotation.y = -0.12 * lift;
      } else {
        const direction = i === 0 ? 1 : -1;
        const look = turn(i === 0 ? -0.22 : 0.24);
        head.rotateY((i === 0 ? -0.25 : -0.32) * look + 0.035 * Math.sin(phase * 2));
        head.rotateX(0.035 * Math.sin(phase * 3) + (checking ? 0.2 : 0.08) * lift + (i === 0 ? 0.26 * notes : 0));
        head.rotateZ(direction * 0.04 * Math.sin(phase * 2));
        torso.position.y = height + 0.003 * Math.sin(phase * 2 + i);
      }
      const blink = Math.max(
        ...[1.34, 4.21, 5.6, 8.39].map(
          at =>
            1 -
            T.MathUtils.smoothstep(
              Math.abs(t - at + (actor.role === "reporter" ? 0.46 : actor.role === "analyst" ? -0.32 : 0)),
              0.018,
              0.115,
            ),
        ),
      );
      for (const [i, eye] of eyes.entries()) {
        eye.scale.y = actor.eyeHeights[i] * (1 - 0.96 * blink);
        gaze[i].position.copy(rest[i]);
        gaze[i].position.x -= (actor.role === "analyst" ? -0.0065 : 0.0065) * glance;
        gaze[i].position.y -= 0.003 * lift + (actor.role === "reporter" ? 0.006 * notes : 0);
      }
    }
    perform(t, clip);
    draw();
  }

  function dispose() {
    renderer.setAnimationLoop(null);
    scene.traverse(part => {
      if (!(part instanceof T.Mesh)) return;
      part.geometry.dispose();
      const materials = Array.isArray(part.material) ? part.material : [part.material];
      for (const material of materials) {
        material.map?.dispose();
        material.dispose();
      }
    });

    light.shadow.dispose();
    renderer.dispose();
  }
  select("team");
  return { renderer, cast, select, resize, orbit, pose, dispose };
}
export type Studio = Awaited<ReturnType<typeof createStudio>>;
