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
  KINETIC, KINETIC_PIVOTS, NILOMETER_DRY, NILOMETER_GAUGE, NILOMETER_PROGRAM,
  OUTER_LANTERNS, PORT_MONUMENT_MAX_BYTES, PORT_MONUMENT_MAX_TRIANGLES, PORT_MONUMENT_SLUGS, PORT_MONUMENT_SPECS, PortMonuments,
  WINDMILL_SAIL_NODES, astrolabeRate, chainRowFor, firstFleetFramed, headingOf, nilometerNode, nilometerReading, nilometerSummary,
  outerLanternFogScale, outerLanternPositions, portcullisLift, portMonumentUrl, turnToward, windmillSpinRate,
  type PortMonumentAnchorV3, type PortMonumentContext, type PortMonumentLive, type PortMonumentSlug,
} from "./port-monuments";
import { BootFailure } from "../engine/failure";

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

describe("P3-B the Nilometers and the kinetic monuments (GLBs)", () => {
  /** World-space vertices of a mesh under an identity monument root (meshopt may quantize behind a node transform). */
  function worldVerts(m: THREE.Mesh): THREE.Vector3[] {
    const pos = m.geometry.getAttribute("position");
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < pos.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    return out;
  }

  it.each(PORT_MONUMENT_SLUGS)("%s carries a graduated Nilometer shaft: hb_opaque, v 0..1 foot -> head, inside the plaza, under 5.5 m", (slug) => {
    const root = gltfs.get(slug)!.scene;
    root.updateMatrixWorld(true);
    const shaft = root.getObjectByName(nilometerNode(slug)) as THREE.Mesh;
    expect(shaft?.isMesh).toBe(true);
    expect((shaft.material as THREE.Material).name).toBe("hb_opaque");
    // the only textured mesh of the monument (its UVs are the gauge, nothing else carries TEXCOORD_0)
    expect(meshes(root).filter((m) => m.geometry.getAttribute("uv")).map((m) => m.name)).toEqual([shaft.name]);
    const uv = shaft.geometry.getAttribute("uv");
    const vs = worldVerts(shaft);
    const y0 = Math.min(...vs.map((v) => v.y)), y1 = Math.max(...vs.map((v) => v.y));
    expect(y1 - y0).toBeGreaterThan(1.5);
    for (let i = 0; i < uv.count; i++) {
      expect(uv.getX(i)).toBeGreaterThanOrEqual(-1e-4);
      expect(uv.getX(i)).toBeLessThanOrEqual(1 + 1e-4);
      expect(uv.getY(i)).toBeCloseTo((vs[i].y - y0) / (y1 - y0), 2);
    }
    const tris = (shaft.geometry.index?.count ?? uv.count) / 3;
    expect(tris).toBeLessThanOrEqual(80);
    const [W, D] = PORT_MONUMENT_SPECS[slug].footprint;
    const box = new THREE.Box3().setFromObject(shaft, true);
    expect(box.max.y).toBeLessThanOrEqual(5.5);
    expect(box.min.y).toBeGreaterThanOrEqual(-0.01);
    expect(Math.max(-box.min.x, box.max.x)).toBeLessThanOrEqual(W / 2);
    expect(Math.max(-box.min.z, box.max.z)).toBeLessThanOrEqual(D / 2);
  });

  it.each(Object.entries(KINETIC_PIVOTS))("%s's kinetic pivot is a bare empty carrying its part, sweeping inside the plaza", (slug, pivots) => {
    const root = gltfs.get(slug as PortMonumentSlug)!.scene.clone(true);
    const spec = PORT_MONUMENT_SPECS[slug as PortMonumentSlug];
    for (const p of pivots!) {
      const pivot = root.getObjectByName(p.node)!;
      expect(pivot, p.node).toBeDefined();
      expect((pivot as THREE.Mesh).isMesh).toBeFalsy();
      for (const r of [pivot.rotation.x, pivot.rotation.y, pivot.rotation.z]) expect(Math.abs(r)).toBe(0);
      expect(pivot.scale.toArray()).toEqual([1, 1, 1]);
      const parts = meshes(pivot);
      expect(parts.length, p.node).toBe(1);
      expect(parts[0].name.startsWith(`${p.node}_`)).toBe(true);
      const lift = p.drive === "health";
      const y0 = pivot.position.y;
      root.updateMatrixWorld(true);
      const hub = pivot.getWorldPosition(new THREE.Vector3());
      const poses = lift ? [0, KINETIC.lift / 2, KINETIC.lift] : [0, 0.7, 1.6, 2.9, -2.2, Math.PI];
      for (const v of poses) {
        if (lift) pivot.position.y = y0 + v; else pivot.rotation.y = v;
        root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(root, true);
        expect(Math.max(-box.min.x, box.max.x)).toBeLessThanOrEqual(spec.footprint[0] / 2 + 0.02);
        expect(Math.max(-box.min.z, box.max.z)).toBeLessThanOrEqual(spec.footprint[1] / 2 + 0.02);
        expect(box.max.y).toBeLessThanOrEqual(spec.height + 0.02);
        if (!lift) expect(pivot.getWorldPosition(new THREE.Vector3()).distanceTo(hub)).toBeLessThan(1e-6);
      }
    }
  });
});

