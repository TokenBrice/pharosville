import { existsSync, readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createWorldUniforms } from "../engine/uniforms";
import { isAlarmScarlet } from "./woodblock-palette";
import { WB_PATTERN_ATTR, WoodblockMaterials } from "./woodblock-materials";
import { KINDS, LightsStore } from "../lights/lights-service";
import { NIGHT_LUMINANCE_LADDER } from "./woodblock-palette";
import {
  OUTER_LANTERNS, PORT_MONUMENT_MAX_BYTES, PORT_MONUMENT_MAX_TRIANGLES, PORT_MONUMENT_SLUGS, PORT_MONUMENT_SPECS, PortMonuments,
  WINDMILL_SAIL_NODES, firstFleetFramed, outerLanternFogScale, outerLanternPositions, portMonumentUrl, windmillSpinRate,
  type PortMonumentAnchorV3, type PortMonumentContext, type PortMonumentSlug,
} from "./port-monuments";

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const file = (url: string) => `public${url}`;
async function parse(url: string): Promise<GLTF> {
  const data = readFileSync(file(url));
  return loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "");
}

const gltfs = new Map<PortMonumentSlug, GLTF>();
beforeAll(async () => {
  for (const slug of PORT_MONUMENT_SLUGS) gltfs.set(slug, await parse(portMonumentUrl(slug)));
});

