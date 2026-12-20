import * as T from "three";

export type Clip = 1 | 2 | 3;
// Coordinates match the tailor's measurements in scripts/detective.py.
const point = (x: number, y: number, z: number) => new T.Vector3(x, -y, z);
const up = new T.Vector3(0, 1, 0);
function frame(parent: T.Object3D, origin: number) {
  const root = new T.Group();
  root.position.y = origin / 330;
  root.scale.setScalar(1 / 330);
  parent.add(root);
  return root;
}
function shape(parent: T.Object3D, geometry: T.BufferGeometry, color: number) {
  const mesh = new T.Mesh(geometry, new T.MeshStandardMaterial({ color }));
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}
function oval(parent: T.Object3D, color: number, x: number, y: number, z: number) {
  const mesh = shape(parent, new T.SphereGeometry(1, 16, 12), color);
  mesh.scale.set(x, y, z);
  return mesh;
}
function segment(parent: T.Object3D, color: number, start: number, end: number) {
  const mesh = shape(parent, new T.CylinderGeometry(end, start, 1, 20), color);
  const axis = new T.Vector3();
  return (a: T.Vector3, b: T.Vector3) => {
    axis.subVectors(b, a);
    mesh.position.lerpVectors(a, b, 0.5);
    mesh.scale.y = axis.length();
    mesh.quaternion.setFromUnitVectors(up, axis.normalize());
  };
}
const fabrics = {
  reporter: [0x976a4c, 0xa57757, 0xbb805b],
  detective: [0xc6ae88, 0xcfb68b, 0x97634c],
  analyst: [0x353b49, 0x414858, 0xecc09a],
};
function sleeve(torso: T.Object3D, role: keyof typeof fabrics, side: number) {
  const original = torso.getObjectByName(`Arm${side}`)!;
  const root = frame(torso, 386);
  const [coat, trim, skin] = fabrics[role];
  const shoulder = original.position
    .clone()
    .multiplyScalar(330)
    .sub(point(0, -386, 0));
  const upper = segment(root, coat, 24, 22);
  const lower = segment(root, coat, 22, 20);
  const cuff = segment(root, trim, 23, 23);
  oval(root, coat, 24, 24, 24).position.copy(shoulder);
  const fold = oval(root, coat, 22, 22, 22);
  const stud = oval(root, 0x926e41, 4, 4, 4);
  const hand = new T.Group();
  root.add(hand);
  oval(hand, skin, 16, 18, 14);
  const thumb = oval(hand, skin, 7, 13, 7);
  thumb.position.set(-side * 12, 7, 9);
  thumb.rotation.z = side * 0.36;
  const fingers: T.Mesh[] = [];
  for (let j = 0; j < 4; j++) {
    const finger = oval(hand, skin, 11, 4.5, 6);
    fingers.push(finger);
    finger.position.set(2 * side, 10 - 6 * j, 11);
  }
  const wrist = new T.Vector3();
  return {
    hand,
    thumb,
    fingers,
    show(active: boolean) {
      original.visible = !active;
      root.visible = active;
    },
    move(elbow: T.Vector3, grip: T.Vector3) {
      wrist.copy(elbow).sub(grip).setLength(15).add(grip);
      upper(shoulder, elbow);
      fold.position.copy(elbow);
      lower(elbow, wrist);
      cuff(elbow.clone().lerp(wrist, 0.7), elbow.clone().lerp(wrist, 0.91));
      stud.position.lerpVectors(elbow, wrist, 0.8);
      stud.position.z += 21;
      hand.position.copy(grip);
    },
  };
}
function magnifier(hand: T.Group) {
  const glass = new T.Group();
  hand.add(glass);
  segment(glass, 0x463329, 5, 5)(point(0, 19, 0), point(0, -35, 0));
  segment(glass, 0xb68a4a, 6, 6)(point(0, -21, 0), point(0, -34, 0));
  const rim = shape(glass, new T.TorusGeometry(30, 3, 10, 40), 0x626d74);
  rim.position.y = 64;
  const lens = oval(glass, 0x97d9ef, 29, 29, 3);
  lens.position.y = 64;
  lens.castShadow = false;
  Object.assign(lens.material, { transparent: true, opacity: 0.32, depthWrite: false });
  return glass;
}

