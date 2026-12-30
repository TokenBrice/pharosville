/**
 * Pure v3 layout snapshots for the offline audio gates. Imports src/harbour/data/layout.json directly
 * (works in Node/tsx, Vitest and the browser's Vite dev server) and derives every snapshot's grounded
 * AmbienceInputs, listener (ear), downwind and beam constants from the live v3 coordinates — no copied
 * v1.6.0 capture numbers.
 *
 * The listener mirrors the Feeder's camera-ray rule (45 % from the preset's target toward the eye),
 * with the v3 island polygons, berths, lights, civic buildings, waterfalls and zones as sources.
 */
import layoutJson from "../../src/harbour/data/layout.json";
import type { AmbienceInputs } from "../../src/harbour/audio/ambience";
import { MONUMENT_TINT } from "../../src/harbour/audio/feed";
import { gust as gustAt } from "../../src/harbour/weather/gust";

type Vec2 = [number, number];
type Vec3 = [number, number, number];

interface CameraPresetLike { target: Vec3; distance: number; fovDeg: number; pitchDeg: number; yawDeg: number }
interface IslandLike {
  id: string;
  chain?: string | null;
  center: Vec2;
  maxElevation: number;
  bounds?: { min: Vec3; max: Vec3 };
  land?: Array<{ outer: Vec2[]; holes?: Vec2[][] }>;
}
interface WaterfallLike { id: string; top: Vec3; bottom: Vec3; mistOrigin?: Vec3 }
interface LayoutV3Like {
  version: number;
  seaLevel?: number;
  deckY?: number;
  quayY?: number;
  wind?: { bowHeadingRad?: number };
  camera: {
    presets: Record<string, CameraPresetLike>;
    minDistance?: number;
    maxDistance?: number;
    baseYawDeg?: number;
  };
  islands?: IslandLike[];
  island?: { coast?: Vec2[] };
  piers?: Array<{ berths?: Array<{ position: Vec3 }> }>;
  civic?: Array<{ kind: string; position: Vec3 }>;
  zones?: {
    shoals?: { polygon?: Vec2[] };
    wreckCove?: { polygon?: Vec2[]; bay?: Vec2[]; memorialArc?: Array<{ position: Vec3 }> };
    reserveAnchorage?: { polygon?: Vec2[] };
  };
  pharos?: { position: Vec3; rotationY?: number; platformSize?: number };
  landmarks?: Array<{ id: string; position: Vec3 }>;
  lights?: Array<{ kind: string; position: Vec3 }>;
  waterfalls?: WaterfallLike[];
  archipelago?: { digest?: string; portMonuments?: Array<{ position: Vec3; archetype: string }> };
}

const L = layoutJson as unknown as LayoutV3Like;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const round = (x: number, digits = 3) => {
  const p = 10 ** digits;
  return Math.round(x * p) / p;
};
const clean = (x: number) => (Math.abs(x) < 1e-12 ? 0 : round(x, 6));

/** Canonical JSON (sorted object keys, arrays in order, compact) used for the fallback digest. */
export function canonicalLayoutJson(value: unknown = layoutJson): string {
  const walk = (v: unknown): string => {
    if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
    if (Array.isArray(v)) return `[${v.map((x) => walk(x)).join(",")}]`;
    const obj = v as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${walk(obj[k])}`).join(",")}}`;
  };
  return walk(value);
}

// Small dependency-free SHA-256 (browser + Node) for the canonical-layout digest fallback.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  dv.setUint32(padded.length - 4, bitLen >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

/** SHA-256 of the canonical layout JSON (independent of key ordering / whitespace). */
export const LAYOUT_V3_CANONICAL_DIGEST = sha256Hex(canonicalLayoutJson(L));
/** The archipelago content digest when present, else the canonical JSON SHA-256. */
export const LAYOUT_V3_DIGEST = L.archipelago?.digest?.trim() || LAYOUT_V3_CANONICAL_DIGEST;

