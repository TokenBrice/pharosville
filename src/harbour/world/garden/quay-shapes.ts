import { PATTERN_LEAF_EVERGREEN, PATTERN_STONE as ashlar, PATTERN_TIMBER as timber, PATTERN_TILE as tile } from "../shaders/constants";
import { Kit, type P } from "./kit";
import { trainedPine } from "./trees";

interface Parcel {
  seed: number;
  c: number[];
  face: number[];
  z: number;
  w: number;
  d: number;
  shop: boolean;
}
export interface QuayPlan {
  lots: Parcel[];
  pine: number[];
  steps: number[][];
}
const lime = 0xe1ceab, stone = 0xbb9c7c, paper = 0xecdcc0, cedar = 0x865238;
const beam = 0x51362c, ink = 0x263638, slate = 0x526066, shutter = 0x486462;
const sides = [-1, 1];
const { cos, sin, PI } = Math;

// Eave height and setback from the front plinth. The turn projects over the loading floor.
const fronts: Record<number, [number, number]> = {
  0: [6.62, 0], 1: [6.62, 0], 2: [4.25, 1.32], 3: [6.96, -.33], 4: [4.08, .7],
  7: [6.38, .2], 8: [7.04, 1.1], 9: [7.92, .1], 10: [8.44, .62], 11: [4.62, .95], 12: [6.29, .14],
};

function place(k: Kit, lot: Parcel, turn = 0) {
  k.place(lot.c[0], lot.z, -lot.c[1], Math.atan2(lot.face[0], -lot.face[1]) + turn);
}

// Continuous awning between the two outer posts, across the change of bearing.
function canvas(k: Kit, left: Parcel, right: Parcel) {
  const edges = sides.map((s, i) => {
    const lot = i ? right : left;
    place(k, lot);
    const x = s * (lot.w / 2 - .22), z = lot.d / 2;
    k.box(x, -.16, z + 2.19, .15, 3.45, .15, cedar, timber);
    return [k.point([x, 3.71, z - .08]), k.point([x, 3.27, z + 2.26])];
  });
  k.place(0, 0, 0);
  function point(i: number, j: number): P {
    const u = i / 10, v = Math.min(1, j / 4);
    const along = (a: P, b: P, n: number) => a[n] + (b[n] - a[n]) * v;
    const at = (n: number) => (1 - u) * along(edges[0][0], edges[0][1], n) + u * along(edges[1][0], edges[1][1], n);
    return [at(0), at(1) - .15 * sin(PI * v) - .11 * sin(PI * u) - (j === 5 ? .23 : 0), at(2)];
  }
  const mid = point(5, 4);
  k.box(mid[0], left.z - .16, mid[2], .15, 3.35, .15, cedar, timber);
  for (let i = 0; i < 10; i++) for (let j = 0; j < 5; j++) {
    const q = [point(i, j + 1), point(i + 1, j + 1), point(i + 1, j), point(i, j)];
    const tone = j === 4 ? 0xb29572 : 0xdfc395;
    k.face(tone, q);
    if (j === 4) k.wind.fill(30, -4, -2);
    k.face(tone, q.reverse(), 0, .56);
    if (j === 4) k.wind.fill(30, -2);
  }
}