describe("P3-B Nilometer readings and kinetic laws", () => {
  it("only a current chains truth with a finite 7-day change wets the shaft (dry otherwise, never a slack week)", () => {
    expect(nilometerReading({ change7dPct: 0.01 }, false)).toBe(NILOMETER_DRY);
    expect(nilometerReading(null, true)).toBe(NILOMETER_DRY);
    expect(nilometerReading({ change7dPct: Number.NaN }, true)).toBe(NILOMETER_DRY);
    expect(nilometerReading({ change7dPct: null }, true)).toBe(NILOMETER_DRY);
    expect(NILOMETER_DRY).toMatchObject({ valid: false, level: NILOMETER_GAUGE.datum, dir: 0 });
    expect(nilometerReading({ change7dPct: 0.00005 }, true)).toMatchObject({ valid: true, level: NILOMETER_GAUGE.datum, dir: 0 });
    expect(nilometerReading({ change7dPct: 0.02 }, true)).toMatchObject({ valid: true, dir: 1, level: NILOMETER_GAUGE.datum + NILOMETER_GAUGE.span });
    expect(nilometerReading({ change7dPct: 0.5 }, true).level).toBeCloseTo(0.95, 12);
    const fall = nilometerReading({ change7dPct: -0.005 }, true);
    expect(fall.dir).toBe(-1);
    expect(fall.level).toBeCloseTo(0.5 - 0.45 * Math.sqrt(0.25), 12);
    // health stands alone: a stale truth keeps it unknown
    expect(nilometerReading({ healthScore: 80, change7dPct: null }, true)).toMatchObject({ valid: false, health: 80 });
    expect(nilometerReading({ healthScore: 80, change7dPct: 0.01 }, false).health).toBeNull();
    expect(nilometerReading({ healthScore: 140, change7dPct: 0 }, true).health).toBe(100);
  });

  it("finds a port's chain by its slug id or the layout chain name", () => {
    const rows = [{ id: "ethereum", name: "Ethereum" }, { id: "hyperliquid-l1", name: "Hyperliquid L1" }, { id: "tron", name: "TRON" }];
    expect(chainRowFor(rows, "hyperliquid", "Hyperliquid L1")).toBe(rows[1]);
    expect(chainRowFor(rows, "tron", "Tron")).toBe(rows[2]);
    expect(chainRowFor(rows, "base", "Base")).toBeNull();
    expect(chainRowFor(null, "base", "Base")).toBeNull();
  });

  it("the portcullis follows health (then the tide), resting at half height on an unknown; the astrolabe stops on one", () => {
    expect(portcullisLift({ ...NILOMETER_DRY, health: 100 })).toBe(KINETIC.lift);
    expect(portcullisLift({ ...NILOMETER_DRY, health: 25 })).toBeCloseTo(0.55, 12);
    expect(portcullisLift(NILOMETER_DRY)).toBe(KINETIC.lift / 2);
    expect(portcullisLift(nilometerReading({ change7dPct: 0.02 }, true))).toBeCloseTo(KINETIC.lift, 12);
    expect(portcullisLift(nilometerReading({ change7dPct: -0.02 }, true))).toBeCloseTo(0, 12);
    const r = nilometerReading({ change7dPct: 0.1 }, true);
    expect(astrolabeRate(r, 1, false)).toBeCloseTo(KINETIC.spinBase + KINETIC.spinWind + KINETIC.spinActivity, 12);
    expect(astrolabeRate(nilometerReading({ change7dPct: 0 }, true), Number.NaN, false)).toBe(KINETIC.spinBase);
    expect(astrolabeRate(r, 1, true)).toBe(0);
    expect(astrolabeRate(NILOMETER_DRY, 1, false)).toBe(0);
  });

  it("turns along the shorter arc, capped, and reads headings in the layout convention", () => {
    expect(headingOf(0, 1)).toBe(0);
    expect(headingOf(1, 0)).toBeCloseTo(Math.PI / 2, 12);
    expect(headingOf(0, 0)).toBeNull();
    expect(headingOf(Number.NaN, 1)).toBeNull();
    expect(turnToward(0, 0.05, 0.1)).toBeCloseTo(0.05, 12);
    expect(turnToward(0, 1, 0.1)).toBeCloseTo(0.1, 12);
    expect(turnToward(3, -3, 0.1)).toBeCloseTo(3.1, 12);            // across ±π, not the long way round
    expect(turnToward(3.1, -3.1, 0.2)).toBeCloseTo(-3.1, 12);
  });

  it("the Nilometer DOM twin says what the gauge shows, or why it is dry", () => {
    expect(nilometerSummary("tron", nilometerReading({ change7dPct: 0.012, healthScore: 80 }, true)))
      .toBe("Tron Nilometer: 7-day supply +1.20 %, water above the brass datum (rising). Portcullis 80 % raised (health 80).");
    expect(nilometerSummary("tron", nilometerReading({ change7dPct: -0.02 }, true))).toContain("Portcullis 0 % raised (health unknown: supply tide).");
    expect(nilometerSummary("base", nilometerReading({ change7dPct: -0.003 }, true))).toBe("Base Nilometer: 7-day supply -0.30 %, water below the datum over dry salt (falling).");
    expect(nilometerSummary("bsc", nilometerReading({ change7dPct: 0 }, true))).toBe("BSC Nilometer: 7-day supply 0.00 %, water at the datum (slack).");
    expect(nilometerSummary("hyperliquid", NILOMETER_DRY)).toBe("Hyperliquid L1 Nilometer dry: 7-day supply stale or unavailable.");
  });
});