/** Pinned, non-circular digests of the approved layout v3 data (update only with a layout change review). */
export const PINNED_LAYOUT_V3_DIGEST = "d07f0658a44b62aa11f491ed37c715111b8655f14336bb29ec3b89f4632831cd";
export const PINNED_LAYOUT_V3_CANONICAL_DIGEST = "267fa772434ad38b1eced92c6782f3609ea795f36af89cd8467c2194e11087c2";

/**
 * Throw loudly unless the live layout matches the pinned digests (and, when
 * supplied, `expectedDigest` equals the live layout digest). Calling with no
 * argument still verifies both pinned constants — never quote the live values
 * back as their own expectation.
 */
export function verifyLayoutDigest(expectedDigest?: string): void {
  if (LAYOUT_V3_DIGEST !== PINNED_LAYOUT_V3_DIGEST) {
    throw new Error(`layout v3 digest mismatch: pinned ${PINNED_LAYOUT_V3_DIGEST}, live layout is ${LAYOUT_V3_DIGEST}`);
  }
  if (LAYOUT_V3_CANONICAL_DIGEST !== PINNED_LAYOUT_V3_CANONICAL_DIGEST) {
    throw new Error(`layout v3 canonical digest mismatch: pinned ${PINNED_LAYOUT_V3_CANONICAL_DIGEST}, live layout is ${LAYOUT_V3_CANONICAL_DIGEST}`);
  }
  if (expectedDigest !== undefined) {
    const expected = String(expectedDigest ?? "").trim();
    if (expected !== LAYOUT_V3_DIGEST) {
      throw new Error(`layout v3 digest mismatch: expected ${expected || "<empty>"}, live layout is ${LAYOUT_V3_DIGEST}`);
    }
  }
}

// --------------------------------------------------------------------------------------------- geometry

const hit: Vec2 = [0, 0];
function segDist(px: number, pz: number, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dz = b[1] - a[1], l = dx * dx + dz * dz;
  const t = l ? clamp(((px - a[0]) * dx + (pz - a[1]) * dz) / l, 0, 1) : 0;
  hit[0] = a[0] + t * dx;
  hit[1] = a[1] + t * dz;
  return Math.hypot(px - hit[0], pz - hit[1]);
}

