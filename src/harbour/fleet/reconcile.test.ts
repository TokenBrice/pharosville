import { ToroNagashi } from "./toro-nagashi";
import type { HoverLantern } from "./hover-lantern";
import type { ServiceMap, Services } from "../engine/services";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineContext, FrameState, PreparationService } from "../engine/types";
import { createWorldUniforms } from "../engine/uniforms";
import type { Boat, HarbourModel } from "../model/types";
import { PH_ANCHORED, PH_MOORED, type HarbourSim } from "../sim/sim";
import type { EmblemAtlas } from "./emblems";
import { Fenders } from "./fenders";
import { FleetSystem } from "./fleet-system";
import { FLAG_RESERVE, HouseFlags } from "./house-flags";
import type { HullVariant, Kit } from "./hull-kit";
import { RidingLights } from "./riding-lights";
import { linear, setWoodblockLivery } from "./livery";
import { PEG_CLOTH_PALETTE } from "../world/woodblock-palette";
import { FLEET_DATA_TEXELS, FLEET_PAINT_TEXELS } from "./shaders/pose";
import { indexVariants, sternLampLit } from "./variants";

type SimSlot = HarbourSim["layout"]["slots"][number];
interface RecordHarness {
  id: string; source: Boat; inst: number; slot: number; variant: HullVariant; geomCur: number; geomFull: number; geomLod: number; geomWreck: number;
  scale: number; loa: number; beam: number; top: number; visualRadius: number; wrecked: boolean; brand: THREE.Color; flagBrand: THREE.Color;
  swing: number; heel: number; hi: number; px: number; pz: number; vx: number; vz: number; flag: number; struck: boolean; posed: boolean;
  swell: Float64Array; bollardSlot: SimSlot | null; bow: [number, number, number] | null; reading: boolean; lit: boolean;
  titan: boolean; reserve: boolean;
}
interface FleetHarness {
  mesh: THREE.BatchedMesh; boats: RecordHarness[]; byId: Map<string, RecordHarness>; paint: Float32Array; data: Float32Array;
  modelRevision: number; needsFullPose: boolean;
  uniforms: { uFleetPaint: THREE.IUniform<THREE.DataTexture>; uFleetData: THREE.IUniform<THREE.DataTexture> };
  buildMesh(ctx: EngineContext, n: number): void;
  placeWrecks(model: HarbourModel, sim: unknown): void;
  placeBuoys(): void;
  paintFor(id: string | null, family: string, brandColor: string | null, sail?: { titan?: string | null; secondary?: string | null; coinId?: string | null; reserve?: boolean }): Float32Array;
  mooringLines(b: RecordHarness, s: SimSlot, x: number, z: number, lines: number, bob: number): void;
}

const cleanups: Array<() => void> = [];
/** Paint floats per instance (uFleetPaint). */
const PT = FLEET_PAINT_TEXELS * 4;
const paintTexel = (f: ReturnType<typeof fixture>, inst: number, texel: number) =>
  Array.from(f.fleet.paint.slice(inst * PT + texel * 4, inst * PT + (texel + 1) * 4));
