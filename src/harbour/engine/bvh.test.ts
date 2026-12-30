import { describe, expect, it } from "vitest";
import {
  BVH_V2_HEADER_BYTES,
  BVH_V2_NODE_BYTES,
  BVH_V2_TRI_BYTES,
  MAX_LEAF_TRIS,
  buildOcclusionBVH,
  deserializeOcclusionBVH,
  pointInsideOcclusionBVH,
  raycastOcclusionBVH,
  segmentOccludedByBVH,
  serializeOcclusionBVH,
  sphereIntersectsOcclusionBVH,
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

type BuiltBVH = ReturnType<typeof buildOcclusionBVH>;

/** Minimal legacy v1 (raw float32) fixture packer for `deserializeOcclusionBVH` decode coverage (encoder is v2-only). */
function packV1(bvh: BuiltBVH): Uint8Array {
  const buf = new ArrayBuffer(16 + bvh.nodes.length * 32 + bvh.triangleCount * 36);
  const v = new DataView(buf);
  v.setUint32(0, 0x48564250, true); v.setUint32(4, 1, true); v.setUint32(8, bvh.nodes.length, true); v.setUint32(12, bvh.triangleCount, true);
  let off = 16;
  for (const n of bvh.nodes) {
    v.setFloat32(off, n.minX, true); v.setFloat32(off + 4, n.minY, true); v.setFloat32(off + 8, n.minZ, true);
    v.setFloat32(off + 12, n.maxX, true); v.setFloat32(off + 16, n.maxY, true); v.setFloat32(off + 20, n.maxZ, true);
    v.setInt32(off + 24, n.leftOrFirst, true); v.setInt32(off + 28, n.count, true);
    off += 32;
  }
  for (let i = 0; i < bvh.triangleCount * 9; i++) v.setFloat32(off + i * 4, bvh.triangles[i], true);
  return new Uint8Array(buf);
}

function expectConservative(q: BuiltBVH, exact: BuiltBVH, step?: readonly [number, number, number]): void {
  let bad = 0;
  const contain = (idx: number): number => {
    const n = q.nodes[idx], e = exact.nodes[idx];
    // exact: floor / ceil of the unsnapped source bounds, so not even a sub-millimetre inward shrink
    if (n.minX > e.minX || n.minY > e.minY || n.minZ > e.minZ || n.maxX < e.maxX || n.maxY < e.maxY || n.maxZ < e.maxZ) bad++;
    if (step && (e.minX - n.minX > step[0] || n.maxX - e.maxX > step[0] || e.minY - n.minY > step[1] || n.maxY - e.maxY > step[1]
      || e.minZ - n.minZ > step[2] || n.maxZ - e.maxZ > step[2])) bad++;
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
    const v1 = packV1(bvh);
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
    const v1ByteLength = 16 + exact.nodes.length * 32 + exact.triangleCount * 36;
    const v2 = serializeOcclusionBVH(exact);
    const q = deserializeOcclusionBVH(v2);

    it("is at least 45% smaller than v1, deterministic, with the documented layout", () => {
      expect(v2.byteLength).toBe(BVH_V2_HEADER_BYTES + exact.nodes.length * BVH_V2_NODE_BYTES + exact.triangleCount * BVH_V2_TRI_BYTES);
      expect(v2.byteLength).toBeLessThan(v1ByteLength * 0.55);
      expect(Buffer.from(serializeOcclusionBVH(exact)).equals(Buffer.from(v2))).toBe(true);
      // a decoded v2 BVH re-serialises to its source bytes (the compiler's round-trip check)
      expect(Buffer.from(serializeOcclusionBVH(q)).equals(Buffer.from(v2))).toBe(true);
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
      const step: [number, number, number] = [view.getFloat32(28, true), view.getFloat32(32, true), view.getFloat32(36, true)];
      expectConservative(q, exact, step);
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

  describe("v2 exact containment on translated small-span soups", () => {
    // tiny spans far from the origin: steps of micrometres whose float32 decode noise rivals the step itself
    const cases: Array<[number, number, number, number]> = [
      [1234.567, -87.25, 9876.5, 0.75], [-5000.125, 3.3, 7000.9, 0.05], [0.1, 0.2, 0.3, 0.01], [812.4, 41.7, -633.2, 2.5],
    ];
    for (const [ox, oy, oz, span] of cases) {
      it(`origin (${ox}, ${oy}, ${oz}) span ${span}`, () => {
        let s = Math.round(ox * 7 + oz * 3 + span * 1000) >>> 0;
        const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
        const soup: number[] = [];
        for (let i = 0; i < 160; i++) for (let k = 0; k < 3; k++) soup.push(ox + span * rnd(), oy + span * rnd(), oz + span * rnd());
        const exact = buildOcclusionBVH(new Float32Array(soup));
        const bytes = serializeOcclusionBVH(exact);
        const q = deserializeOcclusionBVH(bytes);
        // deterministic re-emission, from the source and from the decoded structure
        expect(Buffer.from(serializeOcclusionBVH(exact)).equals(Buffer.from(bytes))).toBe(true);
        expect(Buffer.from(serializeOcclusionBVH(q)).equals(Buffer.from(bytes))).toBe(true);
        expectConservative(q, exact);
      });
    }
  });

  describe("rejects malformed buffers before returning them (v2 + legacy v1 decode guards)", () => {
    const base = buildOcclusionBVH(new Float32Array(Array.from({ length: 16 }, (_, k) => quad(-10, 0, 3 * k, 10, 0, 3 * k, 10, 20, 3 * k, -10, 20, 3 * k)).flat()));
    expect(base.nodes[0].count).toBe(0);
    expect(base.nodes.some((n, i) => i > 0 && n.count === 0)).toBe(true);
    const leaf = base.nodes.findIndex((n) => n.count > 0);
    const mutate = (fn: (v: DataView) => void) => {
      const b = serializeOcclusionBVH(base).slice();
      fn(new DataView(b.buffer));
      return b;
    };
    const at = (i: number) => BVH_V2_HEADER_BYTES + i * BVH_V2_NODE_BYTES;
    it("accepts the well-formed v2 buffer", () => {
      expect(deserializeOcclusionBVH(serializeOcclusionBVH(base)).nodes).toHaveLength(base.nodes.length);
    });
    it("rejects self-referencing root (count 0, leftOrFirst 0)", () => {
      expect(() => deserializeOcclusionBVH(mutate((v) => v.setInt32(at(0) + 12, 0, true)))).toThrow(/child pair|topology/);
    });
    it("rejects child pair past the node array", () => {
      expect(() => deserializeOcclusionBVH(mutate((v) => v.setInt32(at(0) + 12, base.nodes.length - 1, true)))).toThrow(/child pair/);
    });
    it("rejects cycle / shared child", () => {
      const inner = base.nodes.findIndex((n, i) => i > 0 && n.count === 0);
      expect(() => deserializeOcclusionBVH(mutate((v) => v.setInt32(at(inner) + 12, base.nodes[0].leftOrFirst, true)))).toThrow(/topology/);
    });
    it("rejects leaf triangle range past the triangle array", () => {
      expect(() => deserializeOcclusionBVH(mutate((v) => v.setUint16(at(leaf) + 16, base.triangleCount + 1, true)))).toThrow(/triangle range/);
    });
    it("rejects inverted box", () => {
      expect(() => deserializeOcclusionBVH(mutate((v) => { v.setUint16(at(0), 60000, true); v.setUint16(at(0) + 6, 10, true); }))).toThrow(/inverted/);
    });
    it("rejects non-positive or non-finite frame steps and origins", () => {
      for (const bad of [0, -0.01, NaN, Infinity]) expect(() => deserializeOcclusionBVH(mutate((v) => v.setFloat32(32, bad, true)))).toThrow(/frame step/);
      expect(() => deserializeOcclusionBVH(mutate((v) => v.setFloat32(16, NaN, true)))).toThrow(/frame origin/);
    });
    it("rejects non-finite v1 box and triangle corner", () => {
      const triOff = 16 + base.nodes.length * 32;
      const mutateV1 = (fn: (v: DataView) => void) => { const b = packV1(base); fn(new DataView(b.buffer)); return b; };
      expect(() => deserializeOcclusionBVH(mutateV1((v) => v.setFloat32(16 + 32 + 4, NaN, true)))).toThrow(/non-finite/);
      expect(() => deserializeOcclusionBVH(mutateV1((v) => v.setFloat32(triOff + 8, Infinity, true)))).toThrow(/triangle corner/);
    });
  });

  describe("sphereIntersectsOcclusionBVH & pointInsideOcclusionBVH", () => {
    it("measures exact point-to-triangle distance (face, edge, vertex) and distinguishes inside-solid vs under-arch", () => {
      // A horizontal slab roof at y = 20 (outward normal +Y) and soffit at y = 16 (outward normal -Y) spanning x/z in [-10, 10]
      const roof = quad(-10, 20, 10, 10, 20, 10, 10, 20, -10, -10, 20, -10);
      const soffit = quad(-10, 16, -10, 10, 16, -10, 10, 16, 10, -10, 16, 10);
      const bvh = buildOcclusionBVH(new Float32Array([...roof, ...soffit]));
      // Face proximity
      expect(sphereIntersectsOcclusionBVH(bvh, 0, 22, 0, 2.5)).toBe(true);
      expect(sphereIntersectsOcclusionBVH(bvh, 0, 23, 0, 2.5)).toBe(false);
      // Edge & corner proximity
      expect(sphereIntersectsOcclusionBVH(bvh, 12, 20, 0, 2.1)).toBe(true);
      expect(sphereIntersectsOcclusionBVH(bvh, 12, 20, 0, 1.9)).toBe(false);
      expect(sphereIntersectsOcclusionBVH(bvh, 12, 20, 12, 2.9)).toBe(true);
      expect(sphereIntersectsOcclusionBVH(bvh, 12, 20, 12, 2.8)).toBe(false);
      // Inside the slab (y = 18): upward ray hits +Y roof from beneath -> returns roofY = 20
      expect(pointInsideOcclusionBVH(bvh, 0, 18, 0)).toBeCloseTo(20, 5);
      // Under the arch soffit (y = 8): upward ray hits -Y soffit -> open air (null)
      expect(pointInsideOcclusionBVH(bvh, 0, 8, 0)).toBeNull();
      // Above the roof (y = 25): open sky (null)
      expect(pointInsideOcclusionBVH(bvh, 0, 25, 0)).toBeNull();
    });
  });

  it("packs up to MAX_LEAF_TRIS = 8 triangles per leaf and reuses pooled traversal scratch cleanly", () => {
    expect(MAX_LEAF_TRIS).toBe(8);
    let s = 987654321;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    const soup: number[] = [];
    for (let i = 0; i < 512; i++) {
      const x = rnd() * 80 - 40, z = rnd() * 80 - 40, y = rnd() * 20;
      soup.push(...quad(x, y, z, x + 4, y, z, x + 4, y + 6, z, x, y + 6, z));
    }
    const bvh = buildOcclusionBVH(new Float32Array(soup));
    const leaves = bvh.nodes.filter((n) => n.count > 0);
    expect(leaves.length).toBeGreaterThan(1);
    expect(Math.max(...leaves.map((n) => n.count))).toBe(MAX_LEAF_TRIS);
    expect(leaves.every((n) => n.count >= 1 && n.count <= MAX_LEAF_TRIS)).toBe(true);

    const ray = [0, 30, 60, 0, -0.3, -1] as const;
    const norm = Math.hypot(ray[3], ray[4], ray[5]);
    const firstRay = raycastOcclusionBVH(bvh, ray[0], ray[1], ray[2], ray[3] / norm, ray[4] / norm, ray[5] / norm, 200);
    const firstSweep = sweepSphereOcclusionBVH(bvh, 0, 30, 60, 0, 20, -20, 2);
    const firstSphere = sphereIntersectsOcclusionBVH(bvh, 0, 10, 0, 12);
    for (let i = 0; i < 100; i++) {
      expect(raycastOcclusionBVH(bvh, ray[0], ray[1], ray[2], ray[3] / norm, ray[4] / norm, ray[5] / norm, 200)).toEqual(firstRay);
      expect(sweepSphereOcclusionBVH(bvh, 0, 30, 60, 0, 20, -20, 2)).toBe(firstSweep);
      expect(sphereIntersectsOcclusionBVH(bvh, 0, 10, 0, 12)).toBe(firstSphere);
    }
  });

  it.each([-5e-7, 5e-7, -1e-13, 1e-13, -0, 0])("hits a wall down a ray all but parallel to an axis (dx = %s)", (dx) => {
    // over 400 m the ray strays 0.2 mm: well inside the wall's 1 mm margin, whichever way it leans
    const wall = buildOcclusionBVH(new Float32Array(quad(-0.001, -5, 0, 5, -5, 0, 5, 5, 0, -0.001, 5, 0)));
    const other = buildOcclusionBVH(new Float32Array(quad(-5, -5, 0, 0.001, -5, 0, 0.001, 5, 0, -5, 5, 0)));
    for (const bvh of [wall, other]) {
      expect(raycastOcclusionBVH(bvh, 0, 0.5, 400, dx, 0, -1, 500)?.distance).toBeCloseTo(400, 3);
      expect(raycastOcclusionBVH(bvh, 0.5, 400, 0, 0, -1, dx, 500)).toBeNull(); // edge-on, past the plane
    }
  });

  it("follows a barely leaning ray out to where it really lands", () => {
    // 5e-7 over 20 km is 1 cm to the left: only the left wall is there
    const left = buildOcclusionBVH(new Float32Array(quad(-1, -5, 0, -0.005, -5, 0, -0.005, 5, 0, -1, 5, 0)));
    expect(raycastOcclusionBVH(left, 0, 0, 20_000, -5e-7, 0, -1, 30_000)?.distance).toBeCloseTo(20_000, 2);
    expect(raycastOcclusionBVH(left, 0, 0, 20_000, 5e-7, 0, -1, 30_000)).toBeNull();
  });
});