function inside(px: number, pz: number, poly: readonly Vec2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > pz) !== (b[1] > pz) && px < ((b[0] - a[0]) * (pz - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

function nearest(x: number, z: number, pts: readonly Vec2[]): number {
  let d = Infinity;
  for (const p of pts) {
    const e = Math.hypot(p[0] - x, p[1] - z);
    if (e < d) { d = e; hit[0] = p[0]; hit[1] = p[1]; }
  }
  return d;
}

/** Area-weighted polygon centroid (falls back to the vertex mean for degenerate rings). */
export function polygonCentroid(poly: readonly Vec2[]): Vec2 {
  if (!poly.length) return [0, 0];
  let area = 0, cx = 0, cz = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const p = poly[i], q = poly[j];
    const f = p[0] * q[1] - q[0] * p[1];
    area += f;
    cx += (p[0] + q[0]) * f;
    cz += (p[1] + q[1]) * f;
  }
  if (Math.abs(area) < 1e-9) {
    return [poly.reduce((s, p) => s + p[0], 0) / poly.length, poly.reduce((s, p) => s + p[1], 0) / poly.length];
  }
  return [cx / (3 * area), cz / (3 * area)];
}

const behindOf = (dx: number, dz: number, fx: number, fz: number) => clamp(-(dx * fx + dz * fz) / (Math.hypot(dx, dz) + 40), 0, 1);

function ringArea(ring: readonly Vec2[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return a / 2;
}

function islandCentre(isl: IslandLike): Vec2 | null {
  if (isl.center && Number.isFinite(isl.center[0]) && Number.isFinite(isl.center[1])) return [isl.center[0], isl.center[1]];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of isl.land ?? []) for (const [x, z] of p.outer ?? []) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  return Number.isFinite(x0) && Number.isFinite(x1) && Number.isFinite(z0) && Number.isFinite(z1) ? [(x0 + x1) / 2, (z0 + z1) / 2] : null;
}

/** Forest anchor: area centroid of the island's largest outer land ring, matching feed.ts's islandTreeAnchor. */
function islandTreeAnchor(isl: IslandLike): Vec2 | null {
  let best: Vec2[] | null = null, bestArea = -1;
  for (const part of isl.land ?? []) {
    const outer = part.outer ?? [];
    if (!outer.length) continue;
    const area = Math.abs(ringArea(outer));
    if (area > bestArea) { bestArea = area; best = outer; }
  }
  return (best ? polygonCentroid(best) : null) ?? islandCentre(isl);
}

export function cragYawRad(rotationY: number | undefined, baseYawDeg = 0): number {
  return rotationY ?? (baseYawDeg * Math.PI) / 180;
}

const cragYaw = cragYawRad(L.pharos?.rotationY, L.camera.baseYawDeg);
const pharosPosition: Vec3 | null = L.pharos?.position ?? L.landmarks?.find((l) => l.id === "pharos")?.position ?? null;
const shoalsPoly = L.zones?.shoals?.polygon ?? [];
const covePoly = L.zones?.wreckCove?.polygon ?? [];
const vertexMean = (pts: readonly Vec2[]): Vec2 | null => {
  if (!pts.length) return null;
  let x = 0, z = 0;
  for (let i = 0; i < pts.length; i++) { x += pts[i][0]; z += pts[i][1]; }
  return [x / pts.length, z / pts.length];
};
const reefPoint = vertexMean(shoalsPoly);
// Wreck Cove listens at the memorial arc (its posts are the cove's centre of attention), mirroring feed.ts;
// fallback is the zone polygon's vertex mean.
const coveArc = L.zones?.wreckCove?.memorialArc ?? [];
const covePoint: Vec2 | null = (() => {
  if (coveArc.length) {
    let x = 0, z = 0;
    for (let i = 0; i < coveArc.length; i++) {
      x += coveArc[i].position[0];
      z += coveArc[i].position[2];
    }
    return [x / coveArc.length, z / coveArc.length] as Vec2;
  }
  return vertexMean(covePoly);
})();
const firePoint: Vec3 | null = pharosPosition ? [pharosPosition[0], pharosPosition[1] + (L.pharos ? 82 : 30), pharosPosition[2]] : null;
const civicAt = (kind: string): Vec3 | null => L.civic?.find((c) => c.kind === kind)?.position ?? null;
const mintPoint = (() => { const m = civicAt("mint"); return m ? [m[0], m[1] + 12, m[2]] as Vec3 : null; })();
const shipPoint = (() => { const s = civicAt("shipyard"); return s ? [s[0], s[1] + 4, s[2]] as Vec3 : null; })();
const burnPoint = (() => { const b = civicAt("burn"); return b ? [b[0], b[1] + 8, b[2]] as Vec3 : null; })();
const berths: Vec2[] = (L.piers ?? []).flatMap((p) => (p.berths ?? []).map((b) => [b.position[0], b.position[2]] as Vec2));
const townPoints: Vec2[] = (L.lights ?? []).filter((l) => l.kind === "window").map((l) => [l.position[0], l.position[2]] as Vec2);
const waterfallPoints: Vec3[] = (L.waterfalls ?? []).map((w) => w.mistOrigin ?? w.bottom ?? w.top);
const gardenIsland = (L.islands ?? []).find((i) => i.id === "stroll-garden");
const gardenHole = gardenIsland?.land?.flatMap((p) => p.holes ?? []).find((h) => h.length >= 3);
const gardenPoint = gardenHole ? vertexMean(gardenHole) : gardenIsland ? islandCentre(gardenIsland) : null;
const reservePoint = vertexMean(L.zones?.reserveAnchorage?.polygon ?? []);
const monuments = L.archipelago?.portMonuments ?? [];
const monumentPoints = monuments.map((m) => m.position);
const archPoints = (L.lights ?? []).filter((l) => l.kind === "arch_lamp").map((l) => l.position);
const treePoints: Vec2[] = (() => {
  const out: Vec2[] = [];
  if (gardenIsland) {
    const c = islandTreeAnchor(gardenIsland);
    if (c) out.push(c);
  }
  for (const isl of L.islands ?? []) {
    if (isl === gardenIsland || isl.id === "pharos-crag" || isl.id === "wreck-cove") continue;
    const c = islandTreeAnchor(isl);
    if (c) out.push(c);
  }
  return out;
})();
const landRings = (L.islands ?? []).flatMap((i) => (i.land ?? []).map((l) => ({ outer: l.outer, holes: l.holes ?? [] })));
if (L.island?.coast?.length) landRings.push({ outer: L.island.coast, holes: [] });

const minDistance = L.camera.minDistance ?? 90;
const maxDistance = L.camera.maxDistance ?? 1150;
const bow = L.wind?.bowHeadingRad ?? 0;
const downwind: Vec2 = [clean(-Math.sin(bow)), clean(-Math.cos(bow))];
const maxElevation = Math.max(1, ...(L.islands ?? []).map((i) => i.maxElevation ?? 0));
const beamPeriod = 12;
const beamReach = clamp01((pharosPosition?.[1] ?? 0) / maxElevation);
const digestPhase = parseInt(LAYOUT_V3_DIGEST.slice(0, 8), 16) || 0;
const baseGustT0 = round((digestPhase / 0xffffffff) * 24, 3);

function ambienceInputs(target: Vec3, eye: Vec3, yawRad: number, gustT0: number): { inputs: AmbienceInputs; zoom: number; right: Vec2; forward: Vec2; ear: Vec3 } {
  const ear: Vec3 = [
    target[0] + (eye[0] - target[0]) * 0.45,
    target[1] + (eye[1] - target[1]) * 0.45,
    target[2] + (eye[2] - target[2]) * 0.45,
  ];
  const [lx, ly, lz] = ear;
  const right: Vec2 = [Math.cos(yawRad), -Math.sin(yawRad)];
  const forward: Vec2 = [-Math.sin(yawRad), -Math.cos(yawRad)];
  const near = (dg: number, h: number, ref: number) => Math.min(1, (ref * ref) / (dg * dg + h * h + 1));
  const pan = (x: number, z: number) => clamp(((x - lx) * right[0] + (z - lz) * right[1]) / (Math.hypot(x - lx, z - lz) + 40), -1, 1);
  const back = (x: number, z: number) => behindOf(x - lx, z - lz, forward[0], forward[1]);
  let dc = Infinity, cx = lx, cz = lz, onLand = false;
  for (const ring of landRings) {
    const outer = ring.outer;
    if (outer.length > 2 && inside(lx, lz, outer) && !ring.holes.some((h) => h.length > 2 && inside(lx, lz, h))) onLand = true;
    // Ocean surf follows outer coasts only (feed.ts parity); the koi lagoon has its own garden proximity.
    for (let i = 0; i < outer.length; i++) {
      const d = segDist(lx, lz, outer[i], outer[(i + 1) % outer.length]);
      if (d < dc) { dc = d; cx = hit[0]; cz = hit[1]; }
    }
  }
  let db = Infinity;
  for (const b of berths) db = Math.min(db, Math.hypot(b[0] - lx, b[1] - lz));
  const dist = Math.hypot(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]);
  const zoom = Math.sqrt(clamp01((dist - minDistance) / (maxDistance - minDistance)));
  const panel = (p: Vec3 | null, ref: number, yOff = 0) => p ? near(Math.hypot(p[0] - lx, p[2] - lz), ly - (p[1] + yOff), ref) : 0;
  const townDist = townPoints.length ? nearest(lx, lz, townPoints) : Infinity;
  const townPan = townPoints.length ? pan(hit[0], hit[1]) : 0;
  const townBack = townPoints.length ? back(hit[0], hit[1]) : 0;
  const treeDist = treePoints.length ? nearest(lx, lz, treePoints) : Infinity;
  const treePan = treePoints.length ? pan(hit[0], hit[1]) : 0;
  const nearest3 = (pts: readonly Vec3[], ref: number) => {
    let best = -1, bd = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const dd = Math.hypot(p[0] - lx, p[2] - lz);
      if (dd < bd) { bd = dd; best = i; }
    }
    const point = pts[best];
    return point ? { near: near(bd, ly - point[1], ref), pan: pan(point[0], point[2]), index: best } : null;
  };
  const wf = nearest3(waterfallPoints, 140);
  const other = wf && waterfallPoints.length > 1 ? waterfallPoints[wf.index === 0 ? 1 : 0] : null;
  const waterfallNear = wf?.near ?? 0;
  const totalNear = waterfallNear + panel(other, 140);
  const gardenNear = gardenPoint ? near(Math.hypot(gardenPoint[0] - lx, gardenPoint[1] - lz), ly, 120) : 0;
  const gardenPan = gardenPoint ? pan(gardenPoint[0], gardenPoint[1]) : 0;
  const reserveNear = reservePoint ? near(Math.hypot(reservePoint[0] - lx, reservePoint[1] - lz), ly, 160) : 0;
  const reservePan = reservePoint ? pan(reservePoint[0], reservePoint[1]) : 0;
  const monument = nearest3(monumentPoints, 140);
  const shore = landRings.length ? near(dc, ly, 150) : 0.4;
  const landNear = onLand ? near(0, ly, 170) : 0.4 * shore;
  const inputs: AmbienceInputs = {
    zoom,
    wind: 0.35,
    sea: [0.1, 0.35, 0, 0.8],
    seaAvailable: true,
    fog: 0,
    night: 0,
    hour: 11.5,
    clock: 11,
    shore,
    shorePan: landRings.length ? pan(cx, cz) : 0,
    harbour: berths.length ? near(db, ly, 120) : 0.3,
    reef: reefPoint ? near(Math.hypot(reefPoint[0] - lx, reefPoint[1] - lz), ly, 160) : 0,
    reefPan: reefPoint ? pan(reefPoint[0], reefPoint[1]) : 0,
    reefBack: reefPoint ? back(reefPoint[0], reefPoint[1]) : 0,
    fire: firePoint ? near(Math.hypot(firePoint[0] - lx, firePoint[2] - lz), ly - firePoint[1], 70) : 0,
    firePan: firePoint ? pan(firePoint[0], firePoint[2]) : 0,
    mint: panel(mintPoint, 80),
    mintPan: mintPoint ? pan(mintPoint[0], mintPoint[2]) : 0,
    mintRate: mintPoint ? 0.5 : 0,
    mintAvailable: !!mintPoint,
    mintBack: mintPoint ? back(mintPoint[0], mintPoint[2]) : 0,
    burn: panel(burnPoint, 70),
    burnPan: burnPoint ? pan(burnPoint[0], burnPoint[2]) : 0,
    burnBack: burnPoint ? back(burnPoint[0], burnPoint[2]) : 0,
    burnRate: burnPoint ? 0.5 : 0,
    cove: covePoint ? near(Math.hypot(covePoint[0] - lx, covePoint[1] - lz), ly, 120) : 0,
    covePan: covePoint ? pan(covePoint[0], covePoint[1]) : 0,
    ship: panel(shipPoint, 80),
    shipPan: shipPoint ? pan(shipPoint[0], shipPoint[2]) : 0,
    shipBack: shipPoint ? back(shipPoint[0], shipPoint[2]) : 0,
    rain: 0,
    snow: 0,
    wet: 0,
    storm: 0,
    gust: 0.2,
    paw: gustAt(lx, lz, gustT0, downwind[0], downwind[1]),
    spring: 0,
    summer: 0,
    autumn: 1,
    winter: 0,
    snowCover: 0,
    town: townPoints.length ? near(townDist, ly, 120) : 0,
    townPan,
    townBack,
    trees: treePoints.length ? near(treeDist, ly, 140) : 0,
    treesPan: treePan,
    land: landNear,
    reduced: false,
    lean: false,
    attention: 1,
    deepAttention: 1,
    shoreBack: landRings.length ? back(cx, cz) : 0,
    waterfall: waterfallNear,
    waterfallPan: wf?.pan ?? 0,
    ...(other && {
      waterfallPan2: pan(other[0], other[2]),
      waterfallBalance: totalNear > 1e-6 ? waterfallNear / totalNear : 0.5,
    }),
    garden: gardenNear,
    gardenPan,
    reserve: reserveNear,
    reservePan,
    monument: monument?.near ?? 0,
    monumentPan: monument?.pan ?? 0,
    monumentTint: monument ? MONUMENT_TINT[monuments[monument.index].archetype] ?? 0 : 0,
    arch: nearest3(archPoints, 60)?.near ?? 0,
    precipGate: 0,
    recovery: false,
    dewsKnown: true,
    psiLit: true,
    pegCurrent: true,
  };
  return { inputs, zoom, right, forward, ear };
}