type PaintSailOpts = { titan?: string | null; secondary?: string | null; coinId?: string | null; reserve?: boolean };
function expectPainted(f: ReturnType<typeof fixture>, id: string | null, rig: string, brand: string | null, sail: PaintSailOpts, once = false) {
  const opts = { titan: null, secondary: null, coinId: id, reserve: false, ...sail };
  if (once) expect(f.paint).toHaveBeenCalledExactlyOnceWith(id, rig, brand, opts);
  else expect(f.paint).toHaveBeenCalledWith(id, rig, brand, opts);
}
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });
const coin = (id: string, patch: Partial<Boat> = {}): Boat => ({
  id, name: id, symbol: id.toUpperCase(), supply: 1000, hullClass: "boat", rig: "usd", pegType: "peggedUSD",
  brandColor: "#5588AA", logo: null, chainShares: [], circuit: [], home: "far", pegDeviationBps: 0,
  activeDepeg: false, nullPeg: false, dews: "CALM", dewsScore: 0, grade: null, state: "moored", maiden: false, stormSignal: null, ...patch,
});
function model(boats: Boat[], wrecks: HarbourModel["readings"]["wrecks"] = []): HarbourModel {
  return { boats, hasFleet: true, readings: { wrecks } } as HarbourModel;
}
function fixture(withTitan = false) {
  const geometry = new THREE.BoxGeometry(10, 8, 2);
  const variant = (id: string, family: string, cls: string, loa: number): HullVariant => ({
    id, family, cls, loa, beam: 2, full: geometry, lod: geometry, top: 8,
    bowCleat: new THREE.Vector3(4, 1, 0), sternCleat: new THREE.Vector3(-4, 1, 0), masthead: new THREE.Vector3(0, 8, 0),
    sternLantern: new THREE.Vector3(-4, 2, 0), oars: false,
  });
  const usd = variant("usd_boat", "usd", "boat", 10), eur = variant("eur_large", "eur", "large", 18);
  const hulls = new Map([[usd.id, usd], [eur.id, eur]]);
  // the kit manifest files every titan under family "titan" (never her peg family)
  if (withTitan) for (const [id, loa] of [["titan_usdt", 32], ["titan_usdc", 28.5], ["titan_xaut", 22]] as const) hulls.set(id, variant(id, "titan", "flagship", loa));
  const kit: Kit = {
    manifest: { hulls: [], props: [] }, hulls,
    props: new Map(["wreck_a", "wreck_b", "wreck_c", "mooring_buoy"].map((id) => [id, { geometry, loa: 10, nodes: [] }])),
  };
  const ctx = { scene: new THREE.Scene(), services: new Map<string, unknown>() as Services } as unknown as EngineContext;
  const material = new THREE.MeshStandardMaterial();
  const system = new FleetSystem(), fleet = system as unknown as FleetHarness;
  const slots = new Map<string, number>();
  const atlas = { setHeroes: vi.fn().mockResolvedValue(undefined), begin: vi.fn(), end: vi.fn(), slotFor: vi.fn((b: Boat) => {
    if (!slots.has(b.id)) slots.set(b.id, slots.size);
    return slots.get(b.id)!;
  }) };
  Object.assign(atlas, { prepareCoins: async (coins: Boat[]) => {
    const assigned = new Map(coins.map((b) => [b.id, atlas.slotFor(b)]));
    return { slots: assigned, commit: () => { atlas.begin(); atlas.end(); }, dispose() {} };
  } });
  Object.assign(system, { kit, ctx, material, layout: { moorings: [{ id: "buoy", position: [3, 0, 4] }] },
    index: indexVariants([{ id: usd.id, family: usd.family, class: usd.cls }, { id: eur.id, family: eur.family, class: eur.cls }]), atlas });
  fleet.buildMesh(ctx, 32);
  const add = vi.spyOn(fleet.mesh, "addInstance"), remove = vi.spyOn(fleet.mesh, "deleteInstance");
  const geometryChange = vi.spyOn(fleet.mesh, "setGeometryIdAt"), paint = vi.spyOn(fleet, "paintFor");
  const wrecks = vi.spyOn(fleet, "placeWrecks"), buoys = vi.spyOn(fleet, "placeBuoys");
  const clear = () => { for (const spy of [add, remove, geometryChange, paint, wrecks, buoys, atlas.begin, atlas.end, atlas.slotFor]) spy.mockClear(); };
  cleanups.push(() => { fleet.mesh.dispose(); material.dispose(); geometry.dispose(); fleet.uniforms.uFleetPaint.value.dispose(); fleet.uniforms.uFleetData.value.dispose(); });
  const install = async (next: HarbourModel) => {
    const delta = await system.prepareFleet(next, undefined, ctx.services.get("readiness")?.revision ?? 0);
    delta.commit(); delta.dispose();
  };
  return { system, install, fleet, ctx, atlas, add, remove, geometryChange, paint, wrecks, buoys, clear, usd, eur };
}

