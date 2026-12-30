import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import prelaunchProjection from "virtual:pharosville-prelaunch";
import book from "../data/prelaunch.json";
import { createWorldUniforms } from "../engine/uniforms";
import { WoodblockMaterials } from "../world/woodblock-materials";
import { mergeStatic } from "./assemble";
import { plumeLee, plumeWind } from "./burn";
import { castsInPassA, CivicSystem, clearMovingCivicShadows } from "./civic-system";
import { Shipyard } from "./shipyard";
import { activityForRate, applyFlowOverrides, civicFlows, dominanceFor, hasFlowDay, workLevels } from "./flows";
import { allocateYard, gradeTally, launchedIds, stageFor, topMovers, type PrelaunchBook, type PrelaunchCoin } from "./yard";
import * as archipelago from "../world/archipelago-system";
import type { EngineContext } from "../engine/types";
import { BLOCK_SWAY, blockSway, OfficeWorksSystem } from "./office-works";
import layoutJson from "../data/layout.json";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { HarbourLayout } from "../layout/types";
import { inWarmHueGuard, isAlarmScarlet, nightRungY } from "../world/woodblock-palette";
import { HarbourMaterials } from "../world/materials";
import { WB_SNOW } from "../world/shaders/woodblock";
import { assembleShader } from "../engine/shader-recipes";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import { COATS, EMISSIVE, fillStaffage, LANTERNA_CAP, LANTERNA_HEX, LANTERNA_RUNG, STAFFAGE, STAFFAGE_CAP, staffageStations, Workers, type WorkerSlot } from "./workers";

const hour = (mintUsd: number, burnUsd: number, i = 0) => ({ hourTs: i * 3600, netUsd: mintUsd - burnUsd, mintUsd, burnUsd, valuation: "complete" as const });
const flows = (hourly: ReturnType<typeof hour>[], extra: Partial<{ stale: boolean; available: boolean }> = {}) => ({
  hourly, net24hUsd: hourly.reduce((s, h) => s + h.netUsd, 0), scope: ["ethereum", "base", "arbitrum"], stale: false, available: true, ...extra,
});