export interface V3BeamConstants {
  period: number;
  reach: number;
  bearingRad: number;
  heading0Rad: number;
  firstCrossingSec: number;
  firstBreathSec: number;
}

export interface V3Snapshot {
  name: SnapshotName;
  kind: "preset" | "focus";
  preset: string | null;
  target: Vec3;
  eye: Vec3;
  ear: Vec3;
  zoom: number;
  right: Vec2;
  forward: Vec2;
  /** Layout heading of the Pharos Crag focus camera, in radians. */
  cragYaw: number;
  downwind: Vec2;
  gustT0: number;
  beam: V3BeamConstants;
  inputs: AmbienceInputs;
  focus: { id: string; label: string; position: Vec2; waterfall?: WaterfallLike } | null;
  layoutDigest: string;
}

export const SNAPSHOT_NAMES = ["heart", "overview", "waterline", "stroll-garden", "wreck-cove", "pharos-crag"] as const;
export type SnapshotName = (typeof SNAPSHOT_NAMES)[number];

function beamFor(ear: Vec3): V3BeamConstants {
  const hx = pharosPosition?.[0] ?? 0, hz = pharosPosition?.[2] ?? 0;
  const bearingRaw = Math.atan2(ear[0] - hx, ear[2] - hz);
  const bearingRad = Math.abs(bearingRaw) < 1e-12 ? 0 : round(bearingRaw, 6);
  const heading0Raw = L.pharos?.rotationY ?? 0;
  const heading0Rad = Math.abs(heading0Raw) < 1e-12 ? 0 : round(heading0Raw, 6);
  const omega = (2 * Math.PI) / beamPeriod;
  const wrapped = (((bearingRad - heading0Rad) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const firstCrossingSec = round(wrapped / omega, 3);
  const firstBreathSec = round(firstCrossingSec < 2 ? firstCrossingSec + beamPeriod : firstCrossingSec, 3);
  return { period: beamPeriod, reach: round(beamReach, 4), bearingRad, heading0Rad, firstCrossingSec, firstBreathSec };
}

function presetSnapshot(name: SnapshotName, presetNames: string[]): V3Snapshot {
  const presetName = presetNames.find((p) => L.camera.presets[p]) ?? presetNames[0];
  const p = L.camera.presets[presetName];
  if (!p) throw new Error(`layout v3 is missing camera preset ${presetName} for snapshot ${name}`);
  const yaw = (p.yawDeg * Math.PI) / 180, pitch = (p.pitchDeg * Math.PI) / 180;
  const target: Vec3 = [p.target[0], p.target[1], p.target[2]];
  const eye: Vec3 = [
    target[0] + Math.sin(yaw) * Math.cos(pitch) * p.distance,
    target[1] + Math.sin(pitch) * p.distance,
    target[2] + Math.cos(yaw) * Math.cos(pitch) * p.distance,
  ];
  const a = ambienceInputs(target, eye, yaw, baseGustT0);
  return {
    name, kind: "preset", preset: presetName, target, eye, ear: a.ear, zoom: a.zoom, right: a.right, forward: a.forward,
    cragYaw, downwind: [downwind[0], downwind[1]], gustT0: baseGustT0, beam: beamFor(eye), inputs: a.inputs, focus: null,
    layoutDigest: LAYOUT_V3_DIGEST,
  };
}

function focusSnapshot(name: SnapshotName, id: string, label: string, anchor: Vec2, anchorY: number, yaw: number, pitchDeg: number, distance: number, waterfall?: WaterfallLike): V3Snapshot {
  const pitch = (pitchDeg * Math.PI) / 180;
  const target: Vec3 = [anchor[0], anchorY, anchor[1]];
  const eye: Vec3 = [
    target[0] + Math.sin(yaw) * Math.cos(pitch) * distance,
    target[1] + Math.sin(pitch) * distance,
    target[2] + Math.cos(yaw) * Math.cos(pitch) * distance,
  ];
  const gustT0 = round((baseGustT0 + Math.abs(anchor[0] + anchor[1]) * 0.017) % 24, 3);
  const a = ambienceInputs(target, eye, yaw, gustT0);
  return {
    name, kind: "focus", preset: null, target, eye, ear: a.ear, zoom: a.zoom, right: a.right, forward: a.forward,
    cragYaw, downwind: [downwind[0], downwind[1]], gustT0, beam: beamFor(eye), inputs: a.inputs,
    focus: { id, label, position: [round(anchor[0], 3), round(anchor[1], 3)], ...(waterfall ? { waterfall } : {}) },
    layoutDigest: LAYOUT_V3_DIGEST,
  };
}

function spanOf(island: IslandLike | undefined): number {
  if (!island) return 0;
  if (island.bounds) return Math.max(island.bounds.max[0] - island.bounds.min[0], island.bounds.max[2] - island.bounds.min[2]);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const l of island.land ?? []) for (const p of l.outer) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]);
  }
  return Number.isFinite(minX) ? Math.max(maxX - minX, maxZ - minZ) : 0;
}

