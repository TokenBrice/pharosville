import type { Mesh } from "three";
import type { LightsService } from "../../lights/lights-service";
import { PATTERN_LEAF_EVERGREEN, PATTERN_POND, PATTERN_STONE, PATTERN_TILE, PATTERN_TIMBER } from "../shaders/constants";
import { Kit, type P } from "./kit";
import { BANK, POND_CENTER, POND_YAW, STONE_LAMP_HEIGHT, STONE_LAMPS } from "./site";
import { plantGarden, cushion } from "./trees";

const INK = 0x273c3d, CEDAR = 0x70422d, MOSS = 0x607f51, STONE = 0x878577;
const RAIL = 0xb43821, BRONZE = 0x996430;

function mix(a: P, b: P, t: number): P {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
}

const { cos, sin, PI } = Math;

// A split slab with two weathered edges. Keep the strata low and parallel on a steep slope.
function slab(k: Kit, [x, y, z]: P, width: number, depth: number, h: number, yaw: number, flag = false) {
  const foot: P[] = [], belt: P[] = [], cap: P[] = [];
  const dx = cos(yaw), dz = sin(yaw), seed = x * 2 + z;
  const n = flag ? 7 : 9;
  for (let i = 0; i < n; i++) {
    const a = (i + 0.25 * sin(seed + i)) * 2 * PI / n;
    const u = width * cos(a) * (0.92 + 0.14 * sin(7 * a + seed));
    const v = depth * sin(a) * (0.92 + 0.12 * cos(3 * a - seed));
    const pt = (r: number, rise: number): P => [x + (dx * u - dz * v) * r, y + rise, z + (dz * u + dx * v) * r];
    foot.push(pt(0.88, -h - 0.4));
    belt.push(pt(1, flag ? -0.06 : -h * (0.35 + 0.17 * sin(seed + i * 1.7))));
    cap.push(pt(flag ? 0.9 : 0.7 + 0.12 * sin(seed - i), flag ? 0 : -h * 0.11 * cos(a)));
  }
  const tone = 0.87 + 0.13 * sin(seed);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    k.face(0x4b5753, [foot[j], foot[i], belt[i], belt[j]], PATTERN_STONE, tone);
    k.face(flag ? 0x9a9383 : 0x74786a, [belt[j], belt[i], cap[i], cap[j]], PATTERN_STONE, tone);
  }
  k.face(flag ? 0xb6ab98 : STONE, cap.reverse(), PATTERN_STONE, tone);
}

function fern(k: Kit, [x, y, z]: P, size: number) {
  for (let i = 0; i < 12; i++) {
    const angle = i * 2.4 + z, c = cos(angle), s = sin(angle);
    const point = (reach: number, rise: number, side: number): P =>
      [x + size * (c * reach - s * side), y + size * rise, z + size * (s * reach + c * side)];
    const root = point(0, -0.24, 0), tip = point(0.92, 0.36 + 0.33 * sin(i + x), 0);
    const a = point(0.49, 0.61, -0.11), b = point(0.49, 0.61, 0.11);
    k.face(0x518041, [root, b, a], PATTERN_LEAF_EVERGREEN);
    k.face(i % 3 ? 0xa3b54b : 0x7e993e, [a, b, tip], PATTERN_LEAF_EVERGREEN);
  }
}