describe("fleet refresh reconciliation", () => {
  it("keeps original model-order rig phases independent of partial-model instance allocation", async () => {
    const f = fixture();
    await f.install(model([coin("early")]));
    await f.install(model([coin("a"), coin("early")]));
    const a = f.fleet.byId.get("a")!, early = f.fleet.byId.get("early")!;
    expect(a.inst).toBeGreaterThan(0); // the fixture also allocates a buoy between installs
    expect(early.inst).toBe(0);
    expect(f.fleet.paint[a.inst * PT + 11]).toBe(0);
    expect(f.fleet.paint[early.inst * PT + 11]).toBe(1);
  });
  it("captures the installed readiness revision and requires one complete pose on each install", async () => {
    const f = fixture();
    const readiness = { revision: 3, boats: 1, prepared: true };
    f.ctx.services.set("readiness", readiness);
    await f.install(model([coin("a")]));
    expect(f.fleet.modelRevision).toBe(3);
    expect(f.fleet.needsFullPose).toBe(true);
    f.fleet.needsFullPose = false;
    readiness.revision = 4;
    // A readiness mutation alone is not submission evidence for the previously installed model.
    expect(f.fleet.modelRevision).toBe(3);
    await f.install(model([coin("a")]));
    expect(f.fleet.modelRevision).toBe(4);
    expect(f.fleet.needsFullPose).toBe(true);
  });

  it("keeps instances, texels, slots, matrices and motion history on identical/reordered/reading-only refreshes", async () => {
    const f = fixture(), a = coin("a"), b = coin("b");
    await f.install(model([a, b]));
    const oldA = f.fleet.byId.get("a")!, oldB = f.fleet.byId.get("b")!;
    Object.assign(oldA, { swing: 0.4, heel: 0.2, hi: 0.6, px: 5, pz: 6, vx: 0.7, vz: -0.2, flag: 0, struck: true, posed: false, bollardSlot: { index: 7 }, bow: [1, 2, 3] });
    const history = { ...oldA }, paint = f.fleet.paint.slice(), version = f.fleet.uniforms.uFleetPaint.value.version;
    const matrix = new THREE.Matrix4().makeTranslation(4, 5, 6);
    f.fleet.mesh.setMatrixAt(oldA.inst, matrix);
    f.clear();
    await f.install(model([{ ...b }, { ...a, name: "New name", supply: 2000, pegDeviationBps: 3, grade: "A", dews: "WATCH" }]));
    expect(f.fleet.boats).toEqual([oldB, oldA]);
    expect(f.fleet.byId.get("a")).toBe(oldA);
    expect({ ...oldA, source: history.source }).toEqual(history);
    expect(oldA.swell).toBe(history.swell);
    paint[oldA.inst * PT + 11] = 1;
    paint[oldB.inst * PT + 11] = 0;
    expect(f.fleet.paint).toEqual(paint);
    expect(f.fleet.uniforms.uFleetPaint.value.version).toBeGreaterThan(version);
    const actual = new THREE.Matrix4();
    f.fleet.mesh.getMatrixAt(oldA.inst, actual);
    expect(actual.elements).toEqual(matrix.elements);
    for (const spy of [f.add, f.remove, f.geometryChange, f.paint, f.wrecks, f.buoys, f.atlas.begin, f.atlas.slotFor]) expect(spy).not.toHaveBeenCalled();
  });

  it("moves an unchanged hull's reading only at commit, without a staged copy of her record (p-hitch2)", async () => {
    const f = fixture(), a = coin("a");
    await f.install(model([a]));
    const rec = f.fleet.byId.get("a")!, brand = rec.brand;
    const abandoned = await f.system.prepareFleet(model([{ ...a, supply: 3000 }]), undefined, 0);
    abandoned.dispose();
    expect(rec.source).toBe(a);
    const next = { ...a, supply: 2000, pegDeviationBps: 4 };
    const delta = await f.system.prepareFleet(model([next]), undefined, 0);
    expect(rec.source).toBe(a); // nothing is published before the commit
    delta.commit(); delta.dispose();
    expect(f.fleet.byId.get("a")).toBe(rec);
    expect(rec.source).toBe(next);
    expect(rec.brand).toBe(brand); // the same colour object: no clone was staged and swapped in
  });

  it("only adds/removes actual membership changes and preserves a survivor's slot and instance", async () => {
    const f = fixture();
    await f.install(model([coin("a"), coin("b")]));
    const a = f.fleet.byId.get("a")!, b = f.fleet.byId.get("b")!;
    f.clear();
    await f.install(model([coin("c"), coin("b")]));
    expect(f.remove).toHaveBeenCalledExactlyOnceWith(a.inst);
    expect(f.add).toHaveBeenCalledTimes(1);
    expect(f.paint).toHaveBeenCalledTimes(1);
    expect(f.fleet.byId.get("b")).toBe(b);
    expect(f.fleet.boats.map((r) => r.id)).toEqual(["c", "b"]);
    expect(f.atlas.slotFor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "c" }));
    expect(f.buoys).not.toHaveBeenCalled();
  });

  it("updates livery, brand and monogram inputs without resetting history or touching other boats", async () => {
    const f = fixture();
    await f.install(model([coin("a"), coin("b")]));
    const a = f.fleet.byId.get("a")!, b = f.fleet.byId.get("b")!, slot = a.slot;
    a.vx = 2; a.hi = 0.5;
    f.clear();
    const changed = coin("a", { brandColor: "#AA6633", symbol: "NEW" });
    await f.install(model([changed, coin("b")]));
    expect(f.fleet.byId.get("a")).toBe(a); expect(f.fleet.byId.get("b")).toBe(b);
    expect(a.brand.equals(new THREE.Color(changed.brandColor))).toBe(true);
    expect([a.vx, a.hi, a.slot]).toEqual([2, 0.5, slot]);
    expectPainted(f, "a", "usd", changed.brandColor, {}, true);
    expect(f.atlas.slotFor).toHaveBeenCalledExactlyOnceWith(changed);
    for (const spy of [f.add, f.remove, f.geometryChange]) expect(spy).not.toHaveBeenCalled();
    f.clear();
    await f.install(model([{ ...changed, symbol: "OTHER" }, coin("b")]));
    expect(f.paint).not.toHaveBeenCalled();
    expect(f.atlas.slotFor).toHaveBeenCalledTimes(1);
  });

  it("reconciles geometry, dimensions, mooring caches, wreck state and peg-light truth in place", async () => {
    const f = fixture();
    await f.install(model([coin("a")]));
    const a = f.fleet.byId.get("a")!, inst = a.inst, slot = a.slot;
    a.swing = 0.2;
    f.clear();
    await f.install(model([coin("a", { rig: "eur", hullClass: "large" })]));
    expect(a.variant).toBe(f.eur);
    expect([a.inst, a.slot, a.swing, a.loa, a.beam, a.top, a.bollardSlot]).toEqual([inst, slot, 0.2, 18, 2, 8, null]);
    expect(f.geometryChange).toHaveBeenCalledTimes(1);
    expectPainted(f, "a", "eur", "#5588AA", {}, true);
    f.clear();
    await f.install(model([coin("a", { rig: "eur", hullClass: "large", nullPeg: true })]));
    expect(a.reading).toBe(false); expect(a.lit).toBe(false);
    expect(f.paint).not.toHaveBeenCalled(); expect(f.atlas.slotFor).not.toHaveBeenCalled();
    await f.install(model([coin("a", { rig: "eur", hullClass: "large", state: "wrecked" })]));
    expect(a.wrecked).toBe(true); expect(a.geomCur).toBe(a.geomWreck);
    expect(f.fleet.paint.slice(inst * 20, inst * PT + 20)).toEqual(new Float32Array(20));
    await f.install(model([coin("a", { rig: "eur", hullClass: "large" })]));
    expect(a.wrecked).toBe(false); expect(a.reading).toBe(true);
    expect(a.lit).toBe(sternLampLit(coin("a"), "moored"));
    expect(a.geomCur === a.geomFull || a.geomCur === a.geomLod).toBe(true);
    expect(f.add).not.toHaveBeenCalled(); expect(f.remove).not.toHaveBeenCalled();
  });

  it("invalidates berth endpoints when a raft replan reuses the same numeric slot index", async () => {
    const f = fixture();
    await f.install(model([coin("a")]));
    const a = f.fleet.byId.get("a")!;
    // Only berth fields read by mooringLines are relevant; no sim/renderer is needed.
    const oldSlot = { kind: "berth", index: 7, id: "old/raft", heading: 0, x: 0, z: 0 } as SimSlot;
    const newSlot = { ...oldSlot, id: "new/raft", x: 10 };
    a.bollardSlot = oldSlot; a.bow = [1, 2, 3];
    f.fleet.mooringLines(a, oldSlot, 0, 0, 0, 0);
    expect(a.bow).toEqual([1, 2, 3]); // exactly the same immutable slot keeps its cache
    f.fleet.mooringLines(a, newSlot, 10, 0, 0, 0);
    expect(a.bollardSlot).toBe(newSlot);
    expect(a.bow).toBeNull(); // neither fixture pier exists: recomputation must clear the old endpoint
  });

  it("rebuilds wreck scenery only when dead fields, live exclusions or occupied wreck slots change", async () => {
    const f = fixture();
    f.wrecks.mockImplementation(() => {}); // exercise invalidation without requiring authored cove/ground fixtures
    const dead: HarbourModel["readings"]["wrecks"] = [{ id: "dead", name: "Dead", symbol: "D", cause: "Cause", family: "exploit", deathDate: "2025-01-01", peakMcap: 1000 }];
    await f.install(model([coin("a")], dead)); f.clear();
    await f.install(model([coin("a")], dead.map((w) => ({ ...w }))));
    expect(f.wrecks).not.toHaveBeenCalled();
    await f.install(model([coin("a")], [{ ...dead[0], peakMcap: 2000 }]));
    expect(f.wrecks).toHaveBeenCalledTimes(1); f.clear();
    await f.install(model([coin("a"), coin("dead")], [{ ...dead[0], peakMcap: 2000 }]));
    expect(f.wrecks).toHaveBeenCalledTimes(1); f.clear();
    f.ctx.services.set("sim", { pose: { count: 2, slot: [3, -1] } } as unknown as ServiceMap["sim"]);
    await f.install(model([coin("a", { state: "wrecked" }), coin("dead")], [{ ...dead[0], peakMcap: 2000 }]));
    expect(f.wrecks).toHaveBeenCalledTimes(1);
    expect(f.buoys).not.toHaveBeenCalled();
  });
});