describe("the Mint and the Burn", () => {
  it("activity is log-scaled between idle and flat out", () => {
    expect(activityForRate(0)).toBe(0);
    expect(activityForRate(4e6)).toBe(0);
    expect(activityForRate(4e7)).toBeCloseTo(0.5);
    expect(activityForRate(4e8)).toBe(1);
    expect(activityForRate(4e9)).toBe(1);
  });

  it("dominance follows the 24 h net, with a visible floor and a noise band", () => {
    expect(dominanceFor(100, 100)).toBe(0);
    expect(dominanceFor(1000, 999)).toBe(0);
    expect(dominanceFor(103, 100)).toBeCloseTo(0.35);
    expect(dominanceFor(100, 103)).toBeCloseTo(-0.35);
    expect(dominanceFor(300, 100)).toBe(1);
    expect(dominanceFor(0, 0)).toBe(0);
  });

  it("a negative net makes the Burn work harder than the Mint", () => {
    const c = civicFlows(flows(Array.from({ length: 24 }, (_, i) => hour(40e6, 80e6, i))));
    expect(c.net24hUsd).toBeLessThan(0);
    expect(c.dominance).toBeLessThan(0);
    const w = workLevels(c);
    expect(w.burn).toBeGreaterThan(w.mint);
  });

  it("never reconstructs a withheld signed net from lower-bound gross amounts", () => {
    const hourly = Array.from({ length: 24 }, (_, i) => ({ ...hour(200e6, 1e6, i), netUsd: null }));
    const c = civicFlows({ hourly, net24hUsd: null, scope: [], stale: false, available: true });
    expect(c.net24hUsd).toBeNull();
    expect(c.dominance).toBe(0);
    expect(c.mint.volume24hUsd).toBe(24 * 200e6);
  });

  it("unknown or partial hourly valuation cannot establish directional dominance", () => {
    for (const valuation of [undefined, "unknown", "partial"] as const) {
      const hourly = Array.from({ length: 24 }, (_, i) => ({ ...hour(200e6, 1e6, i), valuation }));
      const c = civicFlows({ hourly, net24hUsd: 24 * 199e6, scope: [], stale: false, available: true });
      expect(c.dominance).toBe(0);
      expect(c.net24hUsd).toBeNull();
      expect(c.mint.volume24hUsd).toBe(24 * 200e6);
    }
  });

  it("banks incomplete, duplicate and gapped daily comparisons, preserving observed totals", () => {
    const hourly = Array.from({ length: 24 }, (_, i) => hour(200e6, 1e6, i));
    expect(hasFlowDay(hourly)).toBe(true);
    for (const incomplete of [hourly.slice(1), [...hourly.slice(0, 23), hourly[22]], [...hourly.slice(0, 23), hour(1, 0, 24)]]) {
      expect(hasFlowDay(incomplete)).toBe(false);
      const c = civicFlows(flows(incomplete));
      expect(c.banked).toBe(true);
      expect(c.dominance).toBe(0);
      expect(c.mint.activity).toBe(0);
      expect(c.mint.volume24hUsd).toBeGreaterThan(0);
    }
    expect(hasFlowDay([])).toBe(false);
    expect(hasFlowDay(hourly.map((h) => ({ ...h, hourTs: h.hourTs + 1 })))).toBe(false);
  });

  it("stale or missing flows bank the fires (never drawn as a calm reading)", () => {
    const stale = civicFlows(flows([hour(1e8, 1e8)], { stale: true }));
    expect(stale.banked).toBe(true);
    expect(stale.mint.activity).toBe(0);
    expect(workLevels(stale)).toEqual({ mint: 0, burn: 0 });
    expect(stale.mint.volume24hUsd).toBe(1e8); // the panel still has the last numbers
    const none = civicFlows({ hourly: [], net24hUsd: null, scope: [], stale: false, available: false });
    expect(none.banked).toBe(true);
    expect(none.net24hUsd).toBeNull();
    expect(civicFlows(null).banked).toBe(true);
  });

  it("dev overrides take an activity or a 24 h volume", () => {
    const base = civicFlows(flows([hour(1e8, 1e8)]));
    const hi = applyFlowOverrides(base, new URLSearchParams("mint=1&burn=0.2"));
    expect(hi.mint.activity).toBeCloseTo(1);
    expect(hi.burn.activity).toBeCloseTo(0.2);
    expect(hi.dominance).toBeGreaterThan(0);
    const usd = applyFlowOverrides(base, new URLSearchParams("burn=9e9"));
    expect(usd.burn.volume24hUsd).toBe(9e9);
    expect(usd.dominance).toBeLessThan(0);
    expect(applyFlowOverrides(base, new URLSearchParams(""))).toBe(base);
  });
});