function hillside(k: Kit) {
  const sections = BANK.map(([x, z, lip, sx, sz, sy, tx, tz, ty], i) => {
    const water: P = [x, 0, z], shoulder: P = [sx, sy, sz], toe: P = [tx, ty, tz];
    const edge = mix(water, shoulder, 0.24);
    edge[1] = lip;
    // Staggered benches let the planting descend in steps to the orchard.
    const lip1 = 0.23 + 0.08 * sin(i * 1.53), lip2 = 0.59 + 0.08 * cos(i * 1.4);
    const bench = (t: number, offset: number) => {
      const p = mix(shoulder, toe, t);
      p[1] += offset * Math.min(1, -ty / 8);
      return p;
    };
    const slope = [shoulder, bench(lip1, 0.64), bench(lip1 + 0.07, -0.84),
      bench(lip2, 0.62), bench(lip2 + 0.09, -0.49), toe];
    const path = mix(edge, shoulder, i === 1 || i === 2 ? 0.19 : 0.53);
    return { water, edge, slope, path };
  });
  for (const [i, a] of sections.entries()) {
    const b = sections[(i + 1) % sections.length];
    // Scallop the margin, tapering the dark undercut into the beach.
    const cove = mix(a.water, b.water, 0.5);
    const bend = 1 + 0.041 * cos(i * 1.61);
    cove[0] *= bend;
    cove[2] *= bend;
    k.face(0x205956, [[0, 0, 0], cove, a.water], PATTERN_POND);
    k.face(0x205956, [[0, 0, 0], b.water, cove], PATTERN_POND);
    const gravel = i === 4 || i === 5;
    k.face(gravel ? 0xa09069 : 0x475f4d, [a.water, cove, a.edge], PATTERN_STONE);
    k.face(gravel ? 0xb2a07c : 0x506a4d, [cove, b.water, b.edge, a.edge], PATTERN_STONE);
    k.face(gravel ? 0xaa9878 : MOSS, [a.edge, b.edge, b.slope[0], a.slope[0]], 0, 0.9 + 0.09 * cos(i * 1.7));

    for (let j = 0; j < 5; j++) {
      const stratum = j === 1 || j === 3;
      const color = stratum ? 0x526151 : j === 0 ? 0x678451 : j === 2 ? 0x587a4d : 0x648055;
      k.face(color, [a.slope[j], b.slope[j], b.slope[j + 1], a.slope[j + 1]],
        stratum ? PATTERN_STONE : 0, 0.86 + 0.13 * sin(i * 1.7 - j));
      if (!stratum || (i > 9 && i < 21) || (i + j) % 5 === 0) continue;
      const p = a.slope[j], q = b.slope[j];
      const width = Math.hypot(q[0] - p[0], q[2] - p[2]);
      const yaw = Math.atan2(q[2] - p[2], q[0] - p[0]);
      const ledge = mix(p, q, 0.44);
      const rise = 0.39 + 0.35 * sin(i * 1.2 - j);
      ledge[1] += rise;
      slab(k, ledge, width * 0.64, 1.73, 2.7, yaw);
      const root = mix(p, q, 0.88);
      root[1] += 0.22;
      if ((i + j) % 3) cushion(k, ...root, 2.1 + 0.7 * sin(i * j), 12 * i + j);
      else fern(k, root, 1.35);
    }
    // Low mounds spill from the seams onto the second terrace, leaving a bare return at the turn.
    if ([1, 3, 4, 5, 7, 8].includes(i)) {
      const p = mix(a.slope[2], b.slope[3], 0.41);
      const q = mix(a.slope[2], b.slope[3], 0.73);
      cushion(k, ...p, 2.7 + 0.64 * cos(i * 2), i * 15);
      cushion(k, ...q, 1.67, i * 7);
    }

    // Vary the stride and let isolated pieces of gravel show between the stones.
    if (i < 12 || i === 23) {
      const start = a.path, end = b.path;
      const length = Math.hypot(end[0] - start[0], end[2] - start[2]);
      const yaw = Math.atan2(end[2] - start[2], end[0] - start[0]);
      const steps = Math.round(length / 1.42);
      for (let n = 0; n < steps; n++) {
        const p = mix(start, end, (n + 0.5) / steps);
        const shift = 0.19 * sin(1.53 * i - 2.76 * n);
        p[0] -= shift * sin(yaw);
        p[1] += 0.1;
        p[2] += shift * cos(yaw);
        slab(k, p, length / steps * 0.49, 0.77 + shift, 0.14, yaw + 1.6 * shift, true);
      }
    }
  }

  // Exposed ledges, pockets of shade and reed fans at the waterline.
  for (const [x, y, z, size] of [
    [-9, 0, 7.1, 1.7], [-4.3, 0, 12.1, 1.4], [6.9, 0, 6.3, 1.5], [7.4, 0, -8.1, 2.1],
    [-4.9, 0, -7.5, 1.9], [-11, 0, 4.2, 1.25], [0, 0, -12.9, 1.8], [9.9, 0, 3, 0.85],
  ]) {
    const yaw = sin(x) * 0.65;
    slab(k, [x, y + size * 0.64, z], size, size * 0.7, size, yaw);
    slab(k, [x + size * 0.83, y + size * 0.32, z - size * 0.39], size * 0.86, size * 0.58, size, yaw);
    slab(k, [x - size * 0.72, y + size * 0.2, z + size * 0.52], size * 0.54, size * 0.36, size, yaw);
    cushion(k, x - size * 0.15, y + size * 0.53, z - size * 0.08, size * 0.78, Math.round(z * 9));
    fern(k, [x + 0.43 * size, y + 0.12, z + 0.65 * size], 0.77 * size);
  }
  for (const [x, y, z, size] of [
    [-19.5, 0.16, 1.7, 2.8], [-16, 0.53, 5, 2.1], [-12.1, 0.18, 11, 2.85],
    [-7.4, 0.37, 14, 2.1], [-3.9, 0.33, 16.9, 1.82], [0.1, 0.36, 16.95, 1.4],
    [7, 0.35, 15.2, 1.94], [13.9, 0.24, 10.1, 1.85], [15.8, 0.21, 2, 2.5],
    [2.8, -0.05, 17.5, 2.7], [4.4, -1.45, 18.6, 1.9], [8.1, -5.5, 22.1, 2.5],
    [-10.1, 0.7, -8.2, 1.27], [3.2, 0.5, -13.6, 2.7], [6, 0.45, -11.4, 1.8],
  ]) {
    cushion(k, x, y, z, size, Math.round(x * 31));
    fern(k, [x + size * 0.61, y, z - 0.35], size * 0.48);
  }
  for (const [x, z, r] of [[3, -7, 0.55], [3.9, -6.7, 0.39], [3.6, -5.9, 0.48], [4.7, -6, 0.29], [-5, 9, 0.39]]) {
    k.column(x, -0.02, z, r, 0.07, 0x627d48, r, 8);
  }

  // A turn behind the low wall leads off the Pharos road and over the existing terrace coping.
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    slab(k, [-22.2 + 7.2 * t, 0.07 + 0.77 * Math.min(1, t * 1.6) + 0.05 * t, -6 + 4.5 * sin(t * PI / 2)],
      1.04 - t * 0.35, 1.15, 0.7, 1 - t, true);
    slab(k, [-12 - 0.55 * cos(2 * PI * t), 0.77 + 0.27 * sin(t * PI * 0.78), -4.1 - 6.8 * t], 0.8, 0.59, 0.24, t - 0.5, true);
  }
  k.box(-18, -0.6, -0.15, 4.9, 2.12, 0.73, STONE, PATTERN_STONE);
  k.box(-18, 1.52, -0.15, 5.15, 0.18, 0.88, 0x646357, PATTERN_STONE);
}