function foot(k: Kit, lot: Parcel) {
  const { seed, w, d } = lot;
  k.box(0, -2.05, 0, w + .08, 2.58, d + .1, stone, ashlar);
  k.box(0, .46, 0, w + .12, .15, d + .16, lime, ashlar);
  if (![0, 1, 7, 8].includes(seed)) return;
  // The battery cut exposes the ends of both rows down to the water.
  const low = -lot.z - 1.25, a = w / 2;
  k.box(.27, low, 0, w - .47, -1.88 - low, d - .13, 0x9f8268, ashlar);
  place(k, lot, -PI / 2);
  k.box(0, -2.27, a - .12, d + .12, .31, .47, lime, ashlar);
  k.box(0, -2.45, a - .22, d + .05, .19, .35, stone, ashlar);
  if (seed === 7) {
    const spring = -4.03, r = 1.03;
    for (const x of [-2.63, 0, 2.63]) {
      const arc = (i: number, radius: number, z: number): P =>
        [x + radius * cos(i * PI / 8), spring + radius * sin(i * PI / 8), z];
      const cap = (i: number): P => [arc(i, r + .28, a)[0], -2.42, a - .09];
      for (let i = 0; i < 8; i++) {
        k.face(i % 2 ? stone : lime, [arc(i, r, a), arc(i, r + .28, a), arc(i + 1, r + .28, a), arc(i + 1, r, a)], ashlar);
        k.face(0x8a6a51, [arc(i, r, a - .47), arc(i, r, a), arc(i + 1, r, a), arc(i + 1, r, a - .47)], ashlar);
        k.face(stone, [arc(i + 1, r + .28, a - .09), arc(i, r + .28, a - .09), cap(i), cap(i + 1)], ashlar);
      }
    }
    for (const j of [-1.5, -.5, .5, 1.5]) {
      k.box(j * 2.63, low, a - .22, .55, spring - low, .51, stone, ashlar);
      k.box(j * 2.63, spring - .26, a - .21, .81, .26, .71, lime);
    }
  }
  place(k, lot);
}

function roof(k: Kit, lot: Parcel, front: number, h: number) {
  const { seed, w, d } = lot;
  const a = w / 2 + .29, back = -d / 2 - .3, mid = (front + back) / 2;
  const finish = seed === 4 || seed === 11 ? 0x53796e : seed === 9 || seed === 10 ? 0x985f49 : seed % 3 ? slate : 0x39474e;
  const cap = seed === 9 || seed === 10 ? 0xbc7853 : seed === 4 || seed === 11 ? 0x739182 : 0x738189;
  const A: P = [-a, h, front], B: P = [a, h, front], C: P = [a, h, back], D: P = [-a, h, back];
  k.box(0, h - .16, mid, 2 * a, .16, front - back, ink);
  if (seed === 3 || seed === 9) {
    const F: P = [0, h + 1.94, front], R: P = [0, F[1], back];
    k.face(finish, [A, F, R, D], tile);
    k.face(finish, [F, B, C, R], tile);
    k.face(paper, [A, B, F], 10);
    k.face(lime, [C, D, R], 10);
    k.box(0, h, front + .03, .2, 1.94, .14, cedar, timber);
    k.box(0, h + .54, front + .02, 3.65, .15, .18, beam);
    for (const side of sides) {
      const edge = (x: number, y: number): P => [x * side, y, front + .12];
      const trim = [edge(0, F[1]), edge(a, h), edge(a, h - .16), edge(0, F[1] - .16)];
      k.face(ink, side < 0 ? trim : trim.reverse());
    }
    k.box(0, F[1] - .08, mid, .27, .21, front - back + .17, cap, tile);
  } else {
    const rise = Math.min(1.54, (front - back) * .17);
    const r = a * (seed === 5 || seed === 11 ? .78 : .56);
    const L: P = [-r, h + rise, mid], R: P = [r, h + rise, mid];
    k.face(finish, [A, B, R, L], tile);
    k.face(finish, [C, D, L, R], tile);
    k.face(finish, [B, C, R], tile, .88);
    k.face(finish, [D, A, L], tile, .88);
    k.box(0, h + rise - .08, mid, 2 * r + .3, .22, .25, cap, tile);
    // Slip a raised tile over each hip, from the ridge to the exposed corner.
    for (const [eave, ridge] of [[A, L], [B, R], [C, R], [D, L]]) {
      const lip = (p: P, dx: number): P => [p[0] + dx, p[1] + .083, p[2]];
      const strip = [lip(eave, -.1), lip(eave, .1), lip(ridge, .1), lip(ridge, -.1)];
      k.face(cap, eave[2] === front ? strip : strip.reverse(), tile, .79);
    }
  }
}

