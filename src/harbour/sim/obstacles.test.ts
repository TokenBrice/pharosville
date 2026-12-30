import { describe, expect, it } from "vitest";
import layoutJson from "../data/layout.json";
import type { HarbourLayout, Vec2 } from "../layout/types";
import {
  buildHardEdgeIndex, bridgePierPolygons, hardSolids, isArchipelagoV3, landPolygons, navDomain,
} from "./archipelago";
import { buildSimLayout } from "./layout-graph";
import {
  buildObstacleField, clearance, coastDistance, copyObstacleFieldData, hullClearance,
  restoreKeepOffField, restoreObstacleField, type CoastGrid, type ObstacleField,
} from "./obstacles";
import { loadCoast } from "./test-coast";

const CELL = 2;

/** The original per-polygon scratch rasteriser, kept verbatim as the golden reference. */
function legacyFillPolygon(mask: Uint8Array, nx: number, nz: number, poly: readonly Vec2[], f: ObstacleField, value: number): void {
  if (poly.length < 3) return;
  const px = poly.map((p) => (p[0] - f.minX) / f.cell), pz = poly.map((p) => (p[1] - f.minZ) / f.cell);
  let z0 = Infinity, z1 = -Infinity;
  for (const z of pz) { z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const xs: number[] = [];
  for (let j = Math.max(0, Math.floor(z0)); j <= Math.min(nz - 1, Math.ceil(z1)); j++) {
    const zc = j + 0.5;
    xs.length = 0;
    for (let k = 0, m = poly.length - 1; k < poly.length; m = k++) {
      const za = pz[m], zb = pz[k];
      if ((za <= zc && zb > zc) || (zb <= zc && za > zc)) xs.push(px[m] + ((zc - za) / (zb - za)) * (px[k] - px[m]));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let i = Math.max(0, Math.ceil(xs[k] - 0.5)); i <= Math.min(nx - 1, Math.floor(xs[k + 1] - 0.5)); i++) mask[j * nx + i] = value;
    }
  }
}

function legacyStampCapsule(mask: Uint8Array, f: ObstacleField, a: Vec2, b: Vec2, radius: number): void {
  const r = radius / f.cell;
  const ax = (a[0] - f.minX) / f.cell, az = (a[1] - f.minZ) / f.cell, bx = (b[0] - f.minX) / f.cell, bz = (b[1] - f.minZ) / f.cell;
  const i0 = Math.max(0, Math.floor(Math.min(ax, bx) - r - 1)), i1 = Math.min(f.nx - 1, Math.ceil(Math.max(ax, bx) + r + 1));
  const j0 = Math.max(0, Math.floor(Math.min(az, bz) - r - 1)), j1 = Math.min(f.nz - 1, Math.ceil(Math.max(az, bz) + r + 1));
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const cx = i + 0.5, cz = j + 0.5;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((cx - ax) * dx + (cz - az) * dz) / l2)) : 0;
    if (Math.hypot(cx - ax - dx * t, cz - az - dz * t) <= r + 0.35) mask[j * f.nx + i] = 1;
  }
}

function legacyChamfer(mask: Uint8Array, nx: number, nz: number): Float32Array {
  const INF = 1e9;
  const d = new Float32Array(nx * nz);
  for (let k = 0; k < d.length; k++) d[k] = mask[k] ? 0 : INF;
  const a = 1, b = Math.SQRT2;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    let v = d[k];
    if (i > 0) v = Math.min(v, d[k - 1] + a);
    if (j > 0) {
      v = Math.min(v, d[k - nx] + a);
      if (i > 0) v = Math.min(v, d[k - nx - 1] + b);
      if (i < nx - 1) v = Math.min(v, d[k - nx + 1] + b);
    }
    d[k] = v;
  }
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i;
    let v = d[k];
    if (i < nx - 1) v = Math.min(v, d[k + 1] + a);
    if (j < nz - 1) {
      v = Math.min(v, d[k + nx] + a);
      if (i < nx - 1) v = Math.min(v, d[k + nx + 1] + b);
      if (i > 0) v = Math.min(v, d[k + nx - 1] + b);
    }
    d[k] = v;
  }
  return d;
}