describe("the Shipyard", () => {
  const coins = (book as unknown as PrelaunchBook).coins;

  it("the book holds the registry's pre-launch coins with their phases", () => {
    expect(coins.length).toBe(book.count);
    expect(coins.length).toBeGreaterThan(11);
    expect(new Set(coins.map((c) => c.id)).size).toBe(coins.length);
    for (const c of coins) expect(c.symbol && c.name).toBeTruthy();
  });

  it("ships the compact virtual projection with the fields the yard and shipyard read", () => {
    const rows = prelaunchProjection.coins;
    expect(rows).toHaveLength(book.coins.length);
    const fields = ["id", "symbol", "name", "llamaId", "pegCurrency", "brandColor", "logo", "launchPhase", "expectedLaunchDate", "pegType"];
    for (const row of rows) expect(Object.keys(row).sort()).toEqual([...fields].sort());
    for (const raw of book.coins) {
      expect(rows.find((row) => row.id === raw.id)).toMatchObject({
        id: raw.id, symbol: raw.symbol, name: raw.name, llamaId: raw.llamaId, pegCurrency: raw.pegCurrency,
        brandColor: raw.brandColor, logo: raw.logo, launchPhase: raw.launchPhase, expectedLaunchDate: raw.expectedLaunchDate, pegType: raw.pegType,
      });
    }
    expect(rows.every((row) => !("milestones" in row) && !("launchPhaseDetail" in row))).toBe(true);
    const projected = rows as unknown as PrelaunchCoin[];
    expect(allocateYard(projected, [0], [0, 1]).length).toBe(projected.length);
  });

  it("stages follow the launch phase", () => {
    expect(stageFor("announced")).toBe("keel");
    expect(stageFor(null)).toBe("keel");
    expect(stageFor("testnet")).toBe("ribs");
    expect(stageFor("auditing")).toBe("planked");
    expect(stageFor("beta")).toBe("painted");
    expect(stageFor("launching-soon")).toBe("rigged");
    expect(stageFor("launched")).toBe("rigged");
  });

  it("rigged hulls take the slips, the rest the berths, furthest along first; every slot used once", () => {
    const plan = allocateYard(coins, [5, 4, 3, 2, 1, 0], Array.from({ length: 37 }, (_, i) => i));
    expect(plan.length).toBe(coins.length);
    const rigged = plan.filter((p) => p.stage === "rigged");
    for (const p of rigged.slice(0, 6)) expect(p.slot?.kind).toBe("slip");
    const used = plan.filter((p) => p.slot).map((p) => `${p.slot!.kind}${p.slot!.index}`);
    expect(new Set(used).size).toBe(used.length);
    const berths = plan.filter((p) => p.slot?.kind === "berth");
    const order = ["rigged", "painted", "planked", "ribs", "keel"];
    for (let i = 1; i < berths.length; i++) expect(order.indexOf(berths[i].stage)).toBeGreaterThanOrEqual(order.indexOf(berths[i - 1].stage));
  });

  it("mergeStatic preserves distinct layer masks on batched civic meshes while keeping unflagged meshes on layer 0 only", () => {
    const root = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    mat.name = "hb_kit";
    const group = new THREE.Group();
    const mA = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), mat);
    const mB = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), mat);
    mB.position.set(5, 0, 0);
    group.add(mA, mB);
    mA.layers.enable(1); mB.layers.enable(1);

    const hidden = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    hidden.position.set(-5, 0, 0);
    root.add(group, hidden);

    const merged = mergeStatic([root]);

    const layerMask = new THREE.Layers();
    layerMask.set(1);
    expect(merged.some((m) => m.name.startsWith("civic-merged-") && m.layers.test(layerMask))).toBe(true);
    expect(merged.some((m) => m.name.startsWith("civic-merged-") && !m.layers.test(layerMask))).toBe(true);

    for (const m of merged) m.geometry.dispose();
    mat.dispose();
  });

  it("is deterministic and overflows to no slot rather than overlap", () => {
    const few = allocateYard(coins, [0], [0, 1]);
    expect(few.filter((p) => p.slot).length).toBe(3);
    expect(allocateYard([...coins].reverse(), [0], [0, 1]).map((p) => p.coin.id)).toEqual(few.map((p) => p.coin.id));
  });

  it("a coin that appears live is launched (by id or DefiLlama id)", () => {
    const c: PrelaunchCoin[] = [
      { ...coins[0], id: "a-x", llamaId: null },
      { ...coins[0], id: "b-y", llamaId: "777" },
      { ...coins[0], id: "c-z", llamaId: null },
    ];
    expect([...launchedIds(c, [{ id: "a-x" }, { id: "777" }, { id: "zzz" }])].sort()).toEqual(["a-x", "b-y"]);
  });

  it("a live coin under another id but the same name and symbol is launched too (EURR: eurr-revolut ↔ 436)", () => {
    const c: PrelaunchCoin[] = [{ ...coins[0], id: "eurr-revolut", llamaId: null, name: "Revolut Euro", symbol: "EURR" }];
    expect([...launchedIds(c, [{ id: "eurr-stablr", name: "StablR Euro", symbol: "EURR" }])]).toEqual([]);
    expect([...launchedIds(c, [{ id: "436", name: "Revolut Euro", symbol: "EURR" }])]).toEqual(["eurr-revolut"]);
  });
});