describe("bounded fleet installation", () => {
  function queue(f: ReturnType<typeof fixture>) {
    const jobs: Array<() => void> = [];
    f.ctx.services.set("preparation", {
      submit: <T>(work: (deadline: number) => T, options: { signal?: AbortSignal }) => new Promise<T>((resolve, reject) => {
        jobs.push(() => { try { options.signal?.throwIfAborted(); resolve(work(-Infinity)); } catch (error) { reject(error); } });
      }),
      stageTexture: async () => {},
    } as unknown as PreparationService);
    const step = async () => { jobs.shift()?.(); for (let i = 0; i < 6; i++) await Promise.resolve(); };
    return { jobs, step };
  }

  it("culls hull by hull only: the batch's whole-object sphere, cached at its first test, never gates the fleet", async () => {
    const f = fixture();
    expect(f.fleet.mesh.perObjectFrustumCulled).toBe(true);
    expect(f.fleet.mesh.frustumCulled).toBe(false);
    // the sphere three would cache before the staged install poses a hull: empty, at the origin
    f.fleet.mesh.computeBoundingSphere();
    const first = f.fleet.mesh.boundingSphere!.clone();
    await f.install(model([coin("a")]));
    const a = f.fleet.byId.get("a")!;
    f.fleet.mesh.setMatrixAt(a.inst, new THREE.Matrix4().makeTranslation(-350, 0, -60));
    // a close camera on that hull (the Shoals' framing) does not see the stale sphere, yet the hull is in view
    const camera = new THREE.PerspectiveCamera(25, 1.6, 5, 9000);
    camera.position.set(-350 + 280 * Math.SQRT1_2 * Math.cos(0.454), 280 * Math.sin(0.454), -60 + 280 * Math.SQRT1_2 * Math.cos(0.454));
    camera.lookAt(-350, 0, -60); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    expect(frustum.intersectsSphere(first)).toBe(false);
    expect(frustum.containsPoint(new THREE.Vector3(-350, 0, -60))).toBe(true);
  });

  it("stages hidden additions without changing live membership, colours or revision, and keeps history at commit", async () => {
    const f = fixture(); await f.install(model([coin("a")]));
    const old = f.fleet.byId.get("a")!, source = old.source, color = old.brand.clone(), q = queue(f);
    const pending = f.system.prepareFleet(model([coin("a", { brandColor: "#AA6633" }), coin("b"), coin("c")]), undefined, 9);
    await q.step();
    expect(f.fleet.boats).toEqual([old]); expect(old.source).toBe(source); expect(old.brand.equals(color)).toBe(true);
    expect(f.fleet.modelRevision).toBe(0); expect(q.jobs).toHaveLength(1);
    await q.step();
    const inst = f.add.mock.results.at(-1)!.value as number;
    expect(f.fleet.mesh.getVisibleAt(inst)).toBe(false); expect(f.fleet.byId.has("b")).toBe(false);
    old.vx = 3; old.swing = 0.7; // the old fleet keeps running during preparation
    await q.step(); const prepared = await pending;
    expect(old.source).toBe(source); prepared.commit(); prepared.dispose();
    expect(f.fleet.byId.get("a")).toBe(old); expect([old.vx, old.swing]).toEqual([3, 0.7]);
    expect(f.fleet.modelRevision).toBe(9); expect(f.fleet.needsFullPose).toBe(true);
    expect(f.fleet.boats.map((b) => b.id)).toEqual(["a", "b", "c"]);
  });

  it("releases superseded hidden instances and never publishes its changed source or atlas", async () => {
    const f = fixture(); await f.install(model([coin("a")])); f.clear();
    const old = f.fleet.byId.get("a")!, source = old.source, q = queue(f), controller = new AbortController();
    const pending = f.system.prepareFleet(model([coin("new"), coin("a", { symbol: "CHANGED" })]), undefined, 7, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await q.step(); const allocated = f.add.mock.results[0].value as number;
    controller.abort(); await q.step(); await rejected;
    expect(f.remove).toHaveBeenCalledExactlyOnceWith(allocated); expect(old.source).toBe(source);
    expect(f.fleet.boats).toEqual([old]); expect(f.atlas.begin).not.toHaveBeenCalled();
  });
});

describe("reserve vessels (tokenized funds)", () => {
  it("paints un-dyed canvas, blocks titan assignment, keeps stern lamps dark, and repaints cleanly on class flips", async () => {
    const f = fixture(true);

    const fund = coin("usdt-tether", {
      listingClass: "tokenized-fund",
      state: "reserve",
      brandColor: "#2255AA",
      nullPeg: false,
    });
    await f.install(model([fund]));
    const rec = f.fleet.byId.get("usdt-tether")!;
    expect(rec.reserve).toBe(true);
    expect(rec.titan).toBe(false);
    expect(rec.variant.id).toBe(f.usd.id);
    expect(rec.reading).toBe(false);
    expect(rec.lit).toBe(false);
    // Sail dye texel 4 is mode 0 (plain un-dyed woven flax canvas), while brand stays the fund's own colour
    expect(paintTexel(f, rec.inst, 4)).toEqual([0, 0, 0, 0]);
    expect(rec.brand.equals(new THREE.Color("#2255AA"))).toBe(true);
    expectPainted(f, "usdt-tether", "usd", null, { reserve: true });

    // Reading-only refresh hits the fast path without repainting
    f.clear();
    await f.install(model([{ ...fund, supply: 9999 }]));
    expect(f.paint).not.toHaveBeenCalled();

    // Flipping back to core stablecoin breaks the fast path, restores titan + dyed sails + peg reading
    f.clear();
    await f.install(model([coin("usdt-tether", { listingClass: "core-stablecoin", state: "moored", brandColor: "#2255AA", nullPeg: false })]));
    expect(rec.reserve).toBe(false);
    expect(rec.titan).toBe(true);
    expect(rec.variant.id).toBe("titan_usdt");
    expect(rec.reading).toBe(true);
    expect(paintTexel(f, rec.inst, 4)[3]).toBeGreaterThan(0);
    // the titan's hull key reaches the sail dye (Wave 1A: the silent titan-livery bug)
    expectPainted(f, null, "usd", "#2255AA", { titan: "titan_usdt", coinId: "usdt-tether" });

    // Flipping back to reserve clears titan, sail dye, and peg reading cleanly
    f.clear();
    await f.install(model([fund]));
    expect(rec.reserve).toBe(true);
    expect(rec.titan).toBe(false);
    expect(rec.variant.id).toBe(f.usd.id);
    expect(rec.reading).toBe(false);
    expect(rec.lit).toBe(false);
    expect(paintTexel(f, rec.inst, 4)).toEqual([0, 0, 0, 0]);
  });

  it("hoists FLAG_RESERVE (never distress or streamer), writes raw-linen cover tint, and keeps night lanterns unlit", async () => {
    const f = fixture();
    const fund = coin("buidl-blackrock", {
      listingClass: "tokenized-fund",
      state: "reserve",
      brandColor: "#1E5EFF",
      nullPeg: false,
    });
    await f.install(model([fund]));
    const rec = f.fleet.byId.get("buidl-blackrock")!;

    const uniforms = createWorldUniforms();
    uniforms.uWindowGlow.value = 1;
    const flags = new HouseFlags(uniforms, { texture: new THREE.Texture(), grid: new THREE.Vector4(32, 1, 1 / 32, 1) } as unknown as EmblemAtlas, 16);
    const riding = new RidingLights(uniforms, 16);
    cleanups.push(() => { flags.dispose(); riding.dispose(); });

    const camera = new THREE.PerspectiveCamera(45, 1.5, 1, 20000);
    camera.position.set(0, 40, 80); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
    const sim = {
      resumeHolding: false,
      slotOf: () => ({ kind: "shoals", swing: 5 }), // even if slotOf reported shoals, reserve vessels never hoist distress
      wind: { displayFromRad: -1, strength: 0.35 },
      layout: { slots: [{ kind: "reserve", swing: 5, x: 0, z: 0 }] },
      pose: {
        count: 1, ids: ["buidl-blackrock"], position: [0, 0, 0], heading: [0], phase: [PH_ANCHORED],
        sailState: [0], heel: [0], slot: [0], lines: [1], event: [0], drift: [0, 0], pitch: [0], outing: [0],
      },
    };
    const wake = { stamp: vi.fn() };
    const ctx = {
      camera, renderer: { domElement: { clientHeight: 600 }, getPixelRatio: () => 1 }, rig: { distance: 100 }, uniforms,
      services: new Map<string, unknown>([
        ["model", { boats: [fund], truth: { stablecoins: { state: "current" }, pegSummary: { state: "current" } } }],
        ["sim", sim],
        ["ocean", { heightAt: () => 0, hullHeights: (_x: number, _z: number, _bx: number, _bz: number, _px: number, _pz: number, out: Float64Array) => { out.fill(0); } }],
        ["wake", wake],
        ["motion", { reduced: false, still: false, subscribe: () => () => {} }],
      ]) as Services,
    } as unknown as EngineContext;
    const lines = { begin: vi.fn(), add: vi.fn(), throwLine: vi.fn(), end: vi.fn(), lines: 0 };
    Object.assign(f.system, { flags, riding, lines, logosAsked: true, coveState: "done" });

    const frame: FrameState = { delta: 1 / 60, elapsed: 2, nowMs: 0 };
    f.system.update(frame, ctx);

    // Exactly one flag hoisted: FLAG_RESERVE (never distress, never streamer)
    expect(flags.mesh.count).toBe(1);
    const brandAttr = flags.mesh.geometry.getAttribute("aBrand") as THREE.InstancedBufferAttribute;
    expect(brandAttr.getW(0)).toBe(FLAG_RESERVE);
    // Flag carries the fund's own earth-pigment brand colour for its hoist stripe
    expect(brandAttr.getX(0)).toBeCloseTo(rec.flagBrand.r, 5);
    expect(brandAttr.getY(0)).toBeCloseTo(rec.flagBrand.g, 5);
    expect(brandAttr.getZ(0)).toBeCloseTo(rec.flagBrand.b, 5);

    // Furled sail cover RGB in uFleetData texel 1 is calm raw linen (#D8CCB4), NOT the bright blue brand
    const linen = new THREE.Color("#D8CCB4");
    const off = rec.inst * FLEET_DATA_TEXELS * 4;
    expect(f.fleet.data[off + 4]).toBeCloseTo(linen.r, 5);
    expect(f.fleet.data[off + 5]).toBeCloseTo(linen.g, 5);
    expect(f.fleet.data[off + 6]).toBeCloseTo(linen.b, 5);

    // Stern lantern glass and analytical riding lights stay dark at night
    expect(f.fleet.data[(rec.inst * FLEET_DATA_TEXELS + 2) * 4 + 2]).toBe(0);
    expect(riding.count).toBe(0);

    // Anchor rode enters the water cleanly for reserve slot (ay = bob - 0.1)
    expect(lines.add).toHaveBeenCalledTimes(1);
    expect(lines.add.mock.calls[0][1]).toBeLessThan(0);

    // Soft contact ring (calm contactK ~ 0.3), never shoals breaking surf (> 1.0)
    expect(wake.stamp).toHaveBeenCalledTimes(1);
    expect(wake.stamp.mock.calls[0][5]).toBeLessThan(0.5);

    // Also test normal moored phase
    sim.pose.phase[0] = PH_MOORED;
    f.system.update(frame, ctx);
    expect(flags.mesh.count).toBe(1);
    expect(brandAttr.getW(0)).toBe(FLAG_RESERVE);
  });
});

describe("v3 brand-coloured sails (Wave 1A)", () => {
  it("passes the coin's rig (never the kit's \"titan\" family) as the peg family: USD titans print no header, gold the gold one", async () => {
    setWoodblockLivery(true);
    try {
      const f = fixture(true);
      const coins = [
        coin("usdt-tether", { brandColor: "#33705f" }), coin("usdc-circle", { brandColor: "#2775ca" }),
        coin("xaut-tether", { brandColor: "#c8a24c", rig: "gold", pegType: "peggedGOLD" }),
      ];
      await f.install(model(coins));
      const header = (id: string) => Math.floor(paintTexel(f, f.fleet.byId.get(id)!.inst, 5)[3] / 8) % 8;
      for (const id of ["usdt-tether", "usdc-circle", "xaut-tether"]) {
        expect(f.fleet.byId.get(id)!.titan, id).toBe(true);
        expect(f.fleet.byId.get(id)!.variant.family, id).toBe("titan");
        expect(paintTexel(f, f.fleet.byId.get(id)!.inst, 4)[3], id).toBe(3);
      }
      expect(header("usdt-tether")).toBe(0);
      expect(header("usdc-circle")).toBe(0);
      expect(header("xaut-tether")).toBe(2);
      expectPainted(f, null, "usd", "#2775ca", { titan: "titan_usdc", coinId: "usdc-circle" });
      expectPainted(f, null, "gold", "#c8a24c", { titan: "titan_xaut", coinId: "xaut-tether" });
      // a rig-only change repaints her (header follows the peg family)
      f.clear();
      await f.install(model([coins[0], coins[1], { ...coins[2], rig: "usd" }]));
      expectPainted(f, null, "usd", "#c8a24c", { titan: "titan_xaut", coinId: "xaut-tether" });
      expect(header("xaut-tether")).toBe(0);
    } finally {
      setWoodblockLivery(false);
    }
  });

  it("prints Reserve Anchorage's linen explicitly (mode 1, RESERVE_LINEN), never the kit canvas (mode 0)", async () => {
    setWoodblockLivery(true);
    try {
      const f = fixture(true);
      await f.install(model([coin("buidl-blackrock", { listingClass: "tokenized-fund", state: "reserve", brandColor: "#1E5EFF", brandSecondary: "#ffcc00" })]));
      const rec = f.fleet.byId.get("buidl-blackrock")!;
      expect(rec.reserve).toBe(true);
      expectPainted(f, "buidl-blackrock", "usd", null, { secondary: "#ffcc00", reserve: true });
      const cloth = paintTexel(f, rec.inst, 4);
      expect(cloth[3]).toBe(1);
      linear(PEG_CLOTH_PALETTE.reserve).forEach((v, i) => expect(cloth[i]).toBeCloseTo(v, 5));
      // no brand tint, no motif texel
      expect(paintTexel(f, rec.inst, 5)).toEqual([0, 0, 0, 0]);
    } finally {
      setWoodblockLivery(false);
    }
  });

  it("binds every titan's brand-forward livery and repaints on a secondary-colour change", async () => {
    setWoodblockLivery(true);
    try {
      const f = fixture(true);
      await f.install(model([coin("usdt-tether", { brandColor: "#33705f", brandSecondary: "#57b299" }), coin("a", { brandSecondary: "#ddeeff" })]));
      const titan = f.fleet.byId.get("usdt-tether")!, a = f.fleet.byId.get("a")!;
      expect(titan.titan).toBe(true);
      expectPainted(f, null, "usd", "#33705f", { titan: "titan_usdt", secondary: "#57b299", coinId: "usdt-tether" });
      // a secondary-only change repaints that hull alone, in place
      f.clear();
      await f.install(model([coin("usdt-tether", { brandColor: "#33705f", brandSecondary: "#57b299" }), coin("a", { brandSecondary: "#224466" })]));
      expectPainted(f, "a", "usd", "#5588AA", { secondary: "#224466" }, true);
      expect(f.fleet.byId.get("a")).toBe(a);
      for (const spy of [f.add, f.remove, f.geometryChange]) expect(spy).not.toHaveBeenCalled();
    } finally {
      setWoodblockLivery(false);
    }
  });
});

interface FleetDataHarness {
  data: Float32Array;
  uniforms: { uFleetData: THREE.IUniform<THREE.DataTexture> };
  ensureData(max: number): void;
  writeData(inst: number, furl: number, swing: number, hi: number, r: number, g: number, b: number, slot: number): void;
  uploadData(): void;
}

describe("fleet upload ownership", () => {
  it("uploads only changed whole rows and compares stored Float32 values", () => {
    const fleet = new FleetSystem() as unknown as FleetDataHarness;
    fleet.ensureData(300);
    const texture = fleet.uniforms.uFleetData.value;
    const version = texture.version;
    // an instance whose texels lie on the texture's second row (256 texels a row, FLEET_DATA_TEXELS each)
    const second = Math.ceil(256 / FLEET_DATA_TEXELS) + 1;
    fleet.writeData(0, 0.1, 0, 0, 0.3, 0.4, 0.5, 3);
    fleet.writeData(second, 0.2, 0, 0, 0.3, 0.4, 0.5, 4);
    fleet.uploadData();
    expect(texture.updateRanges).toEqual([{ start: 0, count: 1024 }, { start: 1024, count: 1024 }]);
    expect(texture.version).toBe(version + 1);
    // Repeated writes before a render must not lose or multiply pending dirty rows.
    fleet.writeData(0, 0.15, 0, 0, 0.3, 0.4, 0.5, 3);
    fleet.uploadData();
    expect(texture.updateRanges).toHaveLength(2);
    texture.clearUpdateRanges(); // renderer consumption
    const consumedVersion = texture.version;
    fleet.writeData(0, 0.15, 0, 0, 0.3, 0.4, 0.5, 3);
    fleet.uploadData();
    expect(texture.updateRanges).toEqual([]);
    expect(texture.version).toBe(consumedVersion);
    // Reusing an instance on a model refresh must dirty its old row with the new values.
    fleet.writeData(second, 0.8, 0, 0, 0.8, 0.4, 0.5, 9);
    fleet.uploadData();
    expect(texture.updateRanges).toEqual([{ start: 1024, count: 1024 }]);
    const before = fleet.data.slice();
    fleet.ensureData(600);
    fleet.writeData(500, 1, 0, 0, 1, 1, 1, 0);
    fleet.uploadData();
    expect(fleet.uniforms.uFleetData.value.updateRanges).toContainEqual({ start: 0, count: 1024 });
    expect(fleet.data.slice(0, before.length)).toEqual(before);
    expect(fleet.uniforms.uFleetData.value.version).toBeGreaterThan(0);
    fleet.uniforms.uFleetData.value.dispose();
  });

  it("limits fender matrices to the active prefix and uploads nothing when empty", () => {
    const fenders = new Fenders();
    fenders.begin();
    fenders.add(new THREE.Matrix4(), 10, 2, 1.2, 1, 1, 0);
    fenders.end();
    expect(fenders.mesh.count).toBe(3);
    expect(fenders.mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 3 * 16 }]);
    const version = fenders.mesh.instanceMatrix.version;
    fenders.begin(); fenders.end();
    expect(fenders.mesh.count).toBe(0);
    expect(fenders.mesh.instanceMatrix.version).toBe(version);
    fenders.dispose();
  });
});

