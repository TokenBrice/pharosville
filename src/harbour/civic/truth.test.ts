import type { ServiceMap, Services } from "../engine/services";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineContext, FrameState } from "../engine/types";
import { buildHarbourModel } from "../model/build";
import type { HarbourModel } from "../model/types";
import { makePayloads, T0_MS } from "../sim/test-fixtures";
import type { CivicBoards } from "./boards";
import { CivicSystem } from "./civic-system";
import { OfficeWorksSystem } from "./office-works";

const frame = { delta: 0.016, elapsed: 0, nowMs: T0_MS } as FrameState;
const context = (model: HarbourModel) => ({ services: new Map([["model", model]]) as Services }) as unknown as EngineContext;
afterEach(() => vi.unstubAllGlobals());
function civic() { vi.stubGlobal("location", { search: "" }); return new CivicSystem(); }

describe("civic source truth transitions", () => {
  it.each(["stale", "unknown"] as const)("banks %s flows without discarding the retained records", (state) => {
    const system = civic();
    const payloads = makePayloads();
    system.update(frame, context(buildHarbourModel(payloads, T0_MS, { dead: [] })));
    expect(system["flows"].banked).toBe(false);
    payloads.mintBurn = { ...payloads.mintBurn!, meta: state === "unknown" ? null : { ...payloads.mintBurn!.meta!, status: "stale" } };
    const model = buildHarbourModel(payloads, T0_MS, { dead: [] });
    system.update(frame, context(model));
    expect(system["flows"]).toMatchObject({ banked: true, dominance: 0, mint: { activity: 0 }, burn: { activity: 0 } });
    expect(model.readings.flows.hourly).toHaveLength(24);
  });
  it.each([undefined, "partial", "complete"] as const)("enters Customs only for a fully valued day (%s)", (valuation) => {
    const system = civic(), model = buildHarbourModel(makePayloads(), T0_MS, { dead: [] });
    const flows = model.readings.flows;
    flows.hourly.forEach((h, i) => Object.assign(h, { valuation: i ? "complete" : valuation }));
    system["boards"] = { paint: vi.fn() } as unknown as CivicBoards;
    system["dial"] = { x: 0, y: 0, w: 1, h: 1 };
    system.update(frame, context(model));
    system["paintFlows"]();
    expect(system["flowKey"] === "banked").toBe(valuation !== "complete");
  });

  it("neutralizes the grade board when its source ages, even if grades do not change", () => {
    const system = civic(), paint = vi.fn();
    system["boards"] = { paint } as unknown as CivicBoards;
    system["grades"] = {} as NonNullable<CivicSystem["grades"]>;
    const payloads = makePayloads();
    system.update(frame, context(buildHarbourModel(payloads, T0_MS, { dead: [] })));
    system["paintGrades"]();
    const currentKey = system["gradeKey"];
    payloads.safetyGrades = { ...payloads.safetyGrades!, meta: { ...payloads.safetyGrades!.meta!, status: "stale" } };
    system.update(frame, context(buildHarbourModel(payloads, T0_MS, { dead: [] })));
    system["paintGrades"]();
    expect(paint).toHaveBeenCalledTimes(2);
    expect(system["gradeKey"]).not.toBe(currentKey);
    // no tally, no seal (unprinted stone) and no stele printed while the grades are stale
    expect(system["gradeKey"]).toBe("current:stale:none:-:");
  });
  it("lowers movers when chain evidence stops being current, with identical retained rows", () => {
    const system = civic(), place = vi.fn(), paint = vi.fn();
    system["boards"] = { place, paint } as unknown as CivicBoards;
    const up = {}, down = {};
    system["movers"] = { up, down, hoist: { up: new THREE.Vector3(), down: new THREE.Vector3() }, size: [1, 1] } as NonNullable<CivicSystem["movers"]>;
    system["crests"] = { img: {} as HTMLImageElement, chains: { ethereum: { flag: [0, 0, 1, 1] } } };
    const payloads = makePayloads();
    const ctx = context(buildHarbourModel(payloads, T0_MS, { dead: [] }));
    const rows = [{ name: "Ethereum", id: "ethereum", change24hPct: 0.1 }];
    ctx.services.set("feed", { payloads: { chains: { data: { chains: rows } } } } as unknown as ServiceMap["feed"]);
    system.update(frame, ctx); system["paintMovers"](ctx, [0, 0]);
    const currentKey = system["moversKey"];
    expect(currentKey).toBe("current:ethereum:-");
    ctx.services.set("model-payloads", { chains: { data: { chains: rows } } } as unknown as ServiceMap["model-payloads"]);
    ctx.services.set("feed", { payloads: { chains: { data: { chains: [{ ...rows[0], change24hPct: -2 }] } } } } as unknown as ServiceMap["feed"]);
    system["paintMovers"](ctx, [0, 0]);
    expect(system["moversKey"]).toBe(currentKey);
    expect(place).toHaveBeenCalledTimes(2);
    payloads.chains = { ...payloads.chains!, meta: null };
    ctx.services.set("model", buildHarbourModel(payloads, T0_MS, { dead: [] }));
    system.update(frame, ctx); system["paintMovers"](ctx, [0, 0]);
    expect(system["moversKey"]).not.toBe(currentKey);
    expect(place.mock.calls.slice(-2).every((call) => call[3] === false)).toBe(true);
  });
});

