import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferred } from "./engine/deferred";
import type { EngineContext, FrameState, WorldSystem } from "./engine/types";
import { decorationsReady, lazySystem, MomentsStage, OfficeWorksSystem, SYSTEMS, vigilReady } from "./systems";

const frame = { elapsed: 1, delta: 0.016, nowMs: 0 } as FrameState;
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

function context(extra: { preparation?: { prepareGroup(root: THREE.Object3D): Promise<void> }; signal?: AbortSignal } = {}) {
  const assets = { decorationsReady: false, vigilReady: false };
  const services = new Map<string, unknown>();
  if (extra.preparation) services.set("preparation", extra.preparation);
  const ctx = { scene: new THREE.Scene(), assets, services, signal: extra.signal } as unknown as EngineContext;
  return { ctx, assets };
}

/** A stand-in implementation recording its lifecycle; `adds` puts a visible mesh in the scene during init. */
function implementation(options: { adds?: boolean; init?: () => Promise<void> | void } = {}) {
  const log: string[] = [];
  const built: Impl[] = [];
  class Impl implements WorldSystem {
    readonly name = "impl";
    readonly mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    constructor() { built.push(this); log.push("construct"); }
    init(ctx: EngineContext): Promise<void> | void {
      log.push("init");
      if (options.adds) ctx.scene.add(this.mesh);
      return options.init?.();
    }
    update(): void { log.push("update"); }
    resize(width: number, height: number): void { log.push(`resize ${width}x${height}`); }
    dispose(ctx: EngineContext): void { log.push("dispose"); ctx.scene.remove(this.mesh); }
  }
  return { Impl, log, built };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("world system registry", () => {
  beforeEach(() => vi.stubGlobal("location", { search: "", hash: "" }));

  it("keeps the 20-system registration and update order (docs/pharosville/RUNTIME_FACTS.md)", () => {
    expect(SYSTEMS.map((make) => make().name)).toEqual([
      "season", "layout", "data", "readings", "weather", "sky", "ocean", "archipelago", "island", "vegetation",
      "groundcover", "lighthouse", "civic", "fleet", "life", "identity", "office-works", "moments-stage", "lights", "beam",
    ]);
  });

  it("keeps the registry's constructor names for the runtime-facts generator", () => {
    const source = readFileSync(new URL("./systems.ts", import.meta.url), "utf8");
    const registry = /export const SYSTEMS[\s\S]*?=\s*\[([\s\S]*?)\];/.exec(source)![1];
    expect([...registry.matchAll(/new\s+([A-Za-z0-9]+)\(/g)].map((m) => m[1])).toEqual([
      "SeasonSystem", "LayoutSystem", "DataSystem", "ReadingsSystem", "WeatherSystem", "SkySystem", "OceanSystem",
      "ArchipelagoSystem", "IslandSystem", "LazyVegetationSystem", "LazyGroundCoverSystem", "LighthouseSystem", "CivicSystem",
      "FleetSystem", "LazyLifeSystem", "LazyIdentitySystem", "OfficeWorksSystem", "MomentsStage", "LightsSystem", "BeamSystem",
    ]);
  });

  it("keeps the lazy implementations out of harbour-app: no static importer anywhere in the app source", () => {
    const root = new URL("./", import.meta.url).pathname;
    const lazy = ["world/vegetation-system", "world/groundcover-system", "civic/office-works", "life/moments-stage"];
    const files = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(join(root, file), "utf8");
      for (const statement of source.match(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"[^"]+"/gm) ?? []) {
        const spec = /from\s+"([^"]+)"/.exec(statement)![1];
        if (!spec.startsWith(".")) continue;
        const target = join(file, "..", spec).replace(/\\/g, "/");
        if (lazy.includes(target)) offenders.push(`${file} → ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
    const systems = readFileSync(join(root, "systems.ts"), "utf8");
    for (const module of lazy) expect(systems).toContain(`import("./${module}")`);
  });

  it.each([
    ["office-works", () => new OfficeWorksSystem()],
    ["moments-stage", () => new MomentsStage()],
  ] as const)("defers %s behind the decorations frontier", async (name, make) => {
    const { ctx, assets } = context();
    const system = make();
    expect(system.name).toBe(name);
    await system.init(ctx);
    system.update(frame, ctx);
    expect(system.requested).toBe(false);
    assets.decorationsReady = true;
    system.update(frame, ctx);
    expect(system.requested).toBe(true);
    system.dispose(ctx);
  });
});

describe("lazySystem()", () => {
  it("requests nothing until init ran and the gate opened, then loads, builds and inits once", async () => {
    const { Impl, log, built } = implementation();
    const load = vi.fn(async () => Impl);
    const Lazy = lazySystem("demo", load, decorationsReady);
    const { ctx, assets } = context();
    const lazy = new Lazy();
    expect(lazy.name).toBe("demo");
    assets.decorationsReady = true;
    lazy.update(frame, ctx);                          // not initialised: the registry entry never started
    expect(lazy.requested).toBe(false);
    assets.decorationsReady = false;
    await lazy.init(ctx);
    lazy.update(frame, ctx);
    expect(lazy.requested).toBe(false);
    expect(load).not.toHaveBeenCalled();
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    expect(lazy.requested).toBe(true);
    lazy.update(frame, ctx);
    await flush();
    expect(load).toHaveBeenCalledOnce();
    expect(built).toHaveLength(1);
    lazy.update(frame, ctx);
    lazy.resize?.(640, 480, ctx);
    lazy.dispose(ctx);
    lazy.update(frame, ctx);
    expect(log).toEqual(["construct", "init", "update", "resize 640x480", "dispose"]);
  });

  it("follows the vigil frontier when gated on it", async () => {
    const { Impl } = implementation();
    const load = vi.fn(async () => Impl);
    const lazy = new (lazySystem("late", load, vigilReady))();
    const { ctx, assets } = context();
    await lazy.init(ctx);
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    expect(lazy.requested).toBe(false);
    assets.vigilReady = true;
    lazy.update(frame, ctx);
    expect(lazy.requested).toBe(true);
    await flush();
    expect(load).toHaveBeenCalledOnce();
  });

  it("never builds an implementation once disposed while its chunk loads", async () => {
    const { Impl, built } = implementation();
    const chunk = deferred<typeof Impl>();
    const lazy = new (lazySystem("demo", () => chunk.promise, decorationsReady))();
    const { ctx, assets } = context();
    await lazy.init(ctx);
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    lazy.dispose(ctx);
    chunk.resolve(Impl);
    await flush();
    expect(built).toEqual([]);
  });

  it("warns once with its label when the chunk fails, and stays quiet after an abort", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = new (lazySystem("demo", async () => { throw new Error("offline"); }, decorationsReady, { label: "demo kit" }))();
    const { ctx, assets } = context();
    await failing.init(ctx);
    assets.decorationsReady = true;
    failing.update(frame, ctx);
    failing.update(frame, ctx);
    await flush();
    expect(warn).toHaveBeenCalledExactlyOnceWith("[harbour] demo kit unavailable", expect.any(Error));

    warn.mockClear();
    const controller = new AbortController();
    const chunk = deferred<new () => WorldSystem>();
    const aborted = new (lazySystem("demo", () => chunk.promise, decorationsReady))();
    const live = context({ signal: controller.signal });
    await aborted.init(live.ctx);
    live.assets.decorationsReady = true;
    aborted.update(frame, live.ctx);
    controller.abort();
    await flush();
    expect(warn).not.toHaveBeenCalled();
  });

  it("disposes an implementation whose init fails, and never updates or resizes it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { Impl, log, built } = implementation({ adds: true, init: async () => { throw new Error("no kit"); } });
    const lazy = new (lazySystem("demo", async () => Impl, decorationsReady))();
    const { ctx, assets } = context();
    await lazy.init(ctx);
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    await flush();
    lazy.update(frame, ctx); lazy.resize?.(1, 1, ctx); lazy.dispose(ctx);
    expect(log).toEqual(["construct", "init", "dispose"]);
    expect(built[0].mesh.parent).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("disposes an implementation once its init settles after the entry was disposed", async () => {
    const gate = deferred<void>();
    const { Impl, log } = implementation({ init: () => gate.promise });
    const lazy = new (lazySystem("demo", async () => Impl, decorationsReady))();
    const { ctx, assets } = context();
    await lazy.init(ctx);
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    await flush();
    lazy.update(frame, ctx);
    lazy.dispose(ctx);
    expect(log).toEqual(["construct", "init"]); // not torn down mid-init
    gate.resolve();
    await flush();
    lazy.update(frame, ctx);
    expect(log).toEqual(["construct", "init", "dispose"]);
  });

  it("prepare: compiles init's scene additions detached and publishes the implementation only then", async () => {
    const gate = deferred<void>();
    const prepareGroup = vi.fn(() => gate.promise);
    const { Impl, log, built } = implementation({ adds: true });
    const lazy = new (lazySystem("staged", async () => Impl, decorationsReady, { prepare: true }))();
    const { ctx, assets } = context({ preparation: { prepareGroup } });
    await lazy.init(ctx);
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    await flush();
    const mesh = built[0].mesh;
    expect(prepareGroup).toHaveBeenCalledExactlyOnceWith(mesh);
    expect(mesh.parent).toBe(ctx.scene);
    expect(mesh.visible).toBe(false);                 // hidden while it compiles
    lazy.update(frame, ctx);
    expect(log).not.toContain("update");              // not published yet
    gate.resolve();
    await flush();
    expect(mesh.visible).toBe(true);
    lazy.update(frame, ctx);
    expect(log).toEqual(["construct", "init", "update"]);
    // the capture listener is gone: later additions are left alone
    const later = new THREE.Object3D();
    ctx.scene.add(later);
    expect(later.visible).toBe(true);
    lazy.dispose(ctx);
  });

  it("prepare: retries superseded preparation, then shows the current scenery", async () => {
    const abort = () => Promise.reject(new DOMException("superseded", "AbortError"));
    const prepareGroup = vi.fn(abort);
    const { Impl, log, built } = implementation({ adds: true });
    const lazy = new (lazySystem("staged", async () => Impl, decorationsReady, { prepare: true }))();
    const { ctx, assets } = context({ preparation: { prepareGroup } });
    await lazy.init(ctx);
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    await flush(); await flush();
    expect(prepareGroup).toHaveBeenCalledTimes(3);
    expect(built[0].mesh.visible).toBe(true);
    lazy.update(frame, ctx);
    expect(log).toContain("update");
  });

  it("prepare: a real preparation failure disposes the implementation and warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const prepareGroup = vi.fn(async () => { throw new Error("link failed"); });
    const { Impl, log, built } = implementation({ adds: true });
    const lazy = new (lazySystem("staged", async () => Impl, decorationsReady, { prepare: true, label: "stage" }))();
    const { ctx, assets } = context({ preparation: { prepareGroup } });
    await lazy.init(ctx);
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    await flush();
    expect(warn).toHaveBeenCalledExactlyOnceWith("[harbour] stage unavailable", expect.any(Error));
    expect(built[0].mesh.parent).toBeNull();
    lazy.update(frame, ctx);
    expect(log).toEqual(["construct", "init", "dispose"]);
  });

  it("prepare: disposal while compiling tears the implementation down instead of publishing it", async () => {
    const gate = deferred<void>();
    const { Impl, log, built } = implementation({ adds: true });
    const lazy = new (lazySystem("staged", async () => Impl, decorationsReady, { prepare: true }))();
    const { ctx, assets } = context({ preparation: { prepareGroup: () => gate.promise } });
    await lazy.init(ctx);
    assets.decorationsReady = true;
    lazy.update(frame, ctx);
    await flush();
    lazy.dispose(ctx);
    gate.resolve();
    await flush();
    expect(log).toEqual(["construct", "init", "dispose"]);
    expect(built[0].mesh.parent).toBeNull();
  });
});