const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const hex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((c) => Math.round(Math.min(1, Math.max(0, toSrgb(c))) * 255).toString(16).padStart(2, "0")).join("")}`;

function meshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh); });
  return out;
}

function anchor(slug: PortMonumentSlug, i: number): PortMonumentAnchorV3 {
  const s = PORT_MONUMENT_SPECS[slug];
  return {
    id: `monument-${slug}`, slug, chain: s.chain, archetype: s.archetype, url: portMonumentUrl(slug),
    position: [100 * i, 2.5, -40 * i], yawRad: 0.3 * i, footprint: [s.footprint[0], s.footprint[1]],
  };
}
const ANCHORS = PORT_MONUMENT_SLUGS.map(anchor);

function fakeCtx(opts: { missing?: string[]; decorationsReady?: boolean } = {}) {
  const scene = new THREE.Scene();
  const gltf = vi.fn(async (url: string) => {
    if (opts.missing?.includes(url)) throw new Error(`${url}: HTTP 404`);
    const slug = PORT_MONUMENT_SLUGS.find((s) => portMonumentUrl(s) === url);
    if (!slug) throw new Error(`${url}: HTTP 404`);
    return gltfs.get(slug)!;
  });
  const ctx: PortMonumentContext = { scene, assets: { gltf, decorationsReady: opts.decorationsReady ?? false } };
  return { ctx, scene, gltf };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("port monument GLBs (build_ports.py)", () => {
  it.each(PORT_MONUMENT_SLUGS)("%s ships a <= 85 KB meshopt GLB and a byte-identical .glb.gz twin", (slug) => {
    const path = file(portMonumentUrl(slug));
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).size).toBeLessThanOrEqual(PORT_MONUMENT_MAX_BYTES);
    expect(existsSync(`${path}.gz`)).toBe(true);
    expect(gunzipSync(readFileSync(`${path}.gz`)).equals(readFileSync(path))).toBe(true);
    const json = JSON.parse(readFileSync(path).subarray(20, 20 + readFileSync(path).readUInt32LE(12)).toString("utf8")) as {
      extensionsUsed?: string[];
    };
    expect(json.extensionsUsed).toContain("EXT_meshopt_compression");
  });

  it.each(PORT_MONUMENT_SLUGS)("%s carries the contract nodes, triangle budget and footprint", (slug) => {
    const root = gltfs.get(slug)!.scene;
    const spec = PORT_MONUMENT_SPECS[slug];
    expect(root.getObjectByName(`monument_${slug}`)).toBeDefined();
    const opaque = root.getObjectByName(slug) as THREE.Mesh;
    expect(opaque?.isMesh).toBe(true);
    expect((opaque.material as THREE.Material).name).toBe("hb_opaque");
    // P4-06: every port carries lamp glass (bronze tripod lychnos flames, hung lanterns); Solana gained its night meshes
    const lit = ["_windows", "_lamps"];
    const extra: Record<PortMonumentSlug, string[]> = {
      tron: ["_lamps"], polygon: ["_lamps"], solana: lit, base: lit, arbitrum: lit, bsc: lit, hyperliquid: lit,
    };
    for (const suffix of extra[slug]) {
      const m = root.getObjectByName(slug + suffix) as THREE.Mesh;
      expect(m?.isMesh, slug + suffix).toBe(true);
      const mat = m.material as THREE.MeshStandardMaterial;
      expect(mat.name).toBe(suffix === "_lamps" ? "hb_emissive" : "hb_window");
      // the lamp glass glows the cell lantern gold (#ffe7ab), the only emissive the monuments carry
      if (suffix === "_lamps") expect(mat.emissive.getHexString(THREE.SRGBColorSpace)).toBe("ffe7ab");
    }
    let tris = 0;
    for (const m of meshes(root)) tris += (m.geometry.index?.count ?? m.geometry.getAttribute("position").count) / 3;
    expect(tris).toBeLessThanOrEqual(PORT_MONUMENT_MAX_TRIANGLES);
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root, true);
    const [W, D] = spec.footprint, eps = 0.02;
    expect(box.min.y).toBeGreaterThan(-eps);
    expect(box.min.y).toBeLessThan(eps);
    expect(box.max.y).toBeLessThanOrEqual(spec.height + eps);
    expect(box.max.y).toBeGreaterThan(spec.height - 0.3);
    expect(Math.max(-box.min.x, box.max.x)).toBeLessThanOrEqual(W / 2 + eps);
    expect(Math.max(-box.min.z, box.max.z)).toBeLessThanOrEqual(D / 2 + eps);
  });

  it.each(PORT_MONUMENT_SLUGS)("%s prints no alarm scarlet in any vertex or material colour", (slug) => {
    for (const m of meshes(gltfs.get(slug)!.scene)) {
      const mat = m.material as THREE.MeshStandardMaterial;
      expect(isAlarmScarlet(`#${mat.color.getHexString(THREE.SRGBColorSpace)}`), `${m.name} material`).toBe(false);
      if (mat.name === "hb_window") continue;   // COLOR_0 = lit / warmth / kind, not a pigment
      const col = m.geometry.getAttribute("color");
      expect(col, m.name).toBeDefined();
      const seen = new Set<string>();
      for (let i = 0; i < col.count; i++) seen.add(hex(col.getX(i), col.getY(i), col.getZ(i)));
      const bad = [...seen].filter(isAlarmScarlet);
      expect(bad, `${slug}/${m.name}`).toEqual([]);
    }
  });

  it("solana's three hub pivots sit on the seaward shaft at x = -9, 0, +9 and sweep inside the plaza at any angle", () => {
    const root = gltfs.get("solana")!.scene.clone(true);
    const [W, D] = PORT_MONUMENT_SPECS.solana.footprint;
    const xs: number[] = [];
    for (const name of WINDMILL_SAIL_NODES) {
      const pivot = root.getObjectByName(name)!;
      expect(pivot, name).toBeDefined();
      expect((pivot as THREE.Mesh).isMesh).toBeFalsy();
      expect(Math.abs(pivot.rotation.z)).toBe(0);
      expect(meshes(pivot).length).toBeGreaterThan(0);
      xs.push(pivot.position.x);
    }
    expect(xs).toEqual([-9, 0, 9]);
    for (const angle of [0, 0.4, 1.1, 2.3, Math.PI]) {
      for (const name of WINDMILL_SAIL_NODES) root.getObjectByName(name)!.rotation.z = angle;
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root, true);
      expect(Math.max(-box.min.x, box.max.x)).toBeLessThanOrEqual(W / 2 + 0.02);
      expect(Math.max(-box.min.z, box.max.z)).toBeLessThanOrEqual(D / 2 + 0.02);
      expect(box.max.y).toBeLessThanOrEqual(PORT_MONUMENT_SPECS.solana.height + 0.02);
    }
    // turning a pivot spins its wheel about the hub: the hub centre stays put
    const pivot = root.getObjectByName(WINDMILL_SAIL_NODES[0])!;
    const hub = pivot.getWorldPosition(new THREE.Vector3());
    pivot.rotation.z = 1.7;
    root.updateMatrixWorld(true);
    expect(pivot.getWorldPosition(new THREE.Vector3()).distanceTo(hub)).toBeLessThan(1e-6);
  });
});

