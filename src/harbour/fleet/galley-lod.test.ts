import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { describe, expect, it } from "vitest";
import manifest from "../../../public/harbour/kit/manifest.json";
import type { AssetStore } from "../engine/assets";
import { loadKit, NODE_OARS } from "./hull-kit";
import { PEG_HEADER, sailMotifAt } from "./livery";
import { LOGO_R } from "./sail-plan";
import { DEPTH_VERT_PARS, VERT_PARS } from "./shaders/pose";
import { SAIL_BORDER } from "./shaders/print";

function shippedHulls(hulls: typeof manifest.hulls) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return loadKit({
    json: async () => ({ hulls, props: [] }),
    gltf: async (path: string) => {
      const data = readFileSync(`public${path}`);
      return loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "");
    },
  } as unknown as AssetStore);
}

it("keeps the centre and perimeter of every ship's emblem on correctly wound cloth at both distances", async () => {
  const kit = await shippedHulls(manifest.hulls);
  const samples = Array.from({ length: 8 }, (_, i) =>
    new THREE.Vector3(0.5 + LOGO_R * Math.cos(i * Math.PI / 4), 0.5 + LOGO_R * Math.sin(i * Math.PI / 4), 0));
  samples.push(new THREE.Vector3(0.5, 0.5, 0));
  for (const { id, full, lod } of kit.hulls.values()) {
    for (const g of [full!, lod!]) {
      const { aMeta, aEmbUV } = g.attributes, index = g.index!;
      const uv = (i: number) => new THREE.Vector3(aEmbUV.getX(i), aEmbUV.getY(i), 0);
      const cloth: THREE.Triangle[] = [];
      for (let i = 0; i < index.count; i += 3) {
        if (aMeta.getX(index.getX(i)) !== 1) continue;
        const triangle = new THREE.Triangle(uv(index.getX(i)), uv(index.getX(i + 1)), uv(index.getX(i + 2)));
        // glTF v increases downward. The fragment shader reverses u on the back face.
        if (triangle.getNormal(new THREE.Vector3()).z < 0) cloth.push(triangle);
      }
      expect(samples.every((p) => cloth.some((t) => t.containsPoint(p))), `${id} ${g === full ? "near" : "far"}`).toBe(true);
      g.dispose();
    }
  }
});

describe("Titan galley oars", () => {
  it.each(["titan_rlusd", "titan_xaut"])("keeps five independent blades per side on the shipped %s LOD", async (id) => {
    const kit = await shippedHulls(manifest.hulls.filter((h) => h.id === id));
    const hull = kit.hulls.get(id)!;
    expect(hull.oars).toBe(true);
    const { position, aMeta, aPivot, aFurl } = hull.lod!.attributes;
    const blades = new Map<string, number[]>();
    let sailMoves = false;
    for (let v = 0; v < position.count; v++) {
      if (aMeta.getY(v) !== NODE_OARS) {
        expect(aMeta.getY(v)).toBe(1);
        if (aMeta.getX(v) === 1 && aFurl.getY(v) > 0) sailMoves = true;
        continue;
      }
      expect(aMeta.getX(v)).toBe(0);
      const key = new THREE.Vector3().fromBufferAttribute(aPivot, v).toArray().join();
      if (!blades.has(key)) blades.set(key, []);
      blades.get(key)!.push(v);
    }
    expect(sailMoves).toBe(true);
    expect(blades.size).toBe(10);
    expect([...blades.values()].filter(([v]) => aPivot.getZ(v) > 0)).toHaveLength(5);
    for (const verts of blades.values()) {
      const pin = new THREE.Vector3().fromBufferAttribute(aPivot, verts[0]);
      const roots = verts.filter((v) => aFurl.getY(v) === 0);
      const tips = verts.filter((v) => aFurl.getY(v) !== 0);
      expect(roots).toHaveLength(2);
      expect(tips).toHaveLength(2);
      const mid = new THREE.Vector3().fromBufferAttribute(position, roots[0])
        .lerp(new THREE.Vector3().fromBufferAttribute(position, roots[1]), 0.5);
      expect(mid.distanceTo(pin)).toBeLessThan(1e-5);
      for (const tip of tips) {
        const out = new THREE.Vector3().fromBufferAttribute(position, tip);
        const stowed = out.clone().add(new THREE.Vector3().fromBufferAttribute(aFurl, tip));
        expect(out.y).toBeCloseTo(-0.02, 2);
        expect(Math.sign(out.z)).toBe(Math.sign(pin.z));
        expect(stowed.x).toBeLessThan(pin.x);
        expect(stowed.y).toBeGreaterThan(pin.y);
        expect(Math.abs(stowed.z)).toBeLessThan(Math.abs(out.z));
      }
    }
    hull.lod!.dispose();
    hull.full!.dispose();
  });

  it("poses blades by deployment independently of canvas in both colour and depth", () => {
    for (const shader of [VERT_PARS, DEPTH_VERT_PARS]) {
      expect(shader).toContain("node > 4.5 ? 1.0 - mo.w : furl");
      expect(shader).toContain("hbOarFurl(node, furl, mo)");
      expect(shader).toContain("p = hbOarStroke(");
    }
  });
});