function legacyBuildObstacleField(layout: HarbourLayout, coast: CoastGrid | null = null): ObstacleField | null {
  const isl = layout.island;
  const v3 = isArchipelagoV3(layout);
  const hasGeometry = coast != null || (isl?.coast?.length ?? 0) >= 3 || (layout.piers ?? []).some((p) => (p.segments ?? []).length > 0) || (v3 && hardSolids(layout).length > 0);
  if (!hasGeometry || !layout.bounds) return null;
  const pad = 160;
  const minX = layout.bounds.min[0] - pad, minZ = layout.bounds.min[2] - pad;
  const nx = Math.ceil((layout.bounds.max[0] + pad - minX) / CELL), nz = Math.ceil((layout.bounds.max[2] + pad - minZ) / CELL);
  const f: ObstacleField = { minX, minZ, cell: CELL, nx, nz, dist: new Float32Array(0), coast };
  const mask = new Uint8Array(nx * nz);
  if (coast) {
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      if (coastDistance(coast, minX + (i + 0.5) * CELL, minZ + (j + 0.5) * CELL) < 0.5) mask[j * nx + i] = 1;
    }
  } else {
    const polys = (v: unknown): Vec2[][] => (!Array.isArray(v) || v.length === 0 ? [] : Array.isArray((v as unknown[][])[0]?.[0]) ? (v as Vec2[][]) : [v as Vec2[]]);
    for (const poly of polys(isl?.coast)) legacyFillPolygon(mask, nx, nz, poly, f, 1);
    for (const poly of polys(isl?.bay)) legacyFillPolygon(mask, nx, nz, poly, f, 0);
    for (const line of [isl?.breakwater, isl?.mole]) {
      if (!Array.isArray(line)) continue;
      for (let i = 1; i < line.length; i++) legacyStampCapsule(mask, f, line[i - 1], line[i], 4.5);
    }
  }
  if (v3) {
    const solid = new Uint8Array(nx * nz);
    for (const p of [...landPolygons(layout), ...bridgePierPolygons(layout)]) {
      const one = new Uint8Array(nx * nz);
      legacyFillPolygon(one, nx, nz, p.outer, f, 1);
      for (const h of p.holes) legacyFillPolygon(one, nx, nz, h, f, 0);
      for (let k = 0; k < one.length; k++) if (one[k]) solid[k] = 1;
    }
    const dom = navDomain(layout);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (solid[k]) { mask[k] = 1; continue; }
      if (dom) {
        const x = f.minX + (i + 0.5) * f.cell, z = f.minZ + (j + 0.5) * f.cell;
        if (x < dom[0] || x > dom[2] || z < dom[1] || z > dom[3]) mask[k] = 1;
      }
    }
    f.edges = buildHardEdgeIndex(hardSolids(layout));
    f.domain = dom;
  }
  for (const p of layout.piers ?? []) for (const s of p.segments ?? []) if (!(coast && s.kind === "quay")) legacyStampCapsule(mask, f, s.a, s.b, Math.max(0.6, s.width / 2));
  for (const row of layout.zones?.farPorts?.rows ?? []) for (let i = 1; i < (row.line?.length ?? 0); i++) legacyStampCapsule(mask, f, row.line[i - 1], row.line[i], 1.4);
  const d = legacyChamfer(mask, nx, nz);
  for (let k = 0; k < d.length; k++) d[k] = mask[k] ? 0 : (d[k] - 0.5) * CELL;
  f.dist = d;
  return f;
}

function sameBits(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  const av = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), bv = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < av.length; i++) if (av[i] !== bv[i]) return false;
  return true;
}

const realCoast = () => loadCoast(layoutJson as unknown as HarbourLayout);

