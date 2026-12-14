import { describe, expect, it } from "vitest";
import {
  BVH_V2_HEADER_BYTES,
  BVH_V2_NODE_BYTES,
  BVH_V2_TRI_BYTES,
  buildOcclusionBVH,
  deserializeOcclusionBVH,
  raycastOcclusionBVH,
  segmentOccludedByBVH,
  serializeOcclusionBVH,
  sweepSphereOcclusionBVH,
} from "./bvh";

function quad(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
): number[] {
  return [ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz];
}

describe("OcclusionBVH", () => {
  it("allows picking rays cleanly beneath an overhead arch while blocking solid piers and deck", () => {
    // Simple arch across x ∈ [-30, 30] at z = 0: deck sits at y ∈ [30, 34], piers at x ∈ [-36,-28] and [28,36]
    const tris = new Float32Array([
      // Overhead deck front face at z = 0, y = 30..34
      ...quad(-36, 30, 0, 36, 30, 0, 36, 34, 0, -36, 34, 0),
      // Left pier y = 0..30
      ...quad(-36, 0, 0, -28, 0, 0, -28, 30, 0, -36, 30, 0),
      // Right pier y = 0..30
      ...quad(28, 0, 0, 36, 0, 0, 36, 30, 0, 28, 30, 0),
    ]);
    const bvh = buildOcclusionBVH(tris);

    // Ray through the open arch opening (x = 0, y = 12) from z = +80 to ship at z = -40: UNOCCLUDED
    expect(segmentOccludedByBVH(bvh, 0, 12, 80, 0, 12, -40)).toBe(false);
    // Ray hitting the overhead deck (y = 32): OCCLUDED
    expect(segmentOccludedByBVH(bvh, 0, 32, 80, 0, 32, -40)).toBe(true);
    // Ray hitting the left pier (x = -32, y = 10): OCCLUDED
    expect(segmentOccludedByBVH(bvh, -32, 10, 80, -32, 10, -40)).toBe(true);
  });

  it("round-trips binary serialization bit-identically and computes swept-sphere clearance", () => {
    const tris = new Float32Array(quad(-10, 0, 0, 10, 0, 0, 10, 20, 0, -10, 20, 0));
    const bvh = buildOcclusionBVH(tris);
    const decoded = deserializeOcclusionBVH(serializeOcclusionBVH(bvh));
    expect(decoded.triangleCount).toBe(2);
    const hit = raycastOcclusionBVH(decoded, 0, 10, 50, 0, 0, -1, 100);
    expect(hit?.distance).toBeCloseTo(50, 4);

    // Swept sphere from z=-20 to z=+20 with radius 2 stops just before wall at z=0
    const safeFrac = sweepSphereOcclusionBVH(decoded, 0, 10, -20, 0, 10, 20, 2);
    expect(safeFrac).toBeCloseTo(18 / 40, 3);
  });

  it("decodes legacy v1 float32 binaries alongside v2", () => {
    const tris = new Float32Array(quad(-10, 0, 0, 10, 0, 0, 10, 20, 0, -10, 20, 0));
    const bvh = buildOcclusionBVH(tris);
    const v1 = serializeOcclusionBVH(bvh, 1);
    expect(new DataView(v1.buffer).getUint32(4, true)).toBe(1);
    const decoded = deserializeOcclusionBVH(v1);
    expect(Array.from(decoded.triangles)).toEqual(Array.from(bvh.triangles));
    expect(decoded.nodes).toEqual(bvh.nodes.map((n) => ({ ...n })));
    expect(new DataView(serializeOcclusionBVH(bvh).buffer).getUint32(4, true)).toBe(2);
  });

  it("rejects unknown versions and truncated v2 buffers", () => {
    const bytes = serializeOcclusionBVH(buildOcclusionBVH(new Float32Array(quad(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0))));
    const bad = bytes.slice();
    new DataView(bad.buffer).setUint32(4, 3, true);
    expect(() => deserializeOcclusionBVH(bad)).toThrow(/header/);
    expect(() => deserializeOcclusionBVH(bytes.slice(0, bytes.byteLength - 1))).toThrow(/Truncated/);
  });

  describe("quantised v2 on a 1.5 km archipelago-scale soup", () => {
    // deterministic rolling terrain + scattered walls over [-760, 760] x [-20, 160] x [-760, 760]
    let s = 12345;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    const soup: number[] = [];
    const height = (x: number, z: number) => 40 + 30 * Math.sin(x * 0.011) * Math.cos(z * 0.013) + 6 * Math.sin(x * 0.07 + z * 0.05);
    for (let gx = -760; gx < 760; gx += 40) for (let gz = -760; gz < 760; gz += 40) {
      const a = [gx, height(gx, gz), gz], b = [gx + 40, height(gx + 40, gz), gz];
      const c = [gx + 40, height(gx + 40, gz + 40), gz + 40], d = [gx, height(gx, gz + 40), gz + 40];
      soup.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
    for (let i = 0; i < 600; i++) {
      const x = -700 + 1400 * rnd(), z = -700 + 1400 * rnd(), w = 2 + 10 * rnd(), h = 4 + 110 * rnd(), y = -20 + 40 * rnd();
      soup.push(...quad(x, y, z, x + w, y, z, x + w, y + h, z, x, y + h, z));
    }
    const exact = buildOcclusionBVH(new Float32Array(soup));
    const v1 = serializeOcclusionBVH(exact, 1);
    const v2 = serializeOcclusionBVH(exact);
    const q = deserializeOcclusionBVH(v2);

    it("is at least 45% smaller than v1, deterministic, with the documented layout", () => {
      expect(v2.byteLength).toBe(BVH_V2_HEADER_BYTES + exact.nodes.length * BVH_V2_NODE_BYTES + exact.triangleCount * BVH_V2_TRI_BYTES);
      expect(v2.byteLength).toBeLessThan(v1.byteLength * 0.55);
      expect(Buffer.from(serializeOcclusionBVH(exact)).equals(Buffer.from(v2))).toBe(true);
      // a decoded v2 BVH re-serialises to its source bytes (the compiler's round-trip check)
      expect(Buffer.from(serializeOcclusionBVH(q)).equals(Buffer.from(v2))).toBe(true);
      // and a decoded v1 BVH re-encodes as v1 exactly
      expect(Buffer.from(serializeOcclusionBVH(deserializeOcclusionBVH(v1), 1)).equals(Buffer.from(v1))).toBe(true);
    });

    it("round-trips topology exactly and positions within half a quantisation step", () => {
      const view = new DataView(v2.buffer, v2.byteOffset);
      const step = [view.getFloat32(28, true), view.getFloat32(32, true), view.getFloat32(36, true)];
      expect(step[0]).toBeLessThan(0.024);
      expect(step[2]).toBeLessThan(0.024);
      expect(step[1]).toBeLessThan(0.0035);
      expect(q.triangleCount).toBe(exact.triangleCount);
      expect(q.nodes.map((n) => [n.leftOrFirst, n.count])).toEqual(exact.nodes.map((n) => [n.leftOrFirst, n.count]));
      let worst = 0;
      for (let i = 0; i < exact.triangles.length; i++) worst = Math.max(worst, Math.abs(q.triangles[i] - exact.triangles[i]) / step[i % 3]);
      expect(worst).toBeLessThanOrEqual(0.5 + 1e-3);
    });

    it("keeps every decoded AABB conservative (contains its exact box, its children and its decoded triangles)", () => {
      const view = new DataView(v2.buffer, v2.byteOffset);
      const step = [view.getFloat32(28, true), view.getFloat32(32, true), view.getFloat32(36, true)];
      let bad = 0;
      const contain = (idx: number): number => {
        const n = q.nodes[idx], e = exact.nodes[idx];
        // a bound may snap onto a grid line it misses by under 0.05 of a step, plus float32 decode noise; never more
        const t = (a: number) => 0.07 * step[a];
        if (n.minX > e.minX + t(0) || n.minY > e.minY + t(1) || n.minZ > e.minZ + t(2)
          || n.maxX < e.maxX - t(0) || n.maxY < e.maxY - t(1) || n.maxZ < e.maxZ - t(2)) bad++;
        if (n.count > 0) {
          const first = -(n.leftOrFirst + 1);
          for (let o = first * 9; o < (first + n.count) * 9; o += 3) {
            if (q.triangles[o] < n.minX || q.triangles[o] > n.maxX || q.triangles[o + 1] < n.minY || q.triangles[o + 1] > n.maxY
              || q.triangles[o + 2] < n.minZ || q.triangles[o + 2] > n.maxZ) bad++;
          }
          return n.count;
        }
        for (const c of [q.nodes[n.leftOrFirst], q.nodes[n.leftOrFirst + 1]]) {
          if (c.minX < n.minX || c.maxX > n.maxX || c.minY < n.minY || c.maxY > n.maxY || c.minZ < n.minZ || c.maxZ > n.maxZ) bad++;
        }
        return contain(n.leftOrFirst) + contain(n.leftOrFirst + 1);
      };
      expect(contain(0)).toBe(exact.triangleCount);
      expect(bad).toBe(0);
    });

    it("matches float32 raycasts, segment occlusion and swept-sphere clearance", () => {
      let hits = 0, sweeps = 0;
      for (let i = 0; i < 400; i++) {
        const x = -740 + 1480 * rnd(), z = -740 + 1480 * rnd();
        // vertical probes (the validator's down-rays): never a false miss, distances within the 0.12 m agreement
        const a = raycastOcclusionBVH(exact, x, 300, z, 0, -1, 0, 400), b = raycastOcclusionBVH(q, x, 300, z, 0, -1, 0, 400);
        expect(!!b).toBe(!!a);
        if (a && b) { hits++; expect(Math.abs(a.distance - b.distance)).toBeLessThan(0.12); }
        const dx = rnd() - 0.5, dy = -0.2 - 0.5 * rnd(), dz = rnd() - 0.5, l = Math.hypot(dx, dy, dz);
        const ex = x + 30 * dx / l, ez = z + 30 * dz / l;
        const sa = sweepSphereOcclusionBVH(exact, x, 150, z, ex, 120, ez, 2), sb = sweepSphereOcclusionBVH(q, x, 150, z, ex, 120, ez, 2);
        if (Math.abs(sa - sb) < 0.02) sweeps++;
      }
      expect(hits).toBeGreaterThan(300);
      expect(sweeps).toBeGreaterThanOrEqual(396);
      let agree = 0;
      for (let i = 0; i < 300; i++) {
        const ax = -700 + 1400 * rnd(), az = -700 + 1400 * rnd(), bx = ax + 200 * (rnd() - 0.5), bz = az + 200 * (rnd() - 0.5);
        const ay = 60 + 120 * rnd(), by = 60 + 120 * rnd();
        if (segmentOccludedByBVH(exact, ax, ay, az, bx, by, bz) === segmentOccludedByBVH(q, ax, ay, az, bx, by, bz)) agree++;
      }
      expect(agree).toBeGreaterThanOrEqual(297);
    });
  });
});