function bridge(k: Kit) {
  const centre = -1.5, span = 13.5;
  const deck = (x: number) => 0.84 + 2.23 * (1 - (x / span) ** 2);
  for (const side of [-1, 1]) {
    const x = side * 12.86;
    k.box(x, -1, centre, 3.45, 1.57, 4.7, 0x64665e, PATTERN_STONE);
    k.box(x, 0.57, centre, 3.65, 0.25, 4.94, 0xafa38a, PATTERN_STONE);
  }

  // Every strip follows the same arch, including the underside seen through the opening.
  for (let i = 0; i < 30; i++) {
    const x0 = span * (i / 15 - 1), x1 = x0 + span / 15;
    function strip(z: number, y: number, width: number, h: number, color: number) {
      const p = (x: number, dz: number, dy: number): P => [x, deck(x) + y + dy, centre + z + dz * width / 2];
      const a = p(x0, 1, 0), b = p(x1, 1, 0), c = p(x1, -1, 0), d = p(x0, -1, 0);
      const e = p(x0, 1, -h), f = p(x1, 1, -h), g = p(x1, -1, -h), j = p(x0, -1, -h);
      k.face(color, [a, b, c, d], PATTERN_TIMBER);
      k.face(color, [e, f, b, a], PATTERN_TIMBER, 0.82);
      k.face(color, [g, j, d, c], PATTERN_TIMBER, 0.82);
      k.face(color, [j, g, f, e], PATTERN_TIMBER, 0.52);
      if (i === 0) k.face(color, [j, e, a, d], PATTERN_TIMBER);
      if (i === 29) k.face(color, [f, g, c, b], PATTERN_TIMBER);
    }
    strip(0, 0, 3.66, 0.46, i % 3 ? 0x985b38 : 0xa86c46);
    for (const side of [-1, 1]) {
      strip(side * 1.81, 0.1, 0.21, 0.58, RAIL);
      strip(side * 1.73, 0.71, 0.13, 0.12, RAIL);
      strip(side * 1.73, 1.46, 0.23, 0.18, RAIL);
    }
  }
  for (let i = -5; i <= 5; i++) {
    const x = span * i / 5;
    for (const z of [centre - 1.73, centre + 1.73]) {
      k.box(x, deck(x) - 0.5, z, 0.27, 2.1, 0.27, RAIL);
      k.box(x, deck(x) + 1.6, z, 0.32, 0.13, 0.32, INK);
      if (Math.abs(i) === 5 || i === 0) k.column(x, deck(x) + 1.73, z, 0.2, 0.28, BRONZE, 0.05, 6);
    }
  }
}