function buildSnapshots(): Record<SnapshotName, V3Snapshot> {
  const heart = presetSnapshot("heart", ["heart", "passage", "overview", "atlas"]);
  const overview = presetSnapshot("overview", ["atlas", "overview", "heart"]);
  const waterline = presetSnapshot("waterline", ["waterline", "heart", "atlas", "overview"]);

  // Stroll Garden: the island's own centre and its waterfall (the feature's bearing sets the camera yaw).
  const gardenIsland = L.islands?.find((i) => i.id === "stroll-garden");
  const gardenCenter: Vec2 = gardenIsland?.center ?? polygonCentroid(landRings[0]?.outer ?? [[0, 0]]);
  const gardenWaterfall = L.waterfalls?.find((w) => w.id === "garden") ?? L.waterfalls?.[0];
  const gardenSpan = spanOf(gardenIsland) || 120;
  const gardenYaw = gardenWaterfall ? Math.atan2(gardenWaterfall.top[0] - gardenCenter[0], gardenWaterfall.top[2] - gardenCenter[1]) : (L.camera.baseYawDeg ?? 0) * (Math.PI / 180);
  const gardenTargetY = (L.seaLevel ?? 0) + maxElevationOf(gardenIsland) * 0.4;
  const gardenPitch = clamp((Math.atan2(maxElevationOf(gardenIsland), gardenSpan * 0.45 * 0.35) * 180) / Math.PI, 12, 45);
  const strollGarden = focusSnapshot("stroll-garden", "stroll-garden", "Stroll Garden", gardenCenter, gardenTargetY, gardenYaw, gardenPitch, gardenSpan * 0.45, gardenWaterfall);

  // Wreck Cove: the memorial arc's mean (feed.ts parity), falling back to the zone vertex mean.
  const coveIsland = L.islands?.find((i) => i.id === "wreck-cove");
  const coveAnchor: Vec2 = covePoint ?? coveIsland?.center ?? polygonCentroid(landRings[0]?.outer ?? [[0, 0]]);
  const coveSpan = spanOf(coveIsland) || 200;
  const ph = pharosPosition ?? [coveAnchor[0] + 1, 0, coveAnchor[1]];
  const coveYaw = Math.atan2(ph[0] - coveAnchor[0], ph[2] - coveAnchor[1]);
  const covePitch = clamp((Math.atan2(maxElevationOf(coveIsland) || 10, coveSpan * 0.35 * 0.35) * 180) / Math.PI, 12, 45);
  const wreckCove = focusSnapshot("wreck-cove", "wreck-cove", "Wreck Cove", coveAnchor, L.seaLevel ?? 0, coveYaw, covePitch, coveSpan * 0.35);

  // Pharos Crag: the pharos.position itself.
  const cragIsland = L.islands?.find((i) => i.id === "pharos-crag");
  const pharosPos: Vec3 = pharosPosition ?? [0, 0, 0];
  const cragAnchor: Vec2 = [pharosPos[0], pharosPos[2]];
  const cragSpan = spanOf(cragIsland) || 140;
  const cragPitch = clamp((Math.atan2(maxElevationOf(cragIsland) || pharosPos[1], cragSpan * 0.45 * 0.35) * 180) / Math.PI, 12, 45);
  const pharosCrag = focusSnapshot("pharos-crag", "pharos-crag", "Pharos Crag", cragAnchor, pharosPos[1], cragYaw, cragPitch, cragSpan * 0.45);

  return { heart, overview, waterline, "stroll-garden": strollGarden, "wreck-cove": wreckCove, "pharos-crag": pharosCrag };
}