describe("civic moving parts keep castShadow off", () => {
  it("clears presses, the waterwheel and crane treadwheel descendants while crane gantries still cast", () => {
    const mat = new THREE.MeshStandardMaterial();
    const mesh = (name: string) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), mat);
      m.name = name;
      m.castShadow = true;
      return m;
    };
    const gantry = mesh("crane_0"), wheel = mesh("crane_0_wheel"), press = mesh("press_1"), water = mesh("wheel"), still = mesh("mint_body");
    const hub = mesh("hub");
    wheel.add(hub);
    const nodes = new Map<string, THREE.Object3D>([
      ["crane_0", gantry], ["crane_0_wheel", wheel], ["press_1", press], ["wheel", water], ["mint_body", still],
    ]);
    clearMovingCivicShadows([{ nodes }]);
    expect(gantry.castShadow).toBe(true);
    for (const o of [wheel, hub, press, water]) expect(o.castShadow).toBe(false);
    expect(still.castShadow).toBe(true);
    for (const m of [gantry, wheel, press, water, still, hub]) m.geometry.dispose();
    mat.dispose();
  });
});

describe("registry and harbourmaster readings", () => {
  it("grade tally counts live core boats by letter, unrated apart, wrecks and reserve funds out", () => {
    const t = gradeTally([
      { grade: "A+", state: "moored" },
      { grade: "A-", state: "docked" },
      { grade: "F", state: "moored" },
      { grade: "NR", state: "moored" },
      { grade: null, state: "moored" },
      { grade: "B", state: "wrecked" },
      { grade: "NR", state: "reserve" },
      { grade: null, state: "reserve" },
      { grade: "A", state: "reserve" },
    ]);
    expect(Object.fromEntries(t)).toEqual({ A: 2, F: 1, "—": 2 });
  });

  it("movers: the largest gain and loss among crested harbours only, signs honoured", () => {
    const rows = [{ name: "Solana", change24hPct: 0.0097 }, { name: "Polygon", change24hPct: -0.0246 }, { name: "XRP Ledger", change24hPct: -0.07 },
      { name: "Hyperliquid L1", change24hPct: -0.01 }, { name: "Base", change24hPct: null }];
    const m = topMovers(rows, ["solana", "polygon", "hyperliquid-l1", "base"]);
    expect(m.up?.slug).toBe("solana");
    expect(m.down?.slug).toBe("polygon");
    expect(topMovers([{ name: "Solana", change24hPct: -0.01 }], ["solana"])).toEqual({ up: null, down: { slug: "solana", pct: -0.01 } });
  });
});

describe("civic SunRig caster hygiene (Decision #5)", () => {
  it("registers a figure caster only when it really reaches the shadow map in Pass A", () => {
    const mrt = new THREE.MeshStandardMaterial(), overlay = new THREE.MeshStandardMaterial();
    mrt.userData.wbMrt = true;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), mrt);
    mesh.castShadow = true;
    const press = { woodblockMrt: true }, legacy = { woodblockMrt: false };
    expect(castsInPassA(mesh, press)).toBe(true);
    expect(castsInPassA(mesh, legacy)).toBe(true);
    mesh.material = overlay;              // a hidden Pass-A overlay never casts on the press
    expect(castsInPassA(mesh, press)).toBe(false);
    expect(castsInPassA(mesh, legacy)).toBe(true);
    const multi = new THREE.Mesh(mesh.geometry, [mrt, overlay]);
    multi.castShadow = true;
    expect(castsInPassA(multi, press)).toBe(false);
    mesh.material = mrt; mesh.castShadow = false;
    expect(castsInPassA(mesh, press)).toBe(false);
    mesh.geometry.dispose();
  });
});

describe("Shipyard Pass-A woodblock skinning (P0-08)", () => {
  it("skins deferred shipyard hulls onto Pass A via wbMats while preserving castShadow and leaving sawdust Points untouched", async () => {
    vi.stubGlobal("location", { search: "" });
    const wbMats = new WoodblockMaterials(createWorldUniforms());
    const sys = new CivicSystem();
    const internal = sys as unknown as {
      wbMats: WoodblockMaterials | null;
      boards: { stage(): Promise<void> } | null;
      buildYard(...args: unknown[]): Promise<void>;
    };
    internal.wbMats = wbMats;
    internal.boards = { stage: async () => {} };

    const group = new THREE.Group();
    group.name = "shipyard";
    const geo = new THREE.BoxGeometry(2, 2, 2);
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 4).fill(1), 4));
    const kitMat = new THREE.MeshStandardMaterial();
    kitMat.name = "hb_kit";
    const hullsMesh = new THREE.Mesh(geo, kitMat);
    hullsMesh.name = "shipyard-hulls";
    hullsMesh.castShadow = true;
    const dustPts = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial());
    dustPts.name = "shipyard-sawdust";
    group.add(hullsMesh, dustPts);

    const fakeYard = { group, hulls: [], setLaunched: vi.fn(), dispose: vi.fn() };
    const spy = vi.spyOn(Shipyard, "build").mockResolvedValue(fakeYard as unknown as Shipyard);
    try {
      await internal.buildYard({}, {}, { zones: {} }, {}, {});
      expect((hullsMesh.material as THREE.Material).userData.wbMrt).toBe(true);
      expect(hullsMesh.castShadow).toBe(true);
      expect(dustPts.material).toBeInstanceOf(THREE.PointsMaterial);
    } finally {
      spy.mockRestore();
      wbMats.dispose();
      geo.dispose();
      kitMat.dispose();
      dustPts.geometry.dispose();
      (dustPts.material as THREE.Material).dispose();
      vi.unstubAllGlobals();
    }
  });
});

