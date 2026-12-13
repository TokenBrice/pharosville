import type { Mesh } from "three";
import type { HarbourLayout } from "../../layout/types";
import { KINDS, type LightsService } from "../../lights/lights-service";
import { PATTERN_STONE as ashlar, PATTERN_TILE as tile, PATTERN_TIMBER as timber } from "../shaders/constants";
import { Kit, type P } from "./kit";
import { plantPharos } from "./trees";

const stone = 0xd6bb94, ivory = 0xf3dfbd, cedar = 0x844c36, ink = 0x27393c;
const copper = 0x38817a, slate = 0x475960, clay = 0xac6651, brass = 0xe4b64a;

// Metres from Customs, along the terrace and back uphill. Leave the cottage and both stairs open.
const court = { x: -17, back: 24.5, radius: 8.1, width: 18 };
const halls = [
  { x: -36, back: 20.5, span: 14, floor: 4.8, bays: 4, roof: slate },
  { x: 12.5, back: 22, span: 17, floor: 3.9, bays: 4, roof: clay },
  { x: 28, back: 19.5, span: 8, floor: 0.8, bays: 3, roof: slate },
];
const hallDepth = 6;

// The two sea-facing walls follow the batter of tier one in pharos_v2.py.
// Leave the stone string courses and the deep central window bays exposed.
function sunReliefs(k: Kit) {
  for (const x of [-7.1, 7.1]) {
    const p = (u: number, h: number, depth: number): P =>
      [x + u, h, 15 - (h - 2.6) * 2.3 / 39.4 + depth];
    for (const [lo, hi] of [[16.9, 28], [30.2, 40.7]]) {
      const rim = (w: number, y: number, top: number, d: number) =>
        [p(-w, y, d), p(w, y, d), p(w, top, d), p(-w, top, d)];
      const outer = rim(2.25, lo, hi, 0);
      const inner = rim(2.06, lo + 0.2, hi - 0.2, 0.16);
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        k.face(0x9c773e, [outer[i], outer[j], inner[j], inner[i]], 12);
      }
      k.face(ink, inner);
      k.face(0x386660, rim(1.78, lo + 0.52, hi - 0.52, 0.21), 12);
    }
    // Sun caught in an eight-petalled lotus, above two curling wave bands.
    const polar = (i: number, r: number): P =>
      p(Math.cos(i * Math.PI / 8) * r, 35.4 + Math.sin(i * Math.PI / 8) * r, 0.32);
    for (let i = 0; i < 16; i++) {
      k.face(brass, [p(0, 35.4, 0.51), polar(i, 0.88), polar(i + 1, 0.88)], 12);
      if (i % 2 === 0) k.face(0xe2b772, [polar(i - 0.75, 1.03), polar(i, 1.7), polar(i + 0.75, 1.03)]);
    }
    for (const y of [21, 22.2]) {
      const wave = (i: number, rise: number) => p(i * 0.4, y + rise + 0.61 * Math.cos(i * Math.PI / 4), 0.3);
      for (let i = -4; i < 4; i++)
        k.face(0xbdae78, [wave(i, 0), wave(i + 1, 0), wave(i + 1, 0.32), wave(i, 0.32)]);
    }
  }
}

export function inCrown(x: number, z: number, layout?: HarbourLayout): boolean {
  const plot = layout?.civic?.find(p => p.kind === "customs");
  if (!plot) return false;
  const dx = x - plot.position[0], dz = z - plot.position[2];
  const c = Math.cos(plot.rotationY), s = Math.sin(plot.rotationY);
  const u = c * dx - s * dz, back = -s * dx - c * dz;
  return Math.hypot(u - court.x, back - court.back) <= court.radius ||
    (Math.abs(u - court.x) < court.width / 2 && Math.abs(back - court.back + 0.75) < 5.25) ||
    halls.some(h => Math.abs(u - h.x) < h.span / 2 + 1 && Math.abs(back - h.back) < hallDepth / 2 + 1);
}

