import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { describe, expect, it, vi } from "vitest";
import manifestJson from "../../../public/harbour/kit/manifest.json";
import type { AssetStore } from "../engine/assets";
import type { PreparationService } from "../engine/types";
import {
  bakeGltf, deriveLodMetadata, loadKitFull, loadKitLod,
  type HullVariant, type Kit, type KitManifest,
} from "./hull-kit";
import { printFill, type EmblemFrame } from "./sail-plan";

const manifest = manifestJson as unknown as KitManifest;
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const parse = async (file: string) => {
  const data = readFileSync(`public/harbour/kit/${file}`);
  return loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "");
};

describe("independent LOD metadata (LOD-first kit)", () => {
  it("derives cloth and emblem bounds from each LOD GLB that track the full-hull bake", async () => {
    for (const h of manifest.hulls) {
      const fullGltf = await parse(h.file), lodGltf = await parse(h.lod!);
      const fg = bakeGltf(fullGltf, h.nodes, { loa: h.loa_m, beam: h.beam_m, fill: printFill(h.class) });
      const paint = fg.getAttribute("aPaint");
      let low = 0, high = 0;
      for (let i = 0; i < paint.count; i++) if (paint.getX(i) > 7.5 && paint.getX(i) < 10.5) {
        low = Math.min(low, paint.getY(i)); high = Math.max(high, paint.getY(i));
      }
      expect(low, h.id).toBeGreaterThanOrEqual(0);
      expect(high, h.id).toBeLessThanOrEqual(0.5);
      const cloth = fg.userData.cloth as [number, number, number];
      const ef = fg.userData.emblem as EmblemFrame;
      const meta = deriveLodMetadata(lodGltf, h);
      expect(meta.cloth, h.id).not.toBeNull();
      for (let i = 0; i < 3; i++) expect(meta.cloth![i], `${h.id} cloth ${i}`).toBeCloseTo(cloth[i], 3);
      const le = meta.emblem!;
      expect(le, h.id).not.toBeNull();
      expect(le.wind, h.id).toBe(ef.wind);
      const dot = (a: [number, number, number], b: [number, number, number]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      expect(dot(le.du, ef.du), `${h.id} du`).toBeGreaterThan(0.999);
      expect(dot(le.dv, ef.dv), `${h.id} dv`).toBeGreaterThan(0.98);
      expect(Math.abs(le.D / ef.D - 1), `${h.id} D`).toBeLessThan(0.05);
      expect(Math.hypot(le.cx - ef.cx, le.cy - ef.cy), `${h.id} centre`).toBeLessThan(1);
      fg.dispose();
    }
  }, 60_000);

  it("bakes LOD sails and main roundels with the derived metadata alone, matching the full-derived bake shape", async () => {
    for (const id of ["usd_fisher_skiff", "usd_akatos_boat", "titan_usdg"]) {
      const h = manifest.hulls.find((x) => x.id === id)!;
      const fullGltf = await parse(h.file), lodGltf = await parse(h.lod!);
      const fg = bakeGltf(fullGltf, h.nodes, { loa: h.loa_m, beam: h.beam_m, fill: printFill(h.class) });
      const standalone = bakeGltf(lodGltf, h.nodes, {
        lod: true, loa: h.loa_m, ...deriveLodMetadata(lodGltf, h),
      });
      const coupled = bakeGltf(lodGltf, h.nodes, {
        lod: true, loa: h.loa_m,
        cloth: fg.userData.cloth as [number, number, number] | null,
        emblem: fg.userData.emblem as EmblemFrame | null,
      });
      const clothKinds = (g: THREE.BufferGeometry) => {
        const meta = g.attributes.aMeta;
        let cloth = 0, emb = 0;
        for (let i = 0; i < meta.count; i++) {
          if (meta.getX(i) === 1) cloth++;
          if (g.attributes.aEmbUV.getX(i) !== -1 || g.attributes.aEmbUV.getY(i) !== -1) emb++;
        }
        return { cloth, emb };
      };
      const a = clothKinds(standalone), b = clothKinds(coupled);
      expect(a.cloth, id).toBeGreaterThan(0);
      expect(a.emb, id).toBeGreaterThan(0);
      expect(a, id).toEqual(b);
      expect(standalone.attributes.position.count).toBe(coupled.attributes.position.count);
      expect(standalone.index!.count).toBe(coupled.index!.count);
      standalone.dispose(); coupled.dispose(); fg.dispose();
    }
  }, 30_000);
});

function subset(hullIds: string[]): KitManifest {
  return {
    hulls: manifest.hulls.filter((h) => hullIds.includes(h.id)),
    props: manifest.props,
    ...(manifest.wreck_kit ? { wreck_kit: manifest.wreck_kit } : {}),
  };
}

function mockAssets(manifestValue: KitManifest, loaded: string[], released: string[]): AssetStore {
  return {
    signal: new AbortController().signal,
    json: async () => manifestValue,
    gltf: async (url: string) => { loaded.push(url); return parse(url.slice("/harbour/kit/".length)); },
    releaseGltf: async (url: string) => { released.push(url); },
  } as unknown as AssetStore;
}

describe("LOD-first kit loaders", () => {
  it("loadKitLod reads only LOD GLBs and props, slices every bake and releases each source GLTF", async () => {
    const ids = ["usd_fisher_skiff", "usd_akatos_boat"];
    const kitManifest = subset(ids);
    const loaded: string[] = [], released: string[] = [];
    const submit = vi.fn(async <T>(work: () => T) => work());
    const kit = await loadKitLod(mockAssets(kitManifest, loaded, released), { submit } as unknown as PreparationService);
    const lodUrls = [
      ...kitManifest.hulls.map((h) => `/harbour/kit/${h.lod}`),
      ...kitManifest.props.filter((p) => p.id !== "dinghy").map((p) => `/harbour/kit/${p.file}`),
    ];
    expect(loaded).toEqual(lodUrls);
    expect(released).toEqual(lodUrls);
    expect(submit).toHaveBeenCalledTimes(lodUrls.length);
    expect([...kit.hulls.keys()]).toEqual(ids);
    for (const h of kit.hulls.values()) {
      expect(h.full).toBeNull();
      expect(h.lod).not.toBeNull();
      expect(h.top).toBeGreaterThan(0);
    }
    expect(kit.props.has("mooring_buoy")).toBe(true);
    expect(kit.props.has("dinghy")).toBe(false);
    expect(loaded).not.toContain(`/harbour/kit/${kitManifest.hulls[0].file}`);
    expect(loaded).not.toContain("/harbour/kit/dinghy.glb");
    for (const h of kit.hulls.values()) h.lod?.dispose();
    for (const p of kit.props.values()) p.geometry?.dispose();
  });

  it("loadKitFull loads only pending full hulls, slices every bake and releases each source GLTF", async () => {
    const ids = ["usd_fisher_skiff", "usd_akatos_boat"];
    const kitManifest = subset(ids);
    const existing = new THREE.BoxGeometry();
    const hulls = new Map<string, HullVariant>(kitManifest.hulls.map((h, i) => [h.id, {
      id: h.id, family: h.family, cls: h.class, loa: h.loa_m, beam: h.beam_m,
      full: i === 0 ? existing : null, lod: new THREE.BoxGeometry(),
      bowCleat: new THREE.Vector3(), sternCleat: new THREE.Vector3(), masthead: new THREE.Vector3(), sternLantern: new THREE.Vector3(),
      top: 1, rigRadius: 1, fullUploaded: false, oars: false,
    }]));
    const kit: Kit = { manifest: kitManifest, hulls, props: new Map() };
    const loaded: string[] = [], released: string[] = [];
    const submit = vi.fn(async <T>(work: () => T, _options?: unknown) => work());
    const fulls = await loadKitFull(mockAssets(kitManifest, loaded, released), kit, { submit } as unknown as PreparationService);
    expect(loaded).toEqual([`/harbour/kit/${kitManifest.hulls[1].file}`]);
    expect(released).toEqual(loaded);
    expect(submit).toHaveBeenCalledTimes(2);
    for (const call of submit.mock.calls) expect(call[1]).toMatchObject({ priority: "background" });
    expect([...fulls.keys()]).toEqual([kitManifest.hulls[1].id]);
    const full = fulls.get(kitManifest.hulls[1].id)!;
    expect(full.geometry.index!.count).toBe(kitManifest.hulls[1].tris! * 3);
    expect(full.top).toBeGreaterThan(0);
    full.geometry.dispose();
    existing.dispose();
    for (const h of hulls.values()) h.lod?.dispose();
  });

  it("loadKitFull parses, bakes and releases one hull at a time in background slices", async () => {
    const ids = ["usd_fisher_skiff", "usd_akatos_boat"];
    const kitManifest = subset(ids);
    const parsed = new Map(await Promise.all(kitManifest.hulls.map(async (h) => [h.id, await parse(h.file)] as const)));
    const hulls = new Map<string, HullVariant>(kitManifest.hulls.map((h) => [h.id, {
      id: h.id, family: h.family, cls: h.class, loa: h.loa_m, beam: h.beam_m,
      full: null, lod: new THREE.BoxGeometry(),
      bowCleat: new THREE.Vector3(), sternCleat: new THREE.Vector3(), masthead: new THREE.Vector3(), sternLantern: new THREE.Vector3(),
      top: 1, rigRadius: 1, fullUploaded: false, oars: false,
    }]));
    const kit: Kit = { manifest: kitManifest, hulls, props: new Map() };
    const events: string[] = [];
    const submit = vi.fn(async <T>(work: () => T, _options?: unknown) => work());
    const assets = {
      signal: new AbortController().signal,
      json: async () => kitManifest,
      gltf: async (url: string) => {
        events.push(`load:${url}`);
        return parsed.get(kitManifest.hulls.find((h) => url.endsWith(h.file))!.id)!;
      },
      releaseGltf: async (url: string) => { events.push(`release:${url}`); },
    } as unknown as AssetStore;
    const fulls = await loadKitFull(assets, kit, { submit } as unknown as PreparationService);
    const urls = kitManifest.hulls.map((h) => `/harbour/kit/${h.file}`);
    expect(events).toEqual(urls.flatMap((url) => [`load:${url}`, `release:${url}`]));
    expect(submit).toHaveBeenCalledTimes(4);
    for (const call of submit.mock.calls) expect(call[1]).toMatchObject({ priority: "background" });
    for (const full of fulls.values()) full.geometry.dispose();
    for (const h of hulls.values()) h.lod?.dispose();
  });
});

it("disposes completed LOD bakes on sibling failure and bounds retries to failed full hulls", async () => {
  const ids = ["usd_fisher_skiff", "usd_akatos_boat"], m = subset(ids);
  const store = mockAssets(m, [], []), load = store.gltf;
  const disposed = vi.fn();
  const submit = async (bake: () => THREE.BufferGeometry) => {
    const geometry = bake();
    geometry.addEventListener("dispose", disposed);
    return geometry;
  };
  store.gltf = vi.fn(load).mockRejectedValueOnce(new Error("unavailable"));
  await expect(loadKitLod(store, { submit } as unknown as PreparationService)).rejects.toThrow("unavailable");
  expect(disposed).toHaveBeenCalledTimes(1);
  store.gltf = load;
  const kit = await loadKitLod(store);
  const failed = m.hulls[1].file, warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  store.gltf = vi.fn(async (url: string) => {
    if (url.endsWith(failed)) throw new Error("unavailable");
    return load(url);
  });
  try {
    const full = await loadKitFull(store, kit);
    expect(store.gltf).toHaveBeenCalledTimes(3);
    expect([...full.keys()]).toEqual([ids[0]]);
    for (const h of full.values()) h.geometry.dispose();
  } finally {
    warn.mockRestore();
    for (const h of kit.hulls.values()) h.lod?.dispose();
    for (const p of kit.props.values()) p.geometry?.dispose();
  }
});