describe("P3-B PortMonuments runtime: Nilometer programs and kinetic pivots", () => {
  const wrapped = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const liveOf = (over: Partial<PortMonumentLive> = {}): PortMonumentLive => ({
    chains: [], chainsCurrent: true, windTo: null, sunDir: null, pharos: null, ...over,
  });

  it("each Nilometer prints on its own patched woodblock program, eased to its chain's live reading; a stale truth dries it", async () => {
    const { ctx } = fakeCtx();
    const mats = new WoodblockMaterials(createWorldUniforms());
    const pm = new PortMonuments();
    await pm.startLazyLoad(ctx, ANCHORS, mats);
    const progs = PORT_MONUMENT_SLUGS.map((s) => (pm.monument(s)!.getObjectByName(nilometerNode(s)) as THREE.Mesh).material as THREE.ShaderMaterial);
    expect(new Set(progs).size).toBe(7);
    for (const [i, slug] of PORT_MONUMENT_SLUGS.entries()) {
      expect(progs[i]).toBeInstanceOf(THREE.ShaderMaterial);
      expect(progs[i].name).toBe(NILOMETER_PROGRAM);
      expect(progs[i].fragmentShader).toContain("hbNilometer(albedo, vWbUv, niloGroove)");
      expect(progs[i].uniforms.uNiloValid.value).toBe(0);
      // the rest of the monument keeps the shared hb_wb_arch program
      expect(((pm.monument(slug)!.getObjectByName(slug) as THREE.Mesh).material as THREE.Material).name).not.toBe(NILOMETER_PROGRAM);
    }
    const rows = [{ id: "tron", name: "Tron", healthScore: 80, change7dPct: 0.02 }, { id: "hl", name: "Hyperliquid L1", change7dPct: -0.005 }];
    const live = liveOf({ chains: rows });
    const tron = progs[0].uniforms, hl = progs[6].uniforms, sol = progs[1].uniforms;
    pm.update(0.05, 0.3, false, live);
    expect(tron.uNiloValid.value).toBeGreaterThan(0);
    expect(tron.uNiloValid.value).toBeLessThan(1);
    for (let i = 0; i < 200; i++) pm.update(0.1, 0.3, false, live);
    expect(tron.uNiloValid.value).toBe(1);
    expect(tron.uNiloLevel.value).toBeCloseTo(0.95, 3);
    expect(tron.uNiloDir.value).toBe(1);
    expect(hl.uNiloLevel.value).toBeCloseTo(0.275, 3);
    expect(hl.uNiloDir.value).toBe(-1);
    expect(sol.uNiloValid.value).toBe(0);
    expect(pm.readout("tron")).toBe("Tron Nilometer: 7-day supply +2.00 %, water above the brass datum (rising). Portcullis 80 % raised (health 80).");
    expect(pm.readout("solana")).toBe("Solana Nilometer dry: 7-day supply stale or unavailable.");
    // the chains truth goes stale: every gauge dries (reduced motion: at once), the portcullis rests at half height
    live.chainsCurrent = false;
    pm.update(0.016, 0.3, true, live);
    for (const p of progs) expect(p.uniforms.uNiloValid.value).toBe(0);
    expect(pm.readout("tron")).toBe("Tron Nilometer dry: 7-day supply stale or unavailable. Portcullis 50 % raised (health unknown: half height).");
    const disposed = progs.map((p) => { const f = vi.fn(); p.addEventListener("dispose", f); return f; });
    pm.dispose();
    for (const f of disposed) expect(f).toHaveBeenCalledOnce();
    expect(pm.readout("tron")).toBeNull();
    mats.dispose();
  });

  it("drives the pivots: eased, held under reduced motion and on a stale reading, the turning parts shadowless", async () => {
    const { ctx } = fakeCtx();
    const pm = new PortMonuments();
    const anchors = (["tron", "arbitrum", "hyperliquid", "base", "polygon"] as const).map((s, i) => anchor(s, i + 1));
    await pm.startLazyLoad(ctx, anchors, null);
    const pivot = (slug: PortMonumentSlug) => pm.monument(slug)!.getObjectByName(KINETIC_PIVOTS[slug]![0].node)!;
    const yaw = (slug: PortMonumentSlug) => anchors.find((a) => a.slug === slug)!.yawRad;
    const gate = pivot("tron"), astro = pivot("arbitrum"), dome = pivot("hyperliquid"), vane = pivot("base"), needle = pivot("polygon");
    const gateY0 = gltfs.get("tron")!.scene.getObjectByName("cothon_portcullis")!.position.y;
    // at load: the portcullis at half height (unknown), everything else at rest
    expect(gate.position.y).toBeCloseTo(gateY0 + KINETIC.lift / 2, 9);
    for (const p of [astro, dome, vane, needle]) expect(p.rotation.y).toBe(0);
    for (const p of [astro, vane, needle]) p.traverse((o) => { if ((o as THREE.Mesh).isMesh) expect(o.castShadow).toBe(false); });
    for (const p of [gate, dome]) p.traverse((o) => { if ((o as THREE.Mesh).isMesh) expect(o.castShadow).toBe(true); });

    const rows = [
      { id: "tron", name: "Tron", healthScore: 100, change7dPct: 0.01 },
      { id: "arbitrum", name: "Arbitrum", change7dPct: 0.05 },
      { id: "hyperliquid", name: "Hyperliquid L1", change7dPct: 0 },
    ];
    const sun = new THREE.Vector3(0.5, 0.7, 0.2);
    const live = liveOf({ chains: rows, windTo: [1, 0], sunDir: sun, pharos: { x: -300, z: 120 } });
    pm.update(0.1, 0.5, false, live);
    expect(gate.position.y).toBeGreaterThan(gateY0 + KINETIC.lift / 2);
    expect(gate.position.y).toBeLessThan(gateY0 + KINETIC.lift);
    for (let i = 0; i < 400; i++) pm.update(0.1, 0.5, false, live);
    expect(gate.position.y).toBeCloseTo(gateY0 + KINETIC.lift, 6);
    expect(astro.rotation.y).not.toBe(0);
    const domeHub = dome.getWorldPosition(new THREE.Vector3());
    expect(wrapped(dome.rotation.y, headingOf(-300 - domeHub.x, 120 - domeHub.z)! - yaw("hyperliquid"))).toBeLessThan(1e-6);
    expect(wrapped(vane.rotation.y, -Math.PI / 2 - yaw("base"))).toBeLessThan(1e-6);        // into the wind (it blows toward +x)
    expect(wrapped(needle.rotation.y, headingOf(-sun.x, -sun.z)! - yaw("polygon"))).toBeLessThan(1e-6);   // the gnomon's shadow

    // reduced motion: nothing turns, the pointer rests on its meridian, the portcullis snaps to its reading
    const held = [astro.rotation.y, dome.rotation.y, vane.rotation.y];
    live.windTo = [0, 1];
    live.pharos = { x: 500, z: -500 };
    rows[0] = { ...rows[0], healthScore: 0 };
    live.chains = [...rows];
    pm.update(0.1, 0.5, true, live);
    pm.update(0.1, 0.5, true, live);
    expect([astro.rotation.y, dome.rotation.y, vane.rotation.y]).toEqual(held);
    expect(needle.rotation.y).toBe(0);
    expect(gate.position.y).toBeCloseTo(gateY0, 9);

    // a stale chains truth: the astrolabe winds down and stops, the dome holds, the portcullis eases to half height
    live.chainsCurrent = false;
    for (let i = 0; i < 400; i++) pm.update(0.1, 0.5, false, live);
    const stopped = astro.rotation.y, domeHeld = dome.rotation.y;
    pm.update(0.1, 0.5, false, live);
    expect(astro.rotation.y).toBe(stopped);
    expect(dome.rotation.y).toBe(domeHeld);
    expect(wrapped(domeHeld, held[1])).toBeLessThan(1e-9);
    expect(gate.position.y).toBeCloseTo(gateY0 + KINETIC.lift / 2, 6);
    // the vane is wind, not chain data: it keeps heading into the live wind
    expect(wrapped(vane.rotation.y, Math.PI - yaw("base"))).toBeLessThan(1e-6);
    pm.dispose();
  });

  it("re-syncs a newly published port against a stale transition that happened while prepareGroup was pending", async () => {
    let releasePrepare!: () => void;
    const prepareGroup = vi.fn(() => new Promise<void>((res) => { releasePrepare = res; }));
    const { ctx: baseCtx } = fakeCtx();
    const ctx = { ...baseCtx, services: new Map<string, unknown>([["preparation", { prepareGroup }]]) as unknown as PortMonumentContext["services"] };
    const mats = new WoodblockMaterials(createWorldUniforms());
    const pm = new PortMonuments();
    const rows = [{ id: "tron", name: "Tron", healthScore: 90, change7dPct: 0.02 }];
    const live = liveOf({ chains: rows, chainsCurrent: true });
    pm.init(ctx, [anchor("tron", 1)], mats);
    pm.update(0.016, 0.3, false, live);
    const loadP = pm.startLazyLoad();
    await Promise.resolve();
    // Chains turn stale BEFORE prepareGroup finishes!
    live.chainsCurrent = false;
    pm.update(0.016, 0.3, false, live);
    releasePrepare();
    await loadP;
    const tronMat = (pm.monument("tron")!.getObjectByName(nilometerNode("tron")) as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(tronMat.uniforms.uNiloValid.value).toBe(0);
    expect(pm.readout("tron")).toContain("Nilometer dry");
    pm.dispose();
    mats.dispose();
  });
});

describe("port monument preparation failures", () => {
  const boot = (fail: (root: THREE.Object3D) => Promise<unknown>) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = new LightsStore(), { ctx } = fakeCtx();
    const services = { get: (k: string) => (k === "lights" ? store : k === "preparation" ? { prepareGroup: fail } : undefined) };
    const full = { ...ctx, services } as unknown as PortMonumentContext;
    return { store, full, pm: new PortMonuments({ firstFleetFramed: () => false }), lit: () => store.lights.filter((l) => l?.alive && l.kind === "outer_lantern").length };
  };
  const [first, second] = ANCHORS;

  it("still shows a monument whose warm-up failed for an ordinary reason", async () => {
    const { pm, full, lit } = boot(() => Promise.reject(new Error("fence lost")));
    pm.init(full, [first], null);
    await pm.startLazyLoad(full, [first], null);
    expect(pm.loaded).toEqual([first.slug]); expect(pm.status).toBe("ready"); expect(lit()).toBe(4);
    pm.dispose();
  });

  it("drops a monument whose program cannot link, with its lanterns, and says the load failed", async () => {
    let call = 0;
    const { pm, full, lit } = boot(async () => { if (!call++) throw new BootFailure("shader"); });
    pm.init(full, [first, second], null);
    await pm.startLazyLoad(full, [first, second], null);
    expect(pm.loaded).toHaveLength(1); expect(pm.status).toBe("failed"); expect(lit()).toBe(4);
    pm.dispose();
  });

  it("releases an unpublished Nilometer program exactly once when disposed mid-preparation", async () => {
    let settle!: () => void, entered!: () => void;
    const started = new Promise<void>((done) => { entered = done; });
    const { pm, full } = boot(() => { entered(); return new Promise<void>((done) => { settle = done; }); });
    const mats = new WoodblockMaterials(createWorldUniforms()), release = vi.spyOn(mats, "release");
    const pending = pm.startLazyLoad(full, [first], mats);
    await started;
    const made = [...(pm as unknown as { pending: Set<unknown> }).pending];
    expect(made).toHaveLength(1);
    pm.dispose(); settle(); await pending;
    expect(release.mock.calls.filter(([m]) => m)).toHaveLength(1);
    expect(pm.loaded).toEqual([]);
    mats.dispose();
  });
});