export function buildCrown(lamps?: LightsService, layout?: HarbourLayout): Mesh[] {
  const plot = layout?.civic?.find(p => p.kind === "customs");
  if (!plot) return [];
  const k = new Kit(), panes = new Kit();
  const box = k.box.bind(k), col = k.column.bind(k);
  const [x, y, z] = plot.position;
  const yaw = plot.rotationY, terrace = new Kit();
  terrace.place(x, y + 11, z, yaw);
  function place(u: number, back: number, angle = 0) {
    const foot = terrace.point([u, 0, -back]);
    for (const kit of [k, panes]) kit.place(...foot, yaw + angle);
  }
  function opening(x: number, floor: number, z: number, w: number, h: number) {
    const y = floor + KINDS.window.mount;
    const a = x - w / 2, b = x + w / 2, top = y + h / 2, sill = y - h / 2;
    // hb_window encodes lit level, warmth and opening kind in RGB.
    panes.face(0xffbaeb, [[a, sill, z], [b, sill, z], [b, top, z], [a, top, z]]);
    lamps?.add("window", panes.point([x, y, z]));
  }

  for (const { x, back, span, floor, bays, roof } of halls) {
    place(x, back);
    const half = span / 2, front = hallDepth / 2, bay = (span - 0.8) / bays;
    box(0, -0.8, 0, span, floor + 0.6, hallDepth, stone, ashlar);
    box(0, floor - 0.2, 0, span + 0.25, 0.2, hallDepth + 0.2, ivory);
    box(0, floor, -0.85, span - 0.6, 4.8, hallDepth - 1.7, ivory, 10);
    for (let i = 0; i <= bays; i++) {
      const u = (i - bays / 2) * bay;
      box(u, floor, front - 0.3, 0.25, 4.8, 0.25, cedar);
      if (i === bays) break;
      if (i === 1 || i === bays - 1) opening(u + bay / 2, floor, front - 1.65, 0.62 * bay, 2.5);
      else if (i === 0) box(u + bay / 2, floor, front - 1.68, 0.8 * bay, 3.65, 0.15, cedar, timber);
    }
    box(0, floor + 1, front - 0.24, span - 0.48, 0.15, 0.24, cedar);
    box(0, floor + 4.35, front - 0.3, span + 0.24, 0.36, 0.32, cedar);
    // Low hipped roof, with a flatter outer pitch and a continuous dark soffit.
    const h = floor + 4.95, a = half + 1, b = front + 1;
    box(0, h - 0.25, 0, a * 2, 0.25, b * 2, ink);
    const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
    const hip = (i: number, d: number, rise: number): P =>
      [corners[i][0] * (a - d), h + rise, corners[i][1] * (b - d)];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      k.face(roof, [hip(i, 0, 0), hip(j, 0, 0), hip(j, 1.25, 0.3), hip(i, 1.25, 0.3)], tile, 0.82);
      const slope = [hip(i, 1.25, 0.3), hip(j, 1.25, 0.3), hip(j, b, 1.85)];
      if (i % 2 === 0) slope.push(hip(i, b, 1.85));
      k.face(roof, slope, tile);
    }
    box(0, h + 1.72, 0, 2 * (a - b) + 0.68, 0.34, 0.44, slate);
  }

  // The tholos rises from a shaded gallery set into the hillside behind the upper lane.
  place(court.x, court.back);
  box(0, -0.7, 0.75, court.width, 1.85, 10.5, stone, ashlar);
  box(0, 1.15, 0.75, court.width + 0.3, 0.3, 10.8, ivory);
  box(0, 1.45, 0, 15.8, 5, 8.2, 0xe3b385, 10);
  for (let i = -2; i <= 2; i++) {
    const x = i * 3.2;
    if (i === -1 || i === 2) opening(x, 1.45, 4.15, 2.1, 2.45);
    else box(x, 1.45, 4.15, 2.5, 3.65, 0.22, i ? cedar : 0x473534, timber);
  }
  for (let i = -2.5; i <= 2.5; i++) {
    box(i * 3.2, 1.45, 5.65, 0.38, 4.5, 0.38, cedar, timber);
    box(i * 3.2, 5.38, 5.65, 0.93, 0.3, 0.54, clay);
  }
  box(0, 2.44, 5.72, 16.4, 0.21, 0.23, cedar);
  box(0, 5.68, 5.65, 18.65, 0.39, 0.53, cedar);
  box(0, 6.07, 1.2, 19.6, 0.28, 12, ink);
  const rim: P[] = [[-9.8, 6.35, 7.2], [9.8, 6.35, 7.2], [9.8, 6.35, -4.8], [-9.8, 6.35, -4.8]];
  const hip: P[] = [[-7.8, 7.15, 4.7], [7.8, 7.15, 4.7], [7.8, 7.15, -3], [-7.8, 7.15, -3]];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    k.face(slate, [rim[i], rim[j], hip[j], hip[i]], tile);
  }
  k.face(slate, hip, tile);
  col(0, 6.35, 0, 6.4, 0.95, stone, court.radius, 16);
  col(0, 7.3, 0, court.radius, 0.4, copper, court.radius, 16);
  col(0, 7.7, 0, court.radius, 0.3, ivory, court.radius + 0.14, 16);
  col(0, 8, 0, 4.9, 10, cedar, 4.9, 16);
  for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8;
    const x = 6.85 * Math.cos(angle), z = 6.85 * Math.sin(angle);
    col(x, 8, z, 0.48, 9.15, ivory, 0.36);
    col(x, 17.15, z, 0.36, 0.85, ivory, 0.74);
  }
  col(0, 18, 0, 7.8, 1.2, ivory, 8.2, 16);
  k.face(ink, Array.from({ length: 16 }, (_, i): P =>
    [7.8 * Math.cos(i * Math.PI / 8), 18, 7.8 * Math.sin(i * Math.PI / 8)]));
  col(0, 19.2, 0, 8.2, 0.5, clay, 8.5, 16);
  // Broad oxidised copper panels rise to a low, closed cap.
  const ribs = [[8.2, 19.7], [8, 21.5], [6.7, 24.3], [4.6, 26.3], [1.35, 27.6]];
  for (let i = 0; i < 16; i++) {
    const p = (j: number, [r, y]: number[]): P => [r * Math.cos(j * Math.PI / 8), y, r * Math.sin(j * Math.PI / 8)];
    for (let n = 1; n < ribs.length; n++) {
      const lo = ribs[n - 1], hi = ribs[n];
      k.face(copper, [p(i + 1, lo), p(i, lo), p(i, hi), p(i + 1, hi)], 12, i % 2 ? 1 : 0.89);
    }
  }
  col(0, 27.6, 0, 1.35, 0.45, brass, 1.2, 16);
  for (const i of [-3, -1, 0, 2]) {
    place(court.x, court.back, (i + 0.5) * Math.PI / 8);
    opening(0, 8, 4.84, 1.24, 3.85);
  }

  if (layout?.pharos) {
    k.place(...layout.pharos.position, layout.pharos.rotationY);
    // On the v2 portal landing, clear of the stair and the existing four braziers.
    const x = 3.5, z = 16.9, floor = 5.6;
    box(x, floor, z, 0.76, 0.32, 0.76, stone);
    box(x, floor + 0.32, z, 0.4, 1.1, 0.4, stone);
    box(x, floor + 1.42, z, 0.84, 0.12, 0.84, ink);
    for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3])
      box(x + dx, floor + 1.54, z + dz, 0.09, 0.64, 0.09, cedar);
    col(x, floor + 2.18, z, 0.86, 0.32, slate, 0.16, 8);
    lamps?.add("hearth", k.point([x, floor + 1.86, z]));
    plantPharos(k);
    for (const turn of [0, Math.PI / 2]) {
      k.place(...layout.pharos.position, layout.pharos.rotationY + turn);
      sunReliefs(k);
    }
  }
  return [k.mesh("island_crown"), panes.mesh("island_crown_windows", true)];
}