function legs(figure: T.Object3D, kneel: boolean) {
  const original = figure.getObjectByName("Legs_geometry")!;
  const root = frame(figure, 665);
  const pants = kneel ? 0x2e3038 : 0x50392c;
  const boot = kneel ? 0x282830 : 0x734932;
  const bends = [-1, 1].map(side => {
    const front = side === 1;
    const knee = kneel ? (front ? point(76, 536, 89) : point(-44, 640, 15)) : point(side * 12, 551, side * 19);
    const ankle = kneel
      ? front
        ? point(75, 625, 91)
        : point(-61, 625, -85)
      : front
        ? point(-30, 607, 50)
        : point(12, 625, 0);
    const thigh = segment(root, pants, 25, 22);
    const joint = oval(root, pants, 22, 22, 22);
    const shin = segment(root, pants, 22, 17);
    const shaft = segment(root, boot, 18, 17);
    const shoe = new T.Group();
    root.add(shoe);
    oval(shoe, boot, 19, 18, 37).position.set(0, -22, 15);
    oval(shoe, kneel ? 0x202126 : 0x493124, 20, 6, 39).position.set(0, -34, 15);
    const hip = point(side * 32, kneel ? 561 : 462, 0);
    return (amount: number) => {
      const bend = point(side * 26, 551, 0).lerp(knee, amount);
      const foot = point(side * 26, 625, 0).lerp(ankle, amount);
      if (!kneel && front) {
        foot.z += 34 * Math.sin(amount * Math.PI);
        foot.y += 12 * Math.sin(amount * Math.PI);
      }
      thigh(hip, bend);
      joint.position.copy(bend);
      shin(bend, foot);
      shaft(foot.clone().lerp(bend, 0.26), foot.clone().add(point(0, 19, 0)));
      shoe.position.copy(foot);
      shoe.rotation.y = kneel && !front ? -1.85 : front && !kneel ? 0.34 - 1.14 * amount : 0.34;
      shoe.rotation.x = front && !kneel ? 0.32 * amount : 0;
    };
  });
  return (active: boolean, amount = 1) => {
    if (active) for (const bend of bends) bend(amount);
    original.visible = !active;
    root.visible = active;
  };
}

// Each translucent card lives in the actor's coordinate system so the
// character can turn in front of it or behind it in the inspection view.
function card(parent: T.Object3D, success = false) {
  const canvas = document.createElement("canvas");
  canvas.width = 192;
  canvas.height = 232;
  const pen = canvas.getContext("2d")!;
  pen.lineWidth = 6;
  pen.strokeStyle = success ? "#f5fff8" : "#78aec5";
  pen.fillStyle = success ? "#55da95ae" : "#c0e9fa92";
  pen.beginPath();
  pen.roundRect(5, 5, 182, 222, 12);
  pen.fill();
  pen.stroke();
  pen.fillStyle = success ? "#edfff3" : "#6491a7";
  for (const [y, w] of [
    [25, 96],
    [185, 140],
    [202, 80],
  ])
    pen.fillRect(22, y, w, 7);
  if (success) {
    pen.beginPath();
    pen.arc(96, 110, 56, 0, 2 * Math.PI);
    pen.stroke();
    pen.lineWidth = 14;
    pen.lineCap = "round";
    pen.lineJoin = "round";
    pen.beginPath();
    pen.moveTo(62, 108);
    pen.lineTo(87, 131);
    pen.lineTo(133, 82);
    pen.stroke();
  } else {
    pen.fillRect(23, 58, 60, 61);
    for (let i = 0; i < 4; i++) pen.fillRect(97, 60 + i * 17, 64 - i * 5, 6);
    pen.fillRect(23, 141, 132, 9);
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  const panel = new T.Mesh(
    new T.PlaneGeometry(104, 126),
    new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: T.DoubleSide }),
  );
  parent.add(panel);
  return panel;
}