function windowBox(k: Kit, x: number, y: number, z: number) {
  k.box(x, y - .42, z + .15, 3.34, .37, .38, cedar, timber);
  k.box(x, y - .12, z + .16, 3.48, .1, .43, beam);
  for (const side of sides) k.box(x + side * 1.18, y - .78, z + .11, .2, .37, .35, beam);
  // A trained vine spills in uneven lengths over the box and hangs back towards the wall.
  for (let i = 0; i < 10; i++) {
    const n = [2, 4, 6, 3, 2, 1, 1, 2, 4, 3][i];
    for (let j = 0; j < n; j++) {
      const u = x - 1.53 + .34 * i + .09 * sin(4 * i + 2 * j), v = y + .05 - .34 * j;
      const r = .21 + .12 * (1 - j / n), depth = z + (j < 2 ? .4 : .17);
      const a: P = [u - r, v, depth], b: P = [u + r, v + .09, depth];
      const c: P = [u, v - .08, depth + .09];
      k.face(0x779452, [a, c, b, [u, v + .26, depth - .23]], PATTERN_LEAF_EVERGREEN, 1, 13);
      k.face(i % 3 ? 0x3e6846 : 0x53793b, [a, [u + .08, v - .48, depth - .16], b, c], PATTERN_LEAF_EVERGREEN, 1, 13);
    }
  }
}

function loft(k: Kit, y: number, z: number) {
  const rim = (i: number, r: number): P => [r * cos(i * PI / 10), y + r * sin(i * PI / 10), z + .11];
  const disc = Array.from({ length: 20 }, (_, i) => rim(i, 1.08));
  k.face(ink, disc);
  for (let i = 0; i < 20; i++) k.face(cedar, [disc[i], rim(i, 1.23), rim(i + 1, 1.23), disc[(i + 1) % 20]]);
  for (let i = -2; i <= 2; i++) {
    const h = Math.sqrt(1.26 - (.39 * i) ** 2);
    k.box(.39 * i, y - h, z + .15, .08, h * 2, .1, 0xa87549);
  }
  k.box(0, y - .26, z + .19, 2.27, .105, .1, cedar);
}

type Light = { kind: "hearth" | "window" | "lamp"; position: P };