describe("civic decorations frontier", () => {
  it("defers the shipyard build until the decorations frontier opens", () => {
    const system = civic();
    const pending = { yp: {}, stageSpec: {}, layout: {}, mats: {} } as NonNullable<CivicSystem["yardPending"]>;
    const buildYard = vi.fn(async () => {});
    system["yardPending"] = pending;
    system["buildYard"] = buildYard;
    const assets: { decorationsReady?: boolean } = { decorationsReady: false };
    const ctx = { services: new Map(), uniforms: {}, assets } as unknown as EngineContext;
    system.update(frame, ctx);
    expect(buildYard).not.toHaveBeenCalled();
    expect(system["yardPending"]).toBe(pending);
    assets.decorationsReady = true;
    system.update(frame, ctx);
    expect(buildYard).toHaveBeenCalledExactlyOnceWith(pending.yp, pending.stageSpec, pending.layout, pending.mats, assets);
    expect(system["yardPending"]).toBeNull();
  });
});

describe("civic resource lifetime", () => {
  const plot = { id: "hall", kind: "hall", position: [0, 0, 0], rotationY: 0 };
  const fixture = () => {
    const fx = { refs: 0, noise: new THREE.Texture(), release: vi.fn() };
    const assets = { gltf: vi.fn(), json: vi.fn().mockResolvedValue({ kinds: { hall: { nodes: [], file: "hall.glb" } } }), releaseGltf: vi.fn() };
    const mats = { apply: vi.fn(), staticDepth: { add: vi.fn() } };
    const services = new Map<string, unknown>([["motion", {}], ["layout", { civic: [plot] }], ["fx:textures", Promise.resolve(fx)], ["materials", mats]]);
    const ctx = { scene: new THREE.Scene(), assets, services } as unknown as EngineContext;
    return { fx, assets, ctx, mats };
  };

  it("releases late textures before requesting a manifest", async () => {
    const { fx, ctx, assets } = fixture(), system = civic();
    const init = system.init(ctx);
    system.dispose(ctx);
    await init;
    expect(fx.release).toHaveBeenCalledOnce();
    expect(assets.json).not.toHaveBeenCalled();
    expect(ctx.services.has("civic")).toBe(false);
  });

  it("does not port late plots or register depth proxies after teardown", async () => {
    const { fx, ctx, assets, mats } = fixture(), system = civic();
    assets.gltf.mockImplementation(async () => {
      system.dispose(ctx);
      return { scene: new THREE.Group().add(new THREE.Mesh()) };
    });
    await system.init(ctx);
    expect(assets.gltf).toHaveBeenCalledOnce();
    expect(fx.release).toHaveBeenCalledOnce();
    expect(mats.apply).not.toHaveBeenCalled();
    expect(mats.staticDepth.add).not.toHaveBeenCalled();
    expect(ctx.scene.children).toHaveLength(0);
  });

  it("pivots and releases private office geometry without modifying cached meshes", async () => {
    const { ctx, assets } = fixture(), system = new OfficeWorksSystem();
    const material = new THREE.MeshBasicMaterial();
    const source = new THREE.Mesh(new THREE.BoxGeometry(), material), root = new THREE.Group();
    source.name = "works_wheel";
    const original = source.geometry.attributes.position.array.slice();
    const spec = { file: "office-works.glb", nodes: [{ name: source.name, origin: [1, 2, 3] }],
      anchors: { flank: { base: { pos: [0, 0, 0], rotY: 0 } } } };
    assets.json.mockResolvedValue({ kinds: { "office-works": spec } });
    assets.gltf.mockResolvedValue({ scene: new THREE.Group().add(source) });
    await system["load"](ctx, new Map([["base", { kind: "harbour-office:base", root }]]));
    const wheel = root.getObjectByName(source.name) as THREE.Mesh;
    expect(wheel.position.toArray()).toEqual([1, 2, 3]);
    expect(wheel.geometry).not.toBe(source.geometry);
    expect(source.geometry.attributes.position.array).toEqual(original);
    expect(source.position.lengthSq()).toBe(0);
    expect(assets.releaseGltf).toHaveBeenCalledWith("/harbour/civic/office-works.glb");
    const dispose = vi.fn();
    wheel.geometry.addEventListener("dispose", dispose);
    system.dispose();
    expect(dispose).toHaveBeenCalledOnce();
    expect(root.children).toHaveLength(0);
    source.geometry.dispose();
    material.dispose();
  });

  it("uses physical height for embers, including before the resolution uniform is ready", () => {
    const { ctx } = fixture(), system = civic(), update = vi.fn();
    system["plots"] = [{} as never];
    system["burn"] = { update } as unknown as CivicSystem["burn"];
    const resolution = { y: 1 };
    Object.assign(ctx, { uniforms: { uResolution: { value: resolution } }, renderer: { domElement: { height: 1200, clientHeight: 600 } } });
    system.update(frame, ctx);
    expect(update.mock.calls[0][9]).toBe(1200);
    resolution.y = 900;
    system.update(frame, ctx);
    expect(update.mock.calls[1][9]).toBe(900);
  });
});