it("stages the final phase, adopts updated bounds and skips unchanged lens rows", async () => {
  const f = fixture(), rows = [coin("a"), coin("b")];
  let version = 0;
  f.ctx.services.set("preparation", {
    submit: async (work: (deadline: number) => void) => work(Infinity),
    stageTexture: async (texture: THREE.DataTexture) => {
      expect(f.fleet.paint[PT + 11]).toBe(1);
      version = texture.version;
    },
  } as unknown as PreparationService);
  const pending = await f.system.prepareFleet(model(rows), undefined, 1);
  f.usd.top = 17;
  (f.system as unknown as { rigRadii: Map<HullVariant, number> }).rigRadii.set(f.usd, 19);
  pending.commit(); pending.dispose();
  expect(f.fleet.uniforms.uFleetPaint.value.version).toBe(version);
  for (const boat of f.fleet.boats) {
    expect(boat.top).toBe(17 * boat.scale);
    expect(boat.visualRadius).toBe(19 * boat.scale);
  }
  f.system.setChartLens("grade");
  const inkVersion = f.fleet.uniforms.uFleetPaint.value.version;
  f.clear();
  await f.install(model(rows));
  expect(f.paint).not.toHaveBeenCalled();
  expect(f.fleet.uniforms.uFleetPaint.value.version).toBe(inkVersion);
});