describe("PortMonuments lazy loader", () => {
  it("fetches nothing at init or before the first fleet frame, then loads all seven in parallel", async () => {
    const { ctx, scene, gltf } = fakeCtx();
    let fleet = false;
    const pm = new PortMonuments({ firstFleetFramed: () => fleet });
    const apply = vi.fn(() => 0);
    pm.init(ctx, ANCHORS, { apply });
    expect(gltf).not.toHaveBeenCalled();
    expect(pm.group.parent).toBe(scene);
    pm.update(0.016, 0.5, false);
    pm.update(0.016, 0.5, false);
    expect(gltf).not.toHaveBeenCalled();
    expect(pm.status).toBe("waiting");
    fleet = true;
    pm.update(0.016, 0.5, false);
    expect(gltf).toHaveBeenCalledTimes(7);
    expect(pm.status).toBe("loading");
    await pm.startLazyLoad();
    pm.update(0.016, 0.5, false);
    expect(gltf).toHaveBeenCalledTimes(7);
    expect(pm.status).toBe("ready");
    expect([...pm.loaded].sort()).toEqual([...PORT_MONUMENT_SLUGS].sort());
    expect(apply).toHaveBeenCalledTimes(7);
    for (const call of apply.mock.calls as unknown as Array<[THREE.Object3D, { legacyColors?: boolean }]>) {
      expect(call[1]).toEqual({ legacyColors: true });
    }
    for (const a of ANCHORS) {
      const root = pm.monument(a.slug)!;
      expect(root.parent).toBe(pm.group);
      expect(root.name).toBe(a.id);
      expect(root.position.toArray()).toEqual(a.position);
      expect(root.rotation.y).toBeCloseTo(a.yawRad, 12);
    }
    expect(pm.sails.map((s) => s.name)).toEqual([...WINDMILL_SAIL_NODES]);
    // the AssetStore's cached scene stays pristine (a clone is published)
    expect(gltfs.get("tron")!.scene.parent).toBeNull();
    pm.dispose();
  });

  it("also starts on arm() or on the engine's decorations frontier, and reads the performance mark", async () => {
    const a = fakeCtx();
    const armed = new PortMonuments({ firstFleetFramed: () => false });
    armed.init(a.ctx, ANCHORS.slice(0, 2));
    armed.arm();
    expect(a.gltf).not.toHaveBeenCalled();
    armed.update(0.016, 0, false);
    expect(a.gltf).toHaveBeenCalledTimes(2);
    await armed.startLazyLoad();
    armed.dispose();

    const b = fakeCtx({ decorationsReady: true });
    const deco = new PortMonuments({ firstFleetFramed: () => false });
    deco.init(b.ctx, ANCHORS.slice(0, 1));
    deco.update(0.016, 0, false);
    expect(b.gltf).toHaveBeenCalledTimes(1);
    await deco.startLazyLoad();
    deco.dispose();

    expect(firstFleetFramed({ getEntriesByName: () => [] })).toBe(false);
    expect(firstFleetFramed({ getEntriesByName: (n: string) => (n === "pv:first-fleet-frame" ? [{} as PerformanceEntry] : []) })).toBe(true);
    expect(firstFleetFramed({ getEntriesByName: () => { throw new Error("no timeline"); } })).toBe(false);
  });

  it("ignores a stale document-wide pv:first-fleet-frame mark after disposal and remount", async () => {
    // Engine 1 marks first fleet frame and disposes (leaving the entry in global performance timeline)
    performance.mark("pv:first-fleet-frame");
    const e1 = fakeCtx({ decorationsReady: false });
    const pm1 = new PortMonuments();
    pm1.init(e1.ctx, ANCHORS);
    pm1.dispose();

    // Engine 2 remounts while decorationsReady is still false and no NEW first-fleet mark has fired
    const e2 = fakeCtx({ decorationsReady: false });
    const pm2 = new PortMonuments();
    pm2.init(e2.ctx, ANCHORS);
    pm2.update(0.016, 0.4, false);
    pm2.update(0.016, 0.4, false);
    expect(e2.gltf).not.toHaveBeenCalled();
    expect(pm2.status).toBe("waiting");

    // Once Engine 2 emits its own first-fleet mark, all 7 monuments load lazily
    performance.mark("pv:first-fleet-frame");
    pm2.update(0.016, 0.4, false);
    expect(e2.gltf).toHaveBeenCalledTimes(7);
    await pm2.startLazyLoad();
    expect(pm2.status).toBe("ready");
    pm2.dispose();
  });

  it("skips a missing URL without crashing and still publishes the rest", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ctx } = fakeCtx({ missing: [portMonumentUrl("bsc")] });
    const pm = new PortMonuments();
    await pm.startLazyLoad(ctx, [...ANCHORS, { ...anchor("tron", 9), id: "broken", slug: "nowhere", url: "" }], null);
    expect(pm.loaded).not.toContain("bsc");
    expect(pm.loaded).toHaveLength(6);
    expect(warn).toHaveBeenCalledTimes(1);
    // without woodblock programs the stand-ins take ordinary shadows; lamps and turning wheels cast none
    const tron = pm.monument("tron")!;
    expect((tron.getObjectByName("tron") as THREE.Mesh).castShadow).toBe(true);
    expect((tron.getObjectByName("tron") as THREE.Mesh).receiveShadow).toBe(true);
    expect((tron.getObjectByName("tron_lamps") as THREE.Mesh).castShadow).toBe(false);
    for (const s of pm.sails) for (const m of meshes(s)) expect(m.castShadow).toBe(false);
    pm.dispose();
  });

  it("spins the hubs at 0.25 + 1.15 · wind rad/s and holds them still under reduced motion", async () => {
    const { ctx } = fakeCtx();
    const pm = new PortMonuments();
    await pm.startLazyLoad(ctx, [anchor("solana", 0)], null);
    expect(pm.sails).toHaveLength(3);
    expect(windmillSpinRate(0)).toBe(0.25);
    expect(windmillSpinRate(1)).toBeCloseTo(1.4, 12);
    expect(windmillSpinRate(Number.NaN)).toBe(0.25);
    expect(windmillSpinRate(-2)).toBe(0.25);
    pm.update(0.05, 1, false);
    for (const s of pm.sails) expect(s.rotation.z).toBeCloseTo(0.05 * 1.4, 12);
    pm.update(0.05, 0, false);
    for (const s of pm.sails) expect(s.rotation.z).toBeCloseTo(0.05 * 1.4 + 0.05 * 0.25, 12);
    const held = pm.sails.map((s) => s.rotation.z);
    pm.update(0.05, 3, true);
    pm.update(0.1, 3, true);
    expect(pm.sails.map((s) => s.rotation.z)).toEqual(held);
    pm.update(0, 3, false);
    pm.update(Number.NaN, 3, false);
    expect(pm.sails.map((s) => s.rotation.z)).toEqual(held);
    pm.dispose();
  });

  it("moves the monuments onto real woodblock programs with their ashlar pattern ids recovered", async () => {
    const { ctx } = fakeCtx();
    const mats = new WoodblockMaterials(createWorldUniforms());
    const pm = new PortMonuments();
    await pm.startLazyLoad(ctx, [anchor("base", 0), anchor("tron", 1)], mats);
    const base = pm.monument("base")!.getObjectByName("base") as THREE.Mesh;
    expect(base.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(base.geometry.getAttribute(WB_PATTERN_ATTR)).toBeDefined();
    expect(base.castShadow).toBe(true);
    const lamps = pm.monument("tron")!.getObjectByName("tron_lamps") as THREE.Mesh;
    expect(lamps.material).toBeInstanceOf(THREE.ShaderMaterial);
    expect(lamps.castShadow).toBe(false);
    const windows = pm.monument("base")!.getObjectByName("base_windows") as THREE.Mesh;
    expect(windows.geometry.getAttribute("color")).toBeUndefined();
    pm.dispose();
    mats.dispose();
  });

  it("disposes cleanly: detaches, drops in-flight loads, and never re-arms", async () => {
    const scene = new THREE.Scene();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const gltf = vi.fn(async (url: string) => {
      await gate;
      return gltfs.get(PORT_MONUMENT_SLUGS.find((s) => portMonumentUrl(s) === url)!)!;
    });
    const pm = new PortMonuments();
    pm.init({ scene, assets: { gltf } }, ANCHORS);
    pm.arm();
    pm.update(0.016, 1, false);
    const pending = pm.startLazyLoad();
    expect(gltf).toHaveBeenCalledTimes(7);
    pm.dispose();
    expect(pm.group.parent).toBeNull();
    release();
    await pending;
    expect(pm.group.children).toHaveLength(0);
    expect(pm.loaded).toHaveLength(0);
    expect(pm.sails).toHaveLength(0);
    expect(scene.children).not.toContain(pm.group);
    pm.update(0.016, 1, false);
    await pm.startLazyLoad();
    expect(gltf).toHaveBeenCalledTimes(7);
    expect(pm.status).toBe("disposed");

    // a fully loaded set disposes to an empty scene as well
    const { ctx, scene: s2 } = fakeCtx();
    const done = new PortMonuments();
    await done.startLazyLoad(ctx, ANCHORS, null);
    expect(done.group.children).toHaveLength(7);
    done.dispose();
    expect(s2.children).toHaveLength(0);
    expect(done.group.children).toHaveLength(0);
  });

  it("honours the engine signal: an aborted engine publishes nothing", async () => {
    const { ctx } = fakeCtx();
    const ac = new AbortController();
    ac.abort();
    const pm = new PortMonuments();
    await pm.startLazyLoad({ ...ctx, signal: ac.signal }, ANCHORS, null);
    expect(pm.loaded).toHaveLength(0);
    pm.dispose();
  });
});