describe("Burn plume lee routing (P0-09)", () => {
  it("steers Burn smoke seaward into the Red Passage and off the Customs House stairs, Mint and Shipyard", () => {
    const burn: [number, number] = [84, -38];
    const pharos: [number, number] = [-108, -86];
    const lee = plumeLee(burn, pharos, 0);
    expect(Math.hypot(lee[0], lee[1])).toBeCloseTo(1, 5);
    // South-southwest seaward bias (not east [+1, 0])
    expect(lee[0]).toBeLessThan(0);
    expect(lee[1]).toBeGreaterThan(0.7);

    // Default ENE wind [0.84, -0.54] previously aimed straight at Customs [150, -78]; verify it now turns seaward
    const pw = plumeWind([0.84, -0.54], 0.35, lee);
    const unitTo = (p: [number, number]) => {
      const dx = p[0] - burn[0], dz = p[1] - burn[1], l = Math.hypot(dx, dz);
      return [dx / l, dz / l] as const;
    };
    const dot = (a: readonly [number, number], b: readonly [number, number]) => a[0] * b[0] + a[1] * b[1];
    expect(dot(pw.to, unitTo([150, -78]))).toBeLessThan(-0.5); // away from Customs House & stairs
    expect(dot(pw.to, unitTo([152, -14]))).toBeLessThan(0.1);  // off the Mint
    expect(dot(pw.to, unitTo([168, 52]))).toBeLessThan(0.5);   // off the Shipyard
  });
});

describe("Office works on the woodblock press", () => {
  it("skins the private scaffold clone, leaving cached pigments and moving shadows alone", async () => {
    vi.stubGlobal("location", { search: "" });
    const uniforms = createWorldUniforms(), materials = new WoodblockMaterials(uniforms), kit = new HarbourMaterials(uniforms);
    const root = new THREE.Group(), system = new OfficeWorksSystem();
    const source = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    source.name = "works_wheel";
    source.material.name = "hb_kit";
    const colors = new THREE.Float32BufferAttribute(new Float32Array(source.geometry.attributes.position.count * 4).fill(0.5), 4);
    source.geometry.setAttribute("color", colors);
    const spec = { file: "office-works.glb", nodes: [{ name: source.name, origin: [1, 2, 3] }],
      anchors: { flank: { base: { pos: [0, 0, 0], rotY: 0 } } } };
    const ctx = { services: new Map([["materials", kit]]), assets: {
      json: async () => ({ kinds: { "office-works": spec } }), gltf: async () => ({ scene: new THREE.Group().add(source) }),
    } } as unknown as EngineContext;
    const handoff = vi.spyOn(archipelago, "archipelagoHandoff").mockReturnValue({ root, materials });
    try {
      await system["load"](ctx, new Map([["base", { kind: "harbour-office:base", root }]]));
      const wheel = root.getObjectByName(source.name) as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
      expect(wheel.material.userData.wbMrt).toBe(true);
      expect(wheel.geometry.attributes.color.getW(0)).toBe(1);
      expect(colors.getW(0)).toBe(0.5);
      expect(wheel.position.toArray()).toEqual([1, 2, 3]);
      expect(wheel.castShadow).toBe(false);
    } finally {
      handoff.mockRestore();
      system.dispose(); kit.dispose(); materials.dispose();
      source.geometry.dispose(); source.material.dispose(); vi.unstubAllGlobals();
    }
  });
});