function maxElevationOf(island: IslandLike | undefined): number {
  return island?.maxElevation ?? 12;
}

export const V3_SNAPSHOTS: Record<SnapshotName, V3Snapshot> = buildSnapshots();

/** A compact receipt printed by `audio:snapshot -- --json` and written by `mix-report --snapshot`. */
export function snapshotReceipt(): Record<string, unknown> {
  return {
    schema: "pharosville.audio.v3-snapshots/1",
    digest: LAYOUT_V3_DIGEST,
    canonicalDigest: LAYOUT_V3_CANONICAL_DIGEST,
    layoutVersion: L.version,
    seaLevel: L.seaLevel ?? 0,
    downwind,
    beam: { period: beamPeriod, reach: round(beamReach, 4) },
    snapshots: Object.fromEntries((Object.entries(V3_SNAPSHOTS) as Array<[SnapshotName, V3Snapshot]>).map(([name, s]) => [name, {
      kind: s.kind, preset: s.preset, target: s.target, eye: s.eye, ear: s.ear, zoom: s.zoom, downwind: s.downwind, gustT0: s.gustT0,
      cragYaw: s.cragYaw, beam: s.beam, focus: s.focus,
      inputs: {
        waterfallPan2: s.inputs.waterfallPan2, waterfallBalance: s.inputs.waterfallBalance,
        monumentTint: s.inputs.monumentTint, arch: s.inputs.arch,
      },
    }])),
  };
}

const isMain = typeof process !== "undefined" && Array.isArray(process.argv)
  && /(?:^|[/\\])v3-snapshots\.(?:mts|mjs|ts|js)$/.test(process.argv[1] ?? "");
if (isMain) {
  verifyLayoutDigest(LAYOUT_V3_DIGEST);
  const receipt = snapshotReceipt();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(receipt, null, 2));
  } else {
    console.log(`layout v3 digest: ${LAYOUT_V3_DIGEST}`);
    for (const name of SNAPSHOT_NAMES) {
      const s = V3_SNAPSHOTS[name];
      console.log(`${name.padEnd(13)} ${s.kind.padEnd(6)} preset=${String(s.preset ?? "-").padEnd(9)} ear=[${s.ear.map((v) => round(v, 1)).join(", ")}] zoom=${round(s.zoom, 3)} beam=${s.beam.period}s/${s.beam.reach}`);
    }
  }
}