it("clears motion, glow and stencil when a scenery instance reuses a boat ID", async () => {
  const f = fixture();
  await f.install(model([coin("a")]));
  const { mesh, data } = f.fleet, b = f.fleet.boats[0];
  data.fill(1, b.inst * 16 + 8, b.inst * 16 + 16);
  mesh.deleteInstance(b.inst);
  const id = (f.system as unknown as { addInstance(g: number): number }).addInstance(b.geomWreck);
  expect(id).toBe(b.inst);
  expect([...data.subarray(id * 16 + 8, id * 16 + 16)]).toEqual(Array(8).fill(0));
});

it("frees all four instance buffers, owned lights, placeholders and fleet services", () => {
  const system = new FleetSystem(), u = createWorldUniforms(), scene = new THREE.Scene();
  const remove = vi.fn(), lights = { add: vi.fn().mockReturnValueOnce(1).mockReturnValueOnce(2), remove };
  const services = new Map<string, unknown>([["lights", lights], ["mastheads", {}], ["cove", {}]]);
  const ctx = { services, scene } as unknown as EngineContext;
  const fenders = new Fenders(), flags = new HouseFlags(u, { texture: new THREE.Texture(), grid: new THREE.Vector4() } as unknown as EmblemAtlas, 4);
  const toro = new ToroNagashi({ x: 0, z: 0, y: 0, rx: 1, rz: 1 });
  scene.add(fenders.mesh, flags.mesh, toro.mesh, toro.reflectMesh);
  const fleet = system as unknown as { hoverLantern: HoverLantern; coveStage: object; uniforms: { uEmblems: THREE.IUniform<THREE.Texture>; uBoards: THREE.IUniform<THREE.Texture> } };
  const disposals = [fenders.mesh, flags.mesh, toro.mesh, toro.reflectMesh, fleet.uniforms.uEmblems.value, fleet.uniforms.uBoards.value].map((obj) => {
    const spy = vi.fn();
    (obj as THREE.EventDispatcher<{ dispose: object }>).addEventListener("dispose", spy);
    return spy;
  });
  Object.assign(system, { fenders, flags });
  Object.assign(fleet.coveStage, { lights: [3, 4], glow: 5 });
  for (const id of ["a", "b"]) fleet.hoverLantern.update(ctx, { id, cx: 0, cy: 0, cz: 0, top: 1 }, 0.1);
  toro.dispose();
  system.dispose(ctx);
  for (const spy of disposals) expect(spy).toHaveBeenCalledOnce();
  expect(remove.mock.calls.flat().sort()).toEqual([1, 2, 3, 4, 5]);
  expect([...services.keys()]).toEqual(["lights"]);
  expect(scene.children).toEqual([]);
});