function pavilion(k: Kit, glass: Kit, lamps?: LightsService) {
  const origin = k.point([-6.9, 0, -12.85]);
  k.place(...origin, POND_YAW + 0.23);
  glass.place(...origin, POND_YAW + 0.23);
  k.box(0, -1.4, 0, 7.3, 2.45, 4.4, STONE, PATTERN_STONE);
  k.box(0, 0.98, 0, 8, 0.32, 5, 0x593726, PATTERN_TIMBER);
  for (let i = 0; i < 8; i++) {
    k.box(0, 1.3, 2.15 - i * 0.62, 7.92, 0.06, 0.59, i % 3 ? 0x865039 : 0x75422f, PATTERN_TIMBER);
  }
  slab(k, [-5.36, 0.99, 0.79], 0.76, 0.8, 0.36, 0.31, true);
  slab(k, [-4.39, 1.16, 0.86], 0.67, 1.05, 0.38, -0.1, true);
  for (const side of [-1, 1]) {
    const x = side * 3.16, z = side * 1.64;
    k.box(0, 4.35, z, 7.7, 0.35, 0.32, CEDAR, PATTERN_TIMBER);
    k.box(x, 4.45, 0, 0.28, 0.29, 4.85, CEDAR, PATTERN_TIMBER);
    for (const dx of [-x, x]) {
      k.box(dx, 1.3, z, 0.3, 3.16, 0.3, CEDAR, PATTERN_TIMBER);
      k.box(dx, 4.12, z, 0.63, 0.25, 0.45, 0x965b35);
    }
  }
  // One sliding paper screen at the entry. The other bay stays open to the grove.
  const screen: P = [-2.13, 2.74, 1.61];
  const [x, y, z] = screen;
  lamps?.add("hearth", k.point(screen), "#ffb35c", 3.8);
  glass.box(x, y - 1.05, z, 1.78, 2.1, 0.08, 0xffb35c);
  k.box(x, 1.36, z, 1.9, 0.35, 0.17, CEDAR, PATTERN_TIMBER);
  k.box(x, 3.78, z, 1.9, 0.57, 0.17, 0x573628, PATTERN_TIMBER);
  for (let i = -3; i <= 3; i++) k.box(x + i * 0.3, 1.36, z + 0.07, 0.082, 3, 0.16, 0x472d24);
  for (const level of [1.68, 2.31, 3.06, 3.78]) k.box(x, level, z + 0.09, 1.91, 0.089, 0.18, CEDAR);
  k.box(2.21, 1.36, -1.64, 1.75, 3, 0.16, 0xe4d2ab);
  k.box(1.35, 1.36, -1.64, 0.18, 3, 0.23, CEDAR);
  k.box(0, 4.69, 0, 9.4, 0.22, 6.3, INK);
  for (const side of [-1, 1]) {
    const a: P = [-4.7 * side, 4.91, 3.15 * side], b: P = [4.7 * side, 4.91, 3.15 * side];
    const c: P = [b[0], b[1], -b[2]], ridge: P = [2.52 * side, 6.37, 0];
    const e: P = [-3.93 * side, 5.12, side * 2.1], f: P = [-e[0], e[1], e[2]], g: P = [f[0], f[1], -f[2]];
    k.face(0x485a57, [a, b, f, e], PATTERN_TILE);
    k.face(0x405150, [e, f, ridge, [-ridge[0], ridge[1], 0]], PATTERN_TILE);
    k.face(0x4b615e, [b, c, g, f], PATTERN_TILE);
    k.face(0x374b4c, [f, g, ridge], PATTERN_TILE);
  }
  k.box(0, 6.26, 0, 5.48, 0.26, 0.3, 0x576a64, PATTERN_TILE);
}