/** A baked geometry's sails (kind 1) as components: corners joined by shared triangles and shared positions. */
function sailParts(g: THREE.BufferGeometry): number[][] {
  const { position, aMeta } = g.attributes, index = g.index!;
  const parent = new Map<number, number>();
  const find = (a: number): number => { while (parent.get(a) !== a) a = parent.get(a)!; return a; };
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const seen = new Map<string, number>();
  for (let v = 0; v < position.count; v++) {
    if (aMeta.getX(v) !== 1) continue;
    parent.set(v, v);
    const k = [position.getX(v), position.getY(v), position.getZ(v)].map((x) => Math.round(x * 200)).join();
    if (seen.has(k)) join(v, seen.get(k)!); else seen.set(k, v);
  }
  for (let i = 0; i < index.count; i += 3) {
    const t = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    if (t.every((v) => parent.has(v))) { join(t[0], t[1]); join(t[1], t[2]); }
  }
  const out = new Map<number, number[]>();
  for (const v of parent.keys()) { const r = find(v); out.set(r, [...(out.get(r) ?? []), v]); }
  return [...out.values()];
}

describe("LOD sails print the v3 brand cloth (Gate 4 #3, #4)", () => {
  it("bakes every shipped LOD sail a spanning sail space, head at v = 0 like the full sails, so hem, motif and peg header print", async () => {
    const kit = await shippedHulls(manifest.hulls);
    for (const { id, full, lod } of kit.hulls.values()) {
      const g = lod!, { position, aSailUV } = g.attributes, index = g.index!;
      const parts = sailParts(g);
      expect(parts.length, id).toBeGreaterThan(0);
      for (const part of parts) {
        const on = new Set(part), us = part.map((v) => aSailUV.getX(v)), vs = part.map((v) => aSailUV.getY(v));
        expect([Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)], `${id} LOD sail span`).toEqual([0, 1, 0, 1]);
        // the shader's sail space across the cloth: sampled through the LOD triangles as the rasteriser interpolates it
        const samples: Array<{ u: number; v: number; y: number }> = [];
        for (let i = 0; i < index.count; i += 3) {
          const t = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
          if (!t.every((v) => on.has(v))) continue;
          for (let a = 0; a <= 8; a++) for (let b = 0; a + b <= 8; b++) {
            const w = [a / 8, b / 8, 1 - (a + b) / 8];
            const mix = (f: (v: number) => number) => w[0] * f(t[0]) + w[1] * f(t[1]) + w[2] * f(t[2]);
            samples.push({ u: mix((v) => aSailUV.getX(v)), v: mix((v) => aSailUV.getY(v)), y: mix((v) => position.getY(v)) });
          }
        }
        const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
        // the non-USD peg header (v < depth) lands at the TOP of the sail, the foot band at the bottom
        const head = samples.filter((p) => p.v < PEG_HEADER.depth), foot = samples.filter((p) => p.v > 1 - PEG_HEADER.depth);
        expect(head.length && foot.length, `${id} header and foot`).toBeTruthy();
        expect(mean(head.map((p) => p.y)), `${id} header on top`).toBeGreaterThan(mean(foot.map((p) => p.y)));
        // the cream hem runs round all four edges
        for (const edge of [(p: typeof head[0]) => p.u, (p: typeof head[0]) => 1 - p.u, (p: typeof head[0]) => p.v, (p: typeof head[0]) => 1 - p.v]) {
          expect(samples.some((p) => edge(p) < SAIL_BORDER.min), `${id} hem`).toBe(true);
        }
        // every bold motif prints both field and secondary on the sail (never one flat colour)
        for (let m = 0; m < 5; m++) expect(new Set(samples.map((p) => sailMotifAt(m, p.u, p.v))).size, `${id} motif ${m}`).toBe(2);
      }
      // the full sails share the orientation: their head (v ≈ 0) above their foot
      const fs = full!.attributes, top: number[] = [], bottom: number[] = [];
      for (let v = 0; v < fs.position.count; v++) {
        if (fs.aMeta.getX(v) !== 1) continue;
        if (fs.aSailUV.getY(v) < 0.1) top.push(fs.position.getY(v)); else if (fs.aSailUV.getY(v) > 0.9) bottom.push(fs.position.getY(v));
      }
      expect(Math.max(...top), `${id} full sail head`).toBeGreaterThan(Math.min(...bottom));
      full!.dispose(); lod!.dispose();
    }
  }, 60_000);

  it("prints the main roundel on the LOD main sail only: every other LOD sail carries the no-emblem sentinel", async () => {
    const kit = await shippedHulls(manifest.hulls);
    for (const { id, full, lod } of kit.hulls.values()) {
      const { aEmbUV } = lod!.attributes, parts = sailParts(lod!);
      const printed = parts.filter((part) => part.some((v) => aEmbUV.getX(v) !== -1 || aEmbUV.getY(v) !== -1));
      expect(printed, `${id} LOD sails with a roundel`).toHaveLength(1);
      for (const part of parts) if (part !== printed[0]) {
        for (const v of part) expect([aEmbUV.getX(v), aEmbUV.getY(v)], `${id} foresail roundel`).toEqual([-1, -1]);
      }
      if (id === "usd_ponto_small" || id === "usd_artemon_large") expect(parts.length, id).toBeGreaterThanOrEqual(2);
      full!.dispose(); lod!.dispose();
    }
  }, 60_000);
});