describe("P2-10 office works: the hanging block sways with the treadwheel", () => {
  it("rests plumb at the wheel's start, swings a few degrees, and loops seamlessly at the turn's wrap", () => {
    expect(blockSway(0).x).toBeCloseTo(0, 12);
    expect(blockSway(0).z).toBeCloseTo(0, 12);
    let peak = 0;
    for (let t = 0; t < 60; t += 0.05) { const s = blockSway(t); peak = Math.max(peak, Math.abs(s.x), Math.abs(s.z)); }
    expect(peak).toBeGreaterThan(0.01);
    expect(peak).toBeLessThanOrEqual(2 * Math.max(BLOCK_SWAY.amp, BLOCK_SWAY.ampCross) + 1e-12);   // under ~4°
    // the update wraps the turn at 200π: both pendulum rates land on whole cycles there
    const a = blockSway(3.21), b = blockSway(3.21 + Math.PI * 200);
    expect(b.x).toBeCloseTo(a.x, 9);
    expect(b.z).toBeCloseTo(a.z, 9);
    // slow: under ~0.15 Hz at the wheel's walking pace (0.3 rad/s)
    expect((0.3 * Math.max(BLOCK_SWAY.rate, BLOCK_SWAY.rateCross)) / (2 * Math.PI)).toBeLessThan(0.15);
  });
});