export function quayShapes(plan: QuayPlan) {
  const k = new Kit(), glass = new Kit();
  const box = k.box.bind(k);
  const lights: Light[] = [], chimneys: P[] = [], ends: number[] = [];
  function light(kind: Light["kind"], x: number, y: number, z: number, w: number, h: number) {
    const position = k.point([x, y, z]);
    lights.push({ kind, position });
    glass.box(x, y - h / 2, z, w, h, .075, paper);
  }
  function screen(x: number, y: number, z: number, w: number, h: number, lit = false) {
    box(x, y - .08, z, w + .21, h + .16, .18, beam, timber);
    if (lit) light("window", x, y + h / 2, z + .14, w, h);
    else box(x, y, z + .11, w, h, .06, 0xafb4a0);
    for (const i of [-1, 0, 1]) box(x + i * w / 4, y, z + .19, .057, h, .07, cedar);
    box(x, y + h * .63, z + .19, w, .065, .08, beam);
    box(x - w * .31, y - .02, z + .23, w * .4, h + .04, .1, shutter, timber);
  }

  for (const lot of plan.lots) {
    const { seed, w, d, shop } = lot, a = w / 2, f = d / 2;
    place(k, lot);
    place(glass, lot);
    if (seed === 5) {
      const [first, last] = [plan.steps[0], plan.steps.at(-1)!];
      const h = last[5], door = (first[0] + first[3]) / 2, wall = -f + 2.8;
      box(0, -.5, 0, w, h + .35, d, stone, ashlar);
      box(0, h - .15, 0, w, .15, d, lime, 4);
      for (const [x, y, low, x1, y1, top] of plan.steps) {
        box((x + x1) / 2, low, -(y + y1) / 2, x1 - x, top - low, y1 - y, lime, ashlar);
      }
      for (const side of sides) {
        const x = side * (a - .22);
        box(x, h, (f + wall) / 2, .36, .72, f - wall, paper, 10);
        box(x, h + .72, (f + wall) / 2, .44, .15, f - wall, slate);
      }
      box(0, h, wall - 1.4, w, 3.38, 2.8, paper, 10);
      box(door, h, wall + .03, 1.72, 2.59, .17, ink);
      for (const side of sides) box(door + side * .89, h, wall + .12, .18, 3.3, .22, cedar, timber);
      box(door, h + 2.54, wall + .14, 2.6, .16, .3, beam);
      const lamp = door + 1.28;
      box(lamp, h + 1.19, wall + .15, .58, 1.22, .3, beam);
      light("hearth", lamp, h + 1.8, wall + .33, .46, .98);
      for (const side of sides) box(lamp + side * .095, h + 1.3, wall + .39, .039, 1, .055, cedar);
      roof(k, lot, wall + .81, h + 3.5);
      const [x, y] = plan.pine;
      k.column(x, h, -y, .9, .38, stone, .9);
      k.column(x, h + .38, -y, .72, .04, 0x555335);
      trainedPine(k, x, h + .4, -y, 4.6, .3, 99);
    } else {
      foot(k, lot);
      const [h, setback] = fronts[seed];
      const bays = shop ? 2 : seed === 8 || seed === 11 ? 4 : 3;
      const span = (w - .48) / bays, post = f - setback, wall = post - span * .5;
      const floor = .68, upper = h > 6, lintel = upper ? 3.7 : h - .17;
      const wash = seed % 3 === 1 ? lime : paper;
      // A real recess behind the sliding shutters. Leave the downhill end open to the view.
      box(0, .59, (wall - f) / 2, w - .2, h - .72, wall + f, wash, 10);
      box(0, .61, (wall + f) / 2, w, floor - .61, f - wall + .04, cedar, timber);
      if (shop) {
        box(0, floor, wall + .02, w - .52, lintel - floor, .1, ink);
        box(a - .88, floor, wall + .14, 1.16, lintel - floor, .17, shutter, timber);
        box(-a + .61, floor, wall + .14, .69, lintel - floor, .17, cedar, timber);
        if (seed === 2) screen(0, floor + 2.6 - .61, wall + .08, 1.87, 1.22, true);
        else if (seed === 1 || seed === 4) {
          box(.4, floor, post - .38, 2.12, .78, .79, beam, timber);
          box(.4, floor + .77, post - .38, 2.26, .13, .85, lime);
          for (const x of [-.28, .26, .89]) {
            k.column(x, floor + .9, post - .33, .16, .31, 0xab6543, .24, 7);
            k.column(x, floor + 1.21, post - .33, .24, .15, 0xab6543, .12, 7);
          }
        }
        if (seed === 3 || seed === 4) {
          for (const x of [-.56, .08]) {
            const z = post - .2;
            const panel: P[] = [[x - .29, 2.83, z], [x + .29, 2.88, z], [x + .29, lintel, z], [x - .29, lintel, z]];
            k.face(seed === 3 ? 0x375b5b : 0xb7643e, panel);
            k.wind.fill(35, -4, -2);
          }
        }
      } else {
        box(0, floor, wall + .05, 1.58, 2.59, .19, beam, timber);
        box(.22, floor, wall + .16, 1.08, 2.43, .09, shutter, timber);
        if (seed !== 11) screen(-a + 1.51, 1.45, wall, 1.62, 1.35);
        else {
          k.column(-2.4, floor, f - .56, .4, .53, 0xa55539, .58);
          k.column(-2.4, floor + .53, f - .56, .62, .13, beam);
          trainedPine(k, -2.4, floor + .62, f - .56, 2.15, -.46, 12, "far");
        }
      }
      for (let i = 0; i <= bays; i++) {
        if (shop && i === 1) continue;
        const x = (i - bays / 2) * span;
        box(x, .61, post, .31, .3, .31, stone, ashlar);
        box(x, .87, post, .19, h - 1, .19, cedar, timber);
        box(x, h - .46, post + .16, .22, .22, .63, beam);
        box(x, h - .31, post + .44, .26, .17, .19, cedar);
      }
      box(0, lintel - .18, post, w, .21, .32, beam);
      if (upper) {
        const gallery = seed === 0 || seed === 7 || seed === 9 || seed === 12;
        const face = gallery ? wall : post - .24;
        box(0, lintel, (post + wall) / 2, w, .16, post - wall + .45, beam, timber);
        if (!gallery) box(0, lintel, (wall + face) / 2, w - .2, h - lintel - .15, face - wall, wash, 10);
        for (let j = 0; j < bays; j++) {
          if (j === bays - 1 && seed % 2 === 0) continue;
          screen((j + .5 - bays / 2) * span, lintel + .89, face, span * .76, Math.min(1.67, h - lintel - 1.4));
        }
        if (gallery) {
          for (const y of [lintel + .37, lintel + 1.11]) box(0, y, post, w - .39, .1, .13, cedar);
          for (let i = 1; i < bays * 3; i++) box((i / 3 - bays / 2) * span, lintel + .17, post, .077, .95, .09, beam);
        }
      }
      if ([0, 3, 4, 7, 9].includes(seed)) {
        place(k, lot, -PI / 2);
        if (seed === 3) loft(k, h - 1.79, a - .1);
        else screen(-1.27, h - 2.36, a - .1, 2.1, 1.26);
        if (seed === 7) screen(1.13, h - 2.36, a - .1, 1.84, 1.26);
        if (seed === 0 || seed === 7 || seed === 3) {
          box((wall - f) / 2, .63, a - .06, wall + f, .38, .18, stone, ashlar);
          for (const x of [-f + .1, wall - .1]) box(x, .96, a - .06, .2, h - 1.1, .18, cedar, timber);
          box((wall - f) / 2, lintel - .09, a, wall + f + .24, .2, .29, beam);
        }
        if (seed === 0) windowBox(k, -1.27, h - 2.52, a - .1);
        if (seed === 7) {
          box(-.9, 1.79, a, 3.72, 1.07, .21, ink);
          for (let i = -4; i <= 4; i++) box(-.9 + i * .42, 1.79, a + .12, .12, 1.07, .15, cedar);
          box(-.9, 2.84, a + .09, 4.06, .14, .54, slate, tile);
        }
        place(k, lot);
      }
      if (seed === 0 || seed === 8) {
        // Unlit fibre lanterns stored beneath the veranda, clear of the loading bay.
        for (const x of [-a + .78, -a + 1.52]) {
          const z = post + .25, y = h - 1.41;
          box(x, y + .85, z, .055, .47, .055, beam);
          k.column(x, y, z, .24, .83, 0xf3bf74, .29);
          for (const level of [y - .07, y + .8]) k.column(x, level, z, .31, .11, ink);
          for (const side of sides) box(x + side * .135, y, z + .2, .044, .8, .08, beam);
        }
      }
      roof(k, lot, post + span * .29, h);
      if ([0, 8, 10].includes(seed)) {
        const x = .18 * w, z = -1.25;
        box(x, h, z, .52, 1.85, .56, lime, ashlar);
        box(x, h + 1.69, z, .55, .18, .58, ink);
        box(x, h + 1.87, z, .74, .13, .75, slate);
        chimneys.push(k.point([x, h + 2, z]));
      }
      // The quay lane bends tightly around the third loading floor.
      const tread = seed === 2 ? .3 : .39;
      for (let j = 0; j < 3; j++) {
        box(0, -.17, f + (2.5 - j) * tread, shop ? w - .58 : 2.18, .34 + j * .17, tread, lime, ashlar);
      }
      if (seed === 3) {
        const x = a - .29, z = f + 1;
        box(x, -.15, z, .2, 5.21, .2, cedar, timber);
        box(x, 4.99, z + .2, .2, .17, 1.18, beam);
        k.face(beam, [[x, 4.18, z], [x, 4.99, z], [x, 4.99, z + .45]]);
        box(x, 4.21, z + .56, .47, .13, .47, ink);
        light("lamp", x, 4.6, z + .56, .41, .52);
        box(x, 4.86, z + .56, .71, .08, .71, 0x976437, 12);
        box(x, 4.94, z + .56, .58, .17, .58, ink);
      }
    }
    ends.push(k.pos.length);
  }
  canvas(k, plan.lots[0], plan.lots[1]);
  return { k, glass, lights, chimneys, ends };
}
