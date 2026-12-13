import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { describe, expect, it } from "vitest";
import manifest from "../../../public/harbour/kit/manifest.json";
import type { AssetStore } from "../engine/assets";
import { loadKit, NODE_OARS } from "./hull-kit";
import { LOGO_R } from "./sail-plan";
import { DEPTH_VERT_PARS, VERT_PARS } from "./shaders/pose";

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
    for (const g of [full, lod!]) {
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
    hull.full.dispose();
  });

  it("poses blades by deployment independently of canvas in both colour and depth", () => {
    for (const shader of [VERT_PARS, DEPTH_VERT_PARS]) {
      expect(shader).toContain("node > 4.5 ? 1.0 - mo.w : furl");
      expect(shader).toContain("hbOarFurl(node, furl, mo)");
      expect(shader).toContain("p = hbOarStroke(");
    }
  });
});