describe("P4-08 Mediterranean staffage (petasos, himation, lanterna)", () => {
  const layout = layoutJson as unknown as HarbourLayout;
  const kinds = (JSON.parse(readFileSync(resolve(process.cwd(), "public/harbour/civic/manifest.json"), "utf8")) as { kinds: Record<string, { anchors?: Record<string, unknown> }> }).kinds;
  const plots = (layout as unknown as { civic: Array<{ kind: string; position: number[]; rotationY: number; footprint: [number, number] }> }).civic;
  const island = (id: string) => layout.islands!.find((i) => i.id === id)!;
  const inside = (x: number, z: number, poly: ReadonlyArray<readonly number[]>) => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i], [xj, zj] = poly[j];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
    }
    return hit;
  };
  const slots = (n: number): WorkerSlot[] => Array.from({ length: n }, () => ({ x: 0, y: 0, z: 0, h: 0, gait: 0, hammer: 0, tempo: 1, visible: false }));

  it("dresses every figure in mineral woodblock pigments, never the One Scarlet nor a hot warm hue", () => {
    expect(COATS).toEqual(["#EFE5CF", "#274159", "#7E8F76", "#C9B79A", "#5F788C", "#8C5A3C"]);
    // every hex the figure is built from (its geometry, the himation pigments), read from the source itself
    const hexes = readFileSync(resolve(process.cwd(), "src/harbour/civic/workers.ts"), "utf8").match(/#[0-9a-f]{6}\b/gi)!;
    expect(hexes.length).toBeGreaterThanOrEqual(15);
    for (const hex of new Set([...COATS, ...hexes])) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
    }
  });

  it("holds the lanterna's finished glow on the housing rung (0.21 B), after the light, the pools and the haze", () => {
    expect(LANTERNA_HEX).toBe("#ffe7ab");
    expect(LANTERNA_RUNG).toBe(0.21);
    const c = new THREE.Color(LANTERNA_HEX), luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // the shader's literal is that colour, normalised by its own luminance onto the ceiling (rung × B less the washi)
    const [r, g, b, , , norm] = EMISSIVE.match(/\d+\.\d+/g)!.map(Number);
    for (const [v, w] of [[r, c.r], [g, c.g], [b, c.b]]) expect(v).toBeCloseTo(w, 3);
    expect(norm).toBeCloseTo(luma(c.r, c.g, c.b), 4);
    const ceil = `(0.21 * uWkLadder - ${WB_SNOW.washi.toFixed(3)})`;
    expect(EMISSIVE).toContain(`uWkLamp * vWkLamp * ${ceil} / (${norm.toFixed(4)} * max(uWkExposure, 1e-3))`);
    expect(LANTERNA_CAP).toContain(`min(1.0, ${ceil} / max(wkY, 1e-4)), uWkLamp * step(0.5, vWkLamp))`);
    // CPU twin of EMISSIVE + LANTERNA_CAP: the glass's exposed luminance plus whatever the ambient, direct light, the
    // lantern pools and the haze added (litY, display-linear), then the cap; the post-FXAA washi adds ≤ WB_SNOW.washi
    const finished = (litY: number, lamp: number, exposure: number, B: number) => {
      const cap = LANTERNA_RUNG * B - WB_SNOW.washi, exp = Math.max(exposure, 1e-3);
      const glass = luma(c.r, c.g, c.b) * lamp * cap / (norm * exp);   // scene-linear luminance of the emissive
      const scene = glass + litY / exp, y = scene * exp;                // the composite multiplies the exposure back
      return scene * (1 + (Math.min(1, cap / Math.max(y, 1e-4)) - 1) * lamp) * exp + WB_SNOW.washi;
    };
    for (const B of [0.85, 0.7, 1]) for (const exposure of [0.6, 1, 1.8]) for (const litY of [0, 0.02, 0.1, 0.4, 2]) {
      // full night: strictly on or under the rung, relative to B (0.21 × 0.85 = nightRungY("lanternHousing"))
      expect(finished(litY, 1, exposure, B)).toBeLessThanOrEqual(nightRungY("lanternHousing", B) + 1e-9);
    }
    expect(finished(0, 1, 1, 0.85)).toBeCloseTo(nightRungY("lanternHousing"), 9);
    // by day (no lamp) the brass is never dimmed nor clamped
    expect(finished(0.4, 0, 1, 0.85)).toBeCloseTo(0.4 + WB_SNOW.washi, 9);
    // the cap is the chained kit's last word: after the aerial haze and the storm grade, just before the opaque write,
    // in the one worker program (no new define, the same cache key)
    const mats = new HarbourMaterials(createWorldUniforms());
    const crew = new Workers(mats, 2, 17), mat = crew.mesh.material as THREE.Material;
    for (const mrt of [false, true]) {
      mats.setWoodblockMrt(mrt);
      const frag = assembleShader(mat).fragmentShader;
      const at = (t: string) => frag.indexOf(t);
      expect(frag.split("float wkY").length).toBe(2);
      expect(at("hbAerial(outgoingLight, vHbWorld, 0.0);")).toBeLessThan(at("float wkY"));
      if (mrt) {
        expect(at("wbBeroAi(")).toBeGreaterThan(-1);
        expect(at("wbBeroAi(")).toBeLessThan(at("float wkY"));
      }
      expect(at("float wkY")).toBeLessThan(at("#include <opaque_fragment>"));
      expect(frag).toContain("uniform float uWkLamp, uWkExposure, uWkLadder;");
    }
    expect(mat.customProgramCacheKey()).toMatch(/^hb_life_civic_worker_/);
    const disposed = vi.fn();
    crew.mesh.addEventListener("dispose", disposed);
    crew.dispose(); mats.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("caps the visible staffage at 8 / 5 / 2 (High / Medium / Low), a still tableau with no gait or hammer", () => {
    expect(STAFFAGE_CAP).toEqual({ high: 8, medium: 5, low: 2 });
    const stations = staffageStations(plots, kinds);
    expect(stations).toHaveLength(STAFFAGE);
    for (const [tier, cap] of Object.entries(STAFFAGE_CAP)) {
      const out = slots(STAFFAGE);
      fillStaffage(out, stations, cap);
      expect(out.filter((s) => s.visible).length, tier).toBe(cap);
      expect(out.every((s) => s.gait === 0 && s.hammer === 0)).toBe(true);
    }
    // fewer stations than slots (one dropped off a terrace edge): the spare slots hide
    const out = slots(STAFFAGE);
    fillStaffage(out, stations.slice(0, 3), STAFFAGE_CAP.high);
    expect(out.filter((s) => s.visible).length).toBe(3);
  });

  it("stands every staffage figure on real tread: both soles of all 8 stations within 0.02 m of the shipped geometry", async () => {
    // the decoded east cell and the shipped civic meshes, in world space (the plots' position and rotationY)
    await MeshoptDecoder.ready;
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
    const tris: number[] = [], v = new THREE.Vector3(), m = new THREE.Matrix4(), el: number[] = [];
    const add = async (file: string, frame: THREE.Matrix4) => {
      for (const node of (await io.readBinary(readFileSync(resolve(process.cwd(), file)))).getRoot().listNodes()) {
        const mesh = node.getMesh();
        if (!mesh) continue;
        m.fromArray(node.getWorldMatrix()).premultiply(frame);
        for (const prim of mesh.listPrimitives()) {
          const pos = prim.getAttribute("POSITION")!, idx = prim.getIndices(), n = idx ? idx.getCount() : pos.getCount();
          for (let i = 0; i < n; i++) { pos.getElement(idx ? idx.getScalar(i) : i, el); v.set(el[0], el[1], el[2]).applyMatrix4(m); tris.push(v.x, v.y, v.z); }
        }
      }
    };
    await add("public/harbour/archipelago-east.glb", new THREE.Matrix4());
    for (const kind of ["customs", "registry", "harbourmaster", "chartroom"]) {
      const p = plots.find((q) => q.kind === kind)!;
      const frame = new THREE.Matrix4().makeRotationY(p.rotationY).setPosition(p.position[0], p.position[1], p.position[2]);
      await add(`public/harbour/civic/${(kinds[kind] as { file: string }).file}`, frame);
    }
    const geo = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
    const ground = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0);
    const stations = staffageStations(plots, kinds);
    expect(stations).toHaveLength(STAFFAGE);
    // the Harbourmaster's raised stoop holds its sill; the Customs and Registry forecourts lie a step below theirs
    expect(stations.map((s) => s[1])).toEqual([33.5825, 20.578, 21.5, 33.5825, 10.988, 20.578, 33.5825, 21.5].map((y) => expect.closeTo(y, 6)));
    for (const [i, [x, y, z, h]] of stations.entries()) {
      // each sole (workerGeometry: x ±0.095, heel z −0.085 … toe z 0.13), cast from knee height, under any eave
      for (const sx of [-0.095, 0.095]) for (const sz of [-0.085, 0.0225, 0.13]) {
        const wx = x + sx * Math.cos(h) + sz * Math.sin(h), wz = z - sx * Math.sin(h) + sz * Math.cos(h);
        ray.set(v.set(wx, y + 1, wz), down);
        const hit = ray.intersectObject(ground)[0];
        expect(hit, `station ${i} sole (${sx}, ${sz})`).toBeDefined();
        expect(Math.abs(hit.point.y - y), `station ${i} sole (${sx}, ${sz}) at ${wx.toFixed(1)}, ${wz.toFixed(1)}`).toBeLessThanOrEqual(0.02);
      }
    }
    geo.dispose();
  });

  it("keeps the Stroll Garden strictly solitary: every figure stands on the Civic Acropolis, every crew far off the garden", () => {
    const garden = island("stroll-garden"), acropolis = island("civic-acropolis");
    const outsideGarden = (x: number, z: number) => !inside(x, z, garden.land[0].outer)
      && (x < garden.bounds.min[0] || x > garden.bounds.max[0] || z < garden.bounds.min[2] || z > garden.bounds.max[2]);
    for (const [x, , z] of staffageStations(plots, kinds)) {
      expect(outsideGarden(x, z), `staffage at ${x.toFixed(1)}, ${z.toFixed(1)}`).toBe(true);
      expect(inside(x, z, acropolis.land[0].outer), `staffage at ${x.toFixed(1)}, ${z.toFixed(1)} on the Acropolis`).toBe(true);
    }
    // the working crews: the Mint's loop and the whole Shipyard footprint lie wholly off the garden
    const mint = plots.find((p) => p.kind === "mint")!, path = kinds.mint.anchors!.worker_path as number[][];
    const c = Math.cos(mint.rotationY), s = Math.sin(mint.rotationY);
    for (const [x, , z] of path) expect(outsideGarden(mint.position[0] + x * c + z * s, mint.position[2] - x * s + z * c)).toBe(true);
    const yard = plots.find((p) => p.kind === "shipyard")!;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      expect(outsideGarden(yard.position[0] + (sx * yard.footprint[0]) / 2, yard.position[2] + (sz * yard.footprint[1]) / 2)).toBe(true);
    }
  });
});