describe("P1-13 outer-port lantern constellation", () => {
  function lightsCtx(fog = 0) {
    const store = new LightsStore();
    const readings = { fog };
    const services = { get: (k: string) => (k === "lights" ? store : k === "readings" ? readings : undefined) };
    const { ctx } = fakeCtx();
    return { ctx: { ...ctx, services } as unknown as PortMonumentContext, store, readings };
  }
  const alive = (store: LightsStore) => store.lights.filter((l) => l?.alive);

  it("a fixed 4 corner lanterns per port, symmetric about the monument axes on the paved plaza rim (Solana included)", () => {
    expect(OUTER_LANTERNS.perPort).toBe(4);
    for (const a of ANCHORS) {
      const ps = outerLanternPositions(a);
      expect(ps).toHaveLength(4);
      const [W, D] = a.footprint;
      const c = Math.cos(a.yawRad), s = Math.sin(a.yawRad);
      const loc = ps.map(([x, y, z]) => {
        const dx = x - a.position[0], dz = z - a.position[2];
        return [dx * c - dz * s, y - a.position[1], dx * s + dz * c];
      });
      for (const [lx, ly, lz] of loc) {
        // inside the paved top (footprint/2 + 1 m), outside the monument seat
        expect(Math.abs(lx)).toBeCloseTo(W / 2 + OUTER_LANTERNS.inset, 6);
        expect(Math.abs(lz)).toBeCloseTo(D / 2 + OUTER_LANTERNS.inset, 6);
        expect(Math.abs(lx)).toBeLessThan(W / 2 + 1);
        expect(Math.abs(lz)).toBeLessThan(D / 2 + 1);
        expect(ly).toBeCloseTo(OUTER_LANTERNS.height, 6);
      }
      // centroid = the plaza centre: the four are symmetric
      const cx = ps.reduce((t, p) => t + p[0], 0) / 4, cz = ps.reduce((t, p) => t + p[2], 0) / 4;
      expect(cx).toBeCloseTo(a.position[0], 6);
      expect(cz).toBeCloseTo(a.position[2], 6);
    }
  });

  it("outer_lantern: 0.18 B rung, a pool, never a PointLight, warm pigment outside the Scarlet guard", () => {
    const k = KINDS.outer_lantern!;
    expect(k.point).toBe(0);
    expect(k.pool).toBeGreaterThan(0);
    expect(k.rung).toBe(NIGHT_LUMINANCE_LADDER.outerPort);
    expect(NIGHT_LUMINANCE_LADDER.outerPort).toBe(0.18);
    expect(isAlarmScarlet(k.color)).toBe(false);
  });

  it("registers 4 × 7 lanterns at init before any GLB byte, fog-dims them, and dispose() removes every one", () => {
    const { ctx, store, readings } = lightsCtx();
    const pm = new PortMonuments({ firstFleetFramed: () => false });
    pm.init(ctx, ANCHORS, null);
    expect(pm.lanterns).toHaveLength(4 * ANCHORS.length);
    expect(alive(store)).toHaveLength(28);
    expect(alive(store).every((l) => l.kind === "outer_lantern" && l.k === 1)).toBe(true);
    // re-init never double-registers
    pm.init(ctx, ANCHORS, null);
    expect(alive(store)).toHaveLength(28);

    readings.fog = 1;
    pm.update(0.016, 0, true);
    expect(alive(store).every((l) => Math.abs(l.k - outerLanternFogScale(1)) < 1e-9)).toBe(true);
    expect(outerLanternFogScale(1)).toBeCloseTo(1 - OUTER_LANTERNS.fogDim, 9);
    expect(outerLanternFogScale(Number.NaN)).toBe(1);
    readings.fog = 0;
    pm.update(0.016, 0, true);
    expect(alive(store).every((l) => l.k === 1)).toBe(true);

    pm.dispose();
    expect(alive(store)).toHaveLength(0);
    expect(pm.lanterns).toHaveLength(0);
  });

  it("registers late when the lights store arrives after init", () => {
    const store = new LightsStore();
    let ready = false;
    const services = { get: (k: string) => (k === "lights" && ready ? store : undefined) };
    const { ctx } = fakeCtx();
    const pm = new PortMonuments({ firstFleetFramed: () => false });
    pm.init({ ...ctx, services } as unknown as PortMonumentContext, ANCHORS, null);
    expect(pm.lanterns).toHaveLength(0);
    ready = true;
    pm.update(0.016, 0, true);
    expect(alive(store)).toHaveLength(28);
    pm.dispose();
    expect(alive(store)).toHaveLength(0);
  });
});