describe("single-buffer bbox archipelago rasteriser", () => {
  it("matches the legacy per-polygon obstacle field bit-for-bit on the shipped v3 layout", async () => {
    const layout = layoutJson as unknown as HarbourLayout;
    expect(layout.version).toBe(3);
    const coast = await realCoast();
    for (const c of [coast, null]) {
      const expected = legacyBuildObstacleField(layout, c)!;
      const actual = buildObstacleField(layout, c)!;
      expect(actual.minX).toBe(expected.minX); expect(actual.minZ).toBe(expected.minZ);
      expect(actual.cell).toBe(expected.cell); expect(actual.nx).toBe(expected.nx); expect(actual.nz).toBe(expected.nz);
      expect(sameBits(actual.dist, expected.dist), `dist bit-identical (coast=${c !== null})`).toBe(true);
      expect(actual.edges?.count).toBe(expected.edges?.count);
      expect(actual.domain).toEqual(expected.domain);
    }
  }, 30_000);

  it("keeps committed land where a later polygon's hole overlaps it", () => {
    const rect = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    const layout = {
      version: 3,
      bounds: { min: [-50, 0, -50], max: [50, 10, 50] },
      sea: { bounds: [-50, -50, 50, 50] },
      islands: [
        { id: "first", land: [{ outer: rect(-10, -10, 10, 10), holes: [] }] },
        { id: "second", land: [{ outer: rect(-2, -20, 20, 20), holes: [rect(-4, -4, 4, 4)] }] },
      ],
      bridges: [],
    } as unknown as HarbourLayout;
    const expected = legacyBuildObstacleField(layout, null)!;
    const actual = buildObstacleField(layout, null)!;
    expect(sameBits(actual.dist, expected.dist)).toBe(true);
    // Cell centre (1, 1) lies in both the first polygon and the second polygon's hole.
    expect(clearance(actual, 1, 1)).toBe(0);
  });

  it("injects transferred obstacle fields without re-rasterising and reconstructs identical closures", async () => {
    const layout = layoutJson as unknown as HarbourLayout;
    const coast = await realCoast();
    const reference = buildSimLayout(layout, coast);
    expect(reference.field?.dist).toBeTruthy(); expect(reference.keepOff?.dist).toBeTruthy();
    const precomputed = { field: copyObstacleFieldData(reference.field!), keepOff: copyObstacleFieldData(reference.keepOff!) };
    // Restoring a copy is exact; buildSimLayout binds the injected arrays directly (no field build).
    expect(sameBits(precomputed.field.dist, reference.field!.dist)).toBe(true);
    expect(sameBits(precomputed.keepOff.dist, reference.keepOff!.dist)).toBe(true);
    expect(restoreObstacleField(layout, coast, precomputed.field).edges?.count).toBe(reference.field!.edges?.count);
    expect(restoreKeepOffField(precomputed.keepOff).domain).toBeNull();
    const injected = buildSimLayout(layout, coast, precomputed);
    expect(injected.field!.dist).toBe(precomputed.field.dist);
    expect(injected.keepOff!.dist).toBe(precomputed.keepOff.dist);
    expect(sameBits(injected.field!.dist, reference.field!.dist)).toBe(true);
    expect(sameBits(injected.keepOff!.dist, reference.keepOff!.dist)).toBe(true);
    expect(injected.slots.length).toBe(reference.slots.length);
    expect(injected.graph.n).toBe(reference.graph.n);
    expect(injected.whereOf("Ethereum")).toBe(reference.whereOf("Ethereum"));
    for (const [x, z] of [[0, 0], [-235, -180], [361, 117], [100, 300], [700, 700], [-600, 200]]) {
      expect(injected.hard(x, z)).toBe(reference.hard(x, z));
      expect(clearance(injected.field!, x, z)).toBe(clearance(reference.field!, x, z));
      expect(clearance(injected.keepOff!, x, z)).toBe(clearance(reference.keepOff!, x, z));
    }
  }, 30_000);
});

describe("pier deck buckets", () => {
  it("finds a translated deck wherever it lies, not just inside the packed-key range", () => {
    for (const z of [0, 65_536, -65_536]) {
      const pier = { id: "p", chain: "Test", kind: "finger", gate: [4, z], berths: [], berthCounts: {}, segments: [{ a: [0, z], b: [8, z], width: 4, kind: "finger" }] };
      const L = buildSimLayout({ piers: [pier] } as unknown as HarbourLayout);
      expect(L.field, String(z)).toBeNull();
      expect(L.hard(4, z), String(z)).toBe(-2);
      expect(L.hard(4, z + 10), String(z)).toBe(8);
    }
  });
});

describe("non-finite poses", () => {
  it("never read as clear, while water outside the grids still does", async () => {
    const layout = layoutJson as unknown as HarbourLayout, coast = await realCoast(), f = buildSimLayout(layout, coast).field!;
    expect(clearance(f, 1e6, 0)).toBe(1e3);
    expect(coastDistance(coast, 1e6, 0)).toBeGreaterThan(0);
    for (const [x, z] of [[NaN, 0], [0, NaN], [Infinity, 0], [0, -Infinity]]) {
      expect(clearance(f, x, z)).toBe(-Infinity);
      expect(coastDistance(coast, x, z)).toBe(-Infinity);
      expect(hullClearance(() => 50, x, z, 0, 13, 4)).toBe(-Infinity);
    }
    expect(hullClearance(() => 50, 0, 0, NaN, 13, 4)).toBe(-Infinity);
    expect(hullClearance(() => NaN, 0, 0, 0, 13, 4)).toBe(-Infinity);
    // one unreadable station among clear ones
    expect(hullClearance((_x, z) => (z > 5 ? NaN : 50), 0, 0, 0, 13, 4)).toBe(-Infinity);
    expect(hullClearance(() => 50, 0, 0, 0, 13, 4)).toBe(50);
  });
});