export function choreography(figures: T.Group[]) {
  const [writer, lead, expert] = figures.map(figure => figure.getObjectByName("Torso")!);
  const crossed = legs(figures[0], false);
  const kneeling = legs(figures[2], true);
  const chin = sleeve(writer, "reporter", -1);
  const approval = sleeve(writer, "reporter", 1);
  const notebook = writer.getObjectByName("Book")!.clone();
  notebook.scale.multiplyScalar(330);
  chin.hand.add(notebook);
  notebook.position.set(-30, 12, 6);
  const pencil = writer.getObjectByName("Pencil")!.clone();
  pencil.scale.multiplyScalar(330);
  notebook.add(pencil);
  pencil.position.set(8, 43, -7);
  approval.thumb.position.set(-5, 22, 2);
  const brim = sleeve(lead, "detective", 1);
  const search = sleeve(lead, "detective", -1);
  const lens = magnifier(search.hand);
  const hat = lead.getObjectByName("Hat")!;
  const rest = hat.quaternion.clone();
  const adjust = sleeve(expert, "analyst", 1);
  const inspect = sleeve(expert, "analyst", -1);
  const small = magnifier(inspect.hand);
  const raised = magnifier(adjust.hand);
  const front = frame(lead, 386);
  const tick = card(front, true);
  const files = [card(frame(writer, 386)), card(front), card(front), card(frame(expert, 386))];
  const locations = [point(-178, 300, 78), point(-117, 387, 145), point(137, 344, 151), point(156, 332, 149)];
  return (t: number, clip: Clip) => {
    const phase = (Math.PI * t) / 5;
    const wave = Math.sin(phase * 3);
    const ramp = (a: number, b: number) => T.MathUtils.smootherstep(t, a, b);
    const idle = clip === 1,
      working = clip === 2,
      success = clip === 3;
    const cheer = success ? ramp(1.24, 2.08) : 0;
    const tip = working ? 1 : cheer;
    const scan = working ? 0.5 + 0.5 * wave : 0;
    const approvalPose = success ? ramp(1.35, 2.14) - ramp(5.2, 6.15) + ramp(7.45, 8.28) : 0;
    crossed(!working, idle ? 1 : ramp(7.57, 8.42));
    kneeling(working);
    writer.rotation.y = working ? -0.51 + 0.09 * wave : -0.12 * cheer;
    writer.rotation.z = idle || success ? 0.04 + 0.025 * wave : 0;
    writer.getObjectByName("Head")!.rotateX(idle ? 0.015 : working ? 0.16 : -0.08 * cheer);
    chin.show(idle || success);
    approval.show(success);
    notebook.visible = success;
    if (idle) chin.move(point(-81, 315, 44), point(-14, 229, 69));
    if (success) {
      chin.move(point(-97, 344, 38), point(-80, 364 + 4 * wave, 87));
      approval.move(point(99, 339, 22), point(33 + 86 * approvalPose, 340 - 62 * approvalPose + 4 * wave, 86));
      approval.hand.rotation.z = -0.18 * approvalPose;
      approval.thumb.scale.y = 10 + 8 * approvalPose;
    }
    brim.show(!idle);
    search.show(working);
    lead.rotation.x = working ? 0.13 + 0.055 * wave : 0;
    lead.rotation.y = working ? 0.17 + 0.18 * Math.sin(phase * 2) : 0;
    lead.getObjectByName("Head")!.rotateX(0.095 * tip + 0.08 * scan);
    hat.quaternion.copy(rest);
    hat.rotateX(0.12 * tip + 0.09 * scan + 0.14 * (ramp(1.84, 2.29) - ramp(2.29, 2.94)) * cheer);
    if (!idle) {
      // Target a point on the moving hat brim in the sleeve's local frame.
      const target = hat.localToWorld(new T.Vector3(74 / 330, 0, 42 / 330));
      brim.hand.parent!.worldToLocal(target);
      const arc = Math.sin(Math.PI * tip);
      const grip = point(65, 389, 30).lerp(target, tip);
      grip.x += 65 * arc;
      brim.move(point(110 + 27 * tip + 18 * arc, 338 - 106 * tip, 10 + 30 * tip), grip);
      brim.hand.rotation.z = 0.42 * tip;
    }
    if (working) {
      search.move(point(-97, 333, 44), point(-32 + 22 * wave, 306 - 30 * scan, 119));
      lens.rotation.z = -0.49 + 0.18 * Math.sin(phase * 2);
      lens.rotation.y = -0.15 * wave;
    }
    expert.position.y -= working ? 0.35 : 0;
    expert.rotation.x = working ? 0.15 : 0;
    expert.rotation.y = working ? 0.28 + 0.09 * wave : -0.32 * cheer;
    expert.getObjectByName("Head")!.rotateX(working ? 0.12 + 0.07 * wave : -0.06 * cheer);
    adjust.show(!idle);
    inspect.show(!idle);
    inspect.hand.rotation.z = 0;
    inspect.hand.rotation.x = 0;
    for (const [j, finger] of inspect.fingers.entries()) {
      finger.position.x = -2 - 18 * cheer;
      finger.position.z = 11 - 9 * cheer;
      finger.scale.x = 11 + (6 - j) * cheer;
      finger.rotation.z = (j - 1) * 0.09 * cheer;
    }
    small.visible = working;
    raised.visible = success && cheer > 0;
    raised.scale.setScalar(cheer);
    if (working) {
      const touch = 0.5 + 0.5 * Math.cos(phase * 4);
      adjust.move(point(109, 294, 36), point(77 - 10 * touch, 252 - 82 * touch, 92));
      inspect.move(point(-73, 340, 62), point(24, 350 - 24 * scan, 135));
      small.rotation.z = -0.52 + 0.14 * wave;
    } else if (success) {
      adjust.move(
        point(91 + 17 * cheer, 337, 24),
        point(62 + 99 * cheer, 391 - 92 * cheer + 5 * wave, 29 + 55 * cheer),
      );
      raised.rotation.z = -0.13 * wave;
      inspect.move(
        point(-91 - 14 * cheer, 342, 24),
        point(-62 - 74 * cheer, 391 - 62 * cheer + 5 * wave, 29 + 49 * cheer),
      );
      inspect.hand.rotation.z = -0.3 * cheer;
      inspect.hand.rotation.x = -1.15 * cheer;
    }
    tick.visible = cheer > 0;
    tick.scale.setScalar(cheer * (1.22 + 0.055 * wave));
    tick.position.copy(point(67, 368 + 6 * wave, 143));
    for (const [i, panel] of files.entries()) {
      panel.visible = working;
      if (!working) continue;
      panel.position.copy(locations[i]);
      panel.position.y += 9 * Math.sin(phase * 2 + i);
      panel.rotation.set(-0.28, -0.27 + 0.15 * wave, -0.17 + 0.08 * Math.sin(phase + i));
      panel.scale.setScalar(i === 0 ? 0.51 : 0.77);
    }
  };
}