function lantern(k: Kit, glass: Kit, lamps: LightsService | undefined, [x, y, z]: P) {
  const source: P = [x, y + STONE_LAMP_HEIGHT, z];
  lamps?.add("hearth", k.point(source), "#ffb35c", 6.5);
  glass.box(x, source[1] - 0.36, z, 0.79, 0.72, 0.79, 0xffb35c);
  k.column(x, y - 0.6, z, 0.93, 0.86, 0x747568, 0.58);
  k.column(x, y + 0.25, z, 0.26, 0.8, STONE, 0.2);
  k.column(x, y + 1.04, z, 0.32, 0.29, STONE, 0.74);
  k.box(x, y + 1.32, z, 1.35, 0.14, 1.35, 0xb4a98c, PATTERN_STONE);
  for (const dx of [-0.42, 0.42]) for (const dz of [-0.42, 0.42]) {
    k.box(x + dx, y + 1.44, z + dz, 0.16, 0.73, 0.16, 0x5f6157, PATTERN_STONE);
  }
  k.column(x, y + 2.15, z, 1.38, 0.13, INK, 1.42, 6);
  k.column(x, y + 2.28, z, 1.42, 0.38, 0x646963, 0.33, 6);
  k.column(x, y + 2.66, z, 0.24, 0.17, STONE, 0.28, 6);
  k.column(x, y + 2.83, z, 0.28, 0.29, STONE, 0.05, 6);
}

export function buildGarden(lamps?: LightsService): Mesh[] {
  const k = new Kit(), glass = new Kit();
  k.place(...POND_CENTER, POND_YAW);
  glass.place(...POND_CENTER, POND_YAW);
  hillside(k);
  bridge(k);
  for (const anchor of STONE_LAMPS) lantern(k, glass, lamps, anchor);
  plantGarden(k);
  pavilion(k, glass, lamps);
  const panes = glass.mesh("island_garden_lamps", "lamp");
  // Diffuse the flame through paper. Bare glass blows out the pavilion lattice at night.
  panes.material.name = "hb_emissive_paper";
  return [k.mesh("island_garden"), panes];
}
