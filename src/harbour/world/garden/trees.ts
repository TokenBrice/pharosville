import { CatmullRomCurve3, Vector3 } from "three";
import { rng } from "../../life/rng";
import { PATTERN_LEAF_EVERGREEN } from "../shaders/constants";
import { Kit, type P } from "./kit";

const { cos, sin, PI } = Math;

// Carry a ring through each elbow so that branches remain joined even with the leaves gone.
function bough(k: Kit, line: P[], radii: number[], sides: number, smooth = false) {
  if (smooth) {
    const curve = new CatmullRomCurve3(line.map(p => new Vector3(...p)));
    line = curve.getPoints((line.length - 1) * 2).map(p => p.toArray());
    radii = radii.flatMap((r, i) => i ? [(r + radii[i - 1]) / 2, r] : [r]);
  }
  const axis = new Vector3(), across = new Vector3(1, 0, 0), up = new Vector3();
  let previous: P[] = [];
  for (let j = 0; j < line.length; j++) {
    const p = line[j], r = radii[j];
    axis.set(...(line[j + 1] ?? p)).sub(up.set(...(line[j - 1] ?? p))).normalize();
    if (Math.abs(axis.dot(across)) > .96) across.set(0, 0, 1);
    up.crossVectors(axis, across).normalize();
    across.crossVectors(up, axis);
    const ring: P[] = [];
    for (let i = 0; i < sides; i++) {
      const a = 2 * PI * i / sides;
      ring.push(new Vector3(...p).addScaledVector(across, r * cos(a)).addScaledVector(up, r * sin(a)).toArray());
    }
    if (j) for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      k.face(0x5b3a2d, [previous[i], previous[next], ring[next], ring[i]], 0, i % 3 === 1 ? .72 : 1);
    }
    previous = ring;
  }
  k.face(0x503627, previous);
}

// Dark flat skirt, scalloped shoulder and a broken ridge of light.
function pad(k: Kit, [x, y, z]: P, radius: number, h: number, color: number,
  role: number, angle: number, rand: () => number, sides: number, sway: number) {
  const edge: P[] = [], shoulder: P[] = [];
  const depth = .59 + .28 * rand(), dx = cos(angle), dz = sin(angle);
  const point = (u: number, v: number, rise: number): P => [x + u * dx + v * dz, y + h * rise, z - u * dz + v * dx];
  const foot = point(0, 0, -.36), crest = point(radius * .17, 0, 1);
  for (let i = 0; i < sides; i++) {
    const a = 2 * PI * (i + rand() * .26) / sides;
    const r = radius * (.77 + .32 * rand()), u = r * cos(a), v = depth * r * sin(a);
    edge.push(point(u, v, rand() * .2 - .13));
    shoulder.push(point(u * .69, v * .65, .49 + .32 * rand()));
  }
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    k.face(color, [foot, edge[i], edge[j]], role, .53, sway);
    k.face(color, [edge[j], edge[i], shoulder[i], shoulder[j]], role, .84, sway);
    k.face(color, [shoulder[j], shoulder[i], crest], role, 1.08, sway);
  }
}

export function trainedPine(k: Kit, x: number, y: number, z: number, h: number, angle: number, seed: number,
  detail: "specimen" | "near" | "far" = "specimen") {
  const rand = rng(seed), leaves = rng(seed + 90);
  const far = detail === "far", specimen = detail === "specimen";
  const dx = cos(angle), dz = sin(angle);
  const p = (u: number, v: number, t: number): P => [x + h * (u * dx + t * dz), y + h * v, z + h * (t * dx - u * dz)];
  const lean = .014 + rand() * .16, elbow = -.025 - .047 * rand();
  const a = p(0, -.08, 0), b = p(.015, .09, -.015), c = p(elbow, .27, .035);
  const d = p(lean, .53, .01), e = p(lean - .074, .72, -.06), f = p(lean + .07, .89, -.02);
  const trunk = [a, b, c, p(elbow + .02, .36, .04), d, e, p(lean - .04, .81, -.07), f];
  bough(k, trunk, [.075, .046, .034, .03, .025, .019, .013, .007].map(r => r * h), far ? 4 : 6, !far);

  function cloud(tip: P, width: number, tone: number) {
    const r = width * h;
    pad(k, tip, r * (far ? 1.04 : .8), .39 * r, tone, PATTERN_LEAF_EVERGREEN, angle, leaves, far ? 7 : 9, 15);
    if (far) return;
    const count = specimen ? 8 : 5;
    for (let i = 0; i < count; i++) {
      const a = (i + .27 * leaves()) * 2 * PI / count;
      const l = r * (.55 + .21 * leaves()) * cos(a), t = r * .46 * sin(a);
      const q: P = [tip[0] + dx * l + dz * t, tip[1] + r * (.31 * leaves() - .075), tip[2] - dz * l + dx * t];
      const size = r * (.31 + .26 * leaves());
      const color = i % 3 ? 0x356749 : 0x214c40;
      pad(k, q, size, .58 * size, color, PATTERN_LEAF_EVERGREEN, angle + a, leaves, 6, 15);
      if (specimen) for (let j = 0; j < 3; j++) {
        const u = a + j * 2.4;
        const tuft: P = [q[0] + .8 * size * cos(u), q[1] + size * (.45 * leaves() - .08), q[2] + .66 * size * sin(u)];
        pad(k, tuft, size * (.23 + .21 * leaves()), size * .25, j ? color : 0x53794a, PATTERN_LEAF_EVERGREEN, u, leaves, 5, 15);
      }
    }
  }
  function branch(base: P, u: number, v: number, t: number, width: number) {
    const knee = p(u * .4, v - .08, t * .34), wrist = p(u * .79, v - .105, t * .87);
    const tip = p(u, v, t);
    bough(k, [base, knee, wrist, tip], [.021 * h, .015 * h, .01 * h, .004 * h], far ? 3 : 5, !far);
    if (!far) {
      bough(k, [knee, p(u * .6, v - .072, t + .04), p(u * .75, v + .02, t + .04)], [.009 * h, .006 * h, .002 * h], 4);
      bough(k, [wrist, p(u * 1.11, v - .073, t - .04), p(u * 1.22, v + .02, t - .04)], [.008 * h, .005 * h, .002 * h], 4);
    }
    cloud(tip, width, 0x214f42);
  }
  branch(c, .38 + rand() * .065, .43 + .065 * rand(), .04, .255);
  branch(d, -.23 - rand() * .095, .65 + .07 * rand(), .11, .225);
  if (seed % 3) branch(d, .15, .63, -.29, .17);
  if (seed % 3 === 2) branch(e, .35, .76, .16, .16);
  cloud(f, .294, 0x2c5c42);
}

// Nominal heights and clearance radii used by hb_dress.py for the four HBVG pine families.
const PINES = [[10.6, 6.2, 12], [11.2, 6, 14], [9.2, 5.2, 22], [6.5, 4, 27]];
export function pinePrototypes(id: number) {
  const [height, radius, seed] = PINES[id];
  const near = new Kit(), far = new Kit();
  trainedPine(near, 0, 0, 0, height, 0, seed, "near");
  trainedPine(far, 0, 0, 0, height, 0, seed, "far");
  let reach = 0;
  for (const { pos } of [near, far]) {
    for (let i = 0; i < pos.length; i += 3) reach = Math.max(reach, Math.hypot(pos[i], pos[i + 2]));
  }
  const pair = [near.geometry(), far.geometry()];
  for (const g of pair) {
    g.computeBoundingBox();
    g.scale(radius / reach, height / g.boundingBox!.max.y, radius / reach);
  }
  return pair;
}
