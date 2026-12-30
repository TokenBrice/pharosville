import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  AcropolisInstruments, anchorWorld, BELL_MAX_TOLLS, BELL_TOLL_S, bellSwing, easeAngle, INSTRUMENT_COUNT, instrumentSites,
  registryTolls, scopeSubject, scopeTargets, vaneYaw, VANE_CALM, type InstrumentInputs, type InstrumentSites,
} from "./instruments";
import { berthedByChain, fillQuays, outerQuayStations, QUAY_CAP, QUAY_PER_PORT, type WorkerSlot } from "./workers";
import { officeGrades, sealGrade, supplyWeightedGrade } from "./yard";
import { civicFlows, flowLedger } from "./flows";
import { BURN_INDIGO, GRADE_COL, MINT_GOLD, paintFlowDial, paintGradeBoard, paintLedgerPage, STONE, usdShort } from "./paint";
import { inWarmHueGuard, isAlarmScarlet } from "../world/woodblock-palette";
import type { LoadedPlot } from "./assemble";
import { steleLabel } from "./civic-system";

const TAU = Math.PI * 2;

describe("the Registry's bell", () => {
  it("swings softly from rest and comes to rest exactly at the toll's end", () => {
    expect(bellSwing(0)).toBe(0);
    expect(bellSwing(-1)).toBe(0);
    expect(bellSwing(BELL_TOLL_S)).toBe(0);
    let peak = 0;
    for (let t = 0; t < BELL_TOLL_S; t += 0.01) peak = Math.max(peak, Math.abs(bellSwing(t)));
    expect(peak).toBeGreaterThan(0.1);
    expect(peak).toBeLessThan(0.35);
    expect(Math.abs(bellSwing(BELL_TOLL_S - 0.01))).toBeLessThan(0.002);
  });

  it("tolls once a confirmed registry entry (twice for a death), never for the market's other entries, capped", () => {
    const book = [
      { id: "e4", kind: "death" as const }, { id: "e3", kind: "flow-hour" as const }, { id: "e2", kind: "grade" as const }, { id: "e1", kind: "launch" as const },
    ];
    expect(registryTolls(book, "e2")).toEqual({ tolls: 2, newest: "e4" });
    expect(registryTolls(book, "e3")).toEqual({ tolls: 2, newest: "e4" });
    expect(registryTolls(book, "e4")).toEqual({ tolls: 0, newest: "e4" });
    expect(registryTolls(book, null).tolls).toBe(BELL_MAX_TOLLS);
    expect(registryTolls([], null)).toEqual({ tolls: 0, newest: null });
    expect(registryTolls([{ id: "p", kind: "psi-band" }, { id: "d", kind: "depeg" }], null).tolls).toBe(0);
  });
});

describe("the Keeper's Log vane and the chart room's glass", () => {
  it("points the arrow INTO the wind, holds in a calm", () => {
    // wind blowing toward +z (from the south): the arrow points to -z
    const y = vaneYaw(0, 1, 0.5)!;
    expect(Math.sin(y)).toBeCloseTo(0, 9);
    expect(Math.cos(y)).toBeCloseTo(-1, 9);
    expect(vaneYaw(1, 0, VANE_CALM / 2)).toBeNull();
    expect(vaneYaw(0, 0, 0.5)).toBeNull();
    expect(vaneYaw(1, 0, Number.NaN)).toBeNull();
  });

  it("eases the short way round", () => {
    const a = easeAngle(3.0, -3.0, 0.5, 2);
    expect(a).toBeGreaterThan(3.0);   // across π, not back through 0
    expect(easeAngle(0, 1, 100, 1)).toBeCloseTo(1, 6);
    expect(easeAngle(0.4, 0.4, 0.1, 1)).toBe(0.4);
  });

  it("watches the staged moment's place, else an observed depeg, else a lit PSI, else rests", () => {
    expect(scopeSubject({ current: "depeg", depeg: false, psiLit: true })).toBe("shoals");
    expect(scopeSubject({ current: "recovery", depeg: false, psiLit: false })).toBe("shoals");
    expect(scopeSubject({ current: "launch", depeg: true, psiLit: true })).toBe("slipway");
    expect(scopeSubject({ current: "death", depeg: false, psiLit: false })).toBe("cove");
    expect(scopeSubject({ current: "flow-hour", depeg: false, psiLit: false })).toBe("customs");
    expect(scopeSubject({ current: "psi-band", depeg: false, psiLit: false })).toBe("pharos");
    expect(scopeSubject({ current: null, depeg: true, psiLit: true })).toBe("shoals");
    expect(scopeSubject({ current: null, depeg: false, psiLit: true })).toBe("pharos");
    expect(scopeSubject({ current: null, depeg: false, psiLit: false })).toBeNull();
    expect(scopeSubject({ current: "grade", depeg: false, psiLit: false })).toBeNull();
  });

  it("reads its subjects from the layout, null for any the layout lacks", () => {
    const t = scopeTargets({ pharos: { position: [-108, 26, -86] }, zones: { slipway: { launchPath: [[10, 20]] }, wreckCove: { polygon: [[0, 0], [4, 0], [4, 4], [0, 4]] } } }, [80, -40, 30], [150, 34, -78]);
    expect(t).toEqual({ shoals: { x: 80, z: -40 }, pharos: { x: -108, z: -86 }, slipway: { x: 10, z: 20 }, cove: { x: 2, z: 2 }, customs: { x: 150, z: -78 } });
    expect(scopeTargets({}, null, null)).toEqual({ shoals: null, pharos: null, slipway: null, cove: null, customs: null });
  });
});

const plot = (kind: string, anchors: Record<string, unknown>, nodes: Array<[string, THREE.Vector3]> = [], pos = new THREE.Vector3(), rotY = 0): LoadedPlot => {
  const root = new THREE.Group();
  root.position.copy(pos); root.rotation.y = rotY;
  const map = new Map<string, THREE.Object3D>();
  for (const [n, p] of nodes) { const o = new THREE.Object3D(); o.name = n; o.position.copy(p); root.add(o); map.set(n, o); }
  root.updateMatrixWorld(true);
  return { plot: { id: kind, kind, position: [pos.x, pos.y, pos.z], rotationY: rotY, footprint: [10, 10] }, spec: { anchors }, root, nodes: map } as unknown as LoadedPlot;
};

describe("the instruments' anchors", () => {
  it("takes a manifest anchor point, else a GLB empty of that name, else nothing", () => {
    const reg = plot("registry", { bell: [10.6, 5.25, 6.6] }, [], new THREE.Vector3(150, 21, -128), Math.PI);
    const b = anchorWorld(reg, "bell")!;
    expect(b.x).toBeCloseTo(150 - 10.6, 5); expect(b.y).toBeCloseTo(26.25, 5); expect(b.z).toBeCloseTo(-128 - 6.6, 5);
    const log = plot("keeperslog", { lantern: [0, 7.76, -0.3] }, [["vane", new THREE.Vector3(0, 10.0583, -0.3)]], new THREE.Vector3(-104, 14, -36));
    expect(anchorWorld(log, "vane")!.y).toBeCloseTo(24.0583, 4);
    expect(anchorWorld(log, "telescope_tip")).toBeNull();
    expect(anchorWorld(null, "bell")).toBeNull();
    const sites = instrumentSites((k) => (k === "registry" ? reg : k === "keeperslog" ? log : null));
    expect(sites.bell).not.toBeNull();
    expect(sites.vane!.y).toBeCloseTo(24.0583 + 0.35, 4);
    expect(sites.scope).toBeNull();
  });
});

describe("AcropolisInstruments (one instanced draw)", () => {
  const sites = (): InstrumentSites => ({
    bell: { at: new THREE.Vector3(0, 10, 0), axis: new THREE.Vector3(1, 0, 0) },
    vane: new THREE.Vector3(20, 15, 0),
    scope: { at: new THREE.Vector3(-20, 8, 0), rest: 0 },
  });
  const input = (o: Partial<InstrumentInputs> = {}): InstrumentInputs => ({ book: [], bookVersion: 0, wind: { dx: 1, dz: 0, amp: 0.4 }, target: null, ...o });
  const scaleOf = (m: THREE.InstancedMesh, i: number) => { const e = new THREE.Matrix4(); m.getMatrixAt(i, e); return e.determinant(); };

  it("collapses each instrument whose anchor is absent and hides the draw when none is present", () => {
    const none = new AcropolisInstruments({ bell: null, vane: null, scope: null });
    expect(none.mesh.visible).toBe(false);
    for (let i = 0; i < INSTRUMENT_COUNT; i++) expect(scaleOf(none.mesh, i)).toBe(0);
    none.update(0.1, true, input());
    none.dispose();
    const some = new AcropolisInstruments({ ...sites(), bell: null });
    expect(some.mesh.visible).toBe(true);
    expect(scaleOf(some.mesh, 0)).toBe(0);
    expect(Math.abs(scaleOf(some.mesh, 2))).toBeGreaterThan(0);
    const disposed = vi.fn();
    some.mesh.addEventListener("dispose", disposed);
    some.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("rings on a NEW confirmed registry entry only (the first look takes its bearings), then rests", () => {
    const inst = new AcropolisInstruments(sites());
    inst.update(1 / 30, true, input({ book: [{ id: "old", kind: "grade" }], bookVersion: 1 }));
    for (let k = 0; k < 30; k++) inst.update(1 / 30, true, input({ book: [{ id: "old", kind: "grade" }], bookVersion: 1 }));
    expect(inst.swing).toBe(0);
    const book = [{ id: "new", kind: "grade" as const }, { id: "old", kind: "grade" as const }];
    let peak = 0;
    for (let k = 0; k < 30 * (BELL_TOLL_S + 1); k++) { inst.update(1 / 30, true, input({ book, bookVersion: 2 })); peak = Math.max(peak, Math.abs(inst.swing)); }
    expect(peak).toBeGreaterThan(0.1);
    expect(inst.swing).toBe(0);
    inst.dispose();
  });

  it("is still under reduced motion: no swing, the vane and the glass re-posed at once", () => {
    const inst = new AcropolisInstruments(sites());
    inst.update(1 / 30, false, input({ book: [{ id: "a", kind: "grade" }], bookVersion: 1 }));
    inst.update(1 / 30, false, input({ book: [{ id: "b", kind: "death" }, { id: "a", kind: "grade" }], bookVersion: 2, target: { x: -20, z: 50 } }));
    expect(inst.swing).toBe(0);
    expect(inst.vane).toBeCloseTo(Math.atan2(-1, -0), 9);
    expect(inst.scope).toBeCloseTo(0, 9);   // the subject due +z of the glass
    inst.update(1 / 30, false, input({ target: { x: 30, z: 0 } }));
    expect(inst.scope).toBeCloseTo(Math.PI / 2, 9);
    inst.dispose();
  });

  it("turns the vane smoothly into the wind and holds it in a calm; slews the glass and rests it seaward", () => {
    const inst = new AcropolisInstruments(sites());
    inst.update(1 / 30, true, input({ wind: { dx: 0, dz: -1, amp: 0.4 } }));
    const a = inst.vane;
    expect(Math.abs(a)).toBeLessThan(0.2);   // one frame's ease, not a jump
    for (let k = 0; k < 600; k++) inst.update(1 / 30, true, input({ wind: { dx: 0, dz: -1, amp: 0.4 }, target: { x: 30, z: 0 } }));
    expect(Math.cos(inst.vane)).toBeCloseTo(1, 3);   // into a wind from +z
    expect(inst.scope).toBeCloseTo(Math.PI / 2, 2);
    const held = inst.vane;
    for (let k = 0; k < 60; k++) inst.update(1 / 30, true, input({ wind: { dx: 1, dz: 0, amp: 0 } }));
    expect(inst.vane).toBe(held);
    for (let k = 0; k < 900; k++) inst.update(1 / 30, true, input({ target: null }));
    expect(((inst.scope % TAU) + TAU) % TAU).toBeCloseTo(0, 2);
    inst.dispose();
  });
});

describe("the inhabited outer quays", () => {
  const anchors = [
    { chain: "Tron", position: [100, 11, 50], yawRad: 0, footprint: [22, 16] },
    { chain: "Solana", position: [-200, 9, 300], yawRad: 1.2, footprint: [26, 12] },
  ];
  const slots = (n: number): WorkerSlot[] => Array.from({ length: n }, () => ({ visible: true, x: 0, y: 0, z: 0, h: 0, gait: 1, hammer: 1, tempo: 2 }) as unknown as WorkerSlot);

  it("stands figures on each plaza's rim beside its corner lanterns, front corners first", () => {
    const ports = outerQuayStations(anchors);
    expect(ports).toHaveLength(2);
    expect(ports[0].stations).toHaveLength(QUAY_PER_PORT);
    const [x, y, z] = ports[0].stations[0];
    expect(y).toBe(11);
    expect(x).toBeCloseTo(100 + 11 + 0.45, 6);
    expect(z).toBeCloseTo(50 + 8 - 1.2, 6);
    expect(ports[0].stations[2][2]).toBeLessThan(50);
    for (const p of ports) for (const s of p.stations) expect(s.every(Number.isFinite)).toBe(true);
  });

  it("counts the boats docked or moored at each chain's pier (never one under way)", () => {
    const pose = { count: 5, phase: Uint8Array.from([0, 4, 2, 0, 5]) };
    const where = ["pier-tron", "pier-tron", "pier-tron", "pier-solana", "pier-solana"];
    const m = berthedByChain(pose, (i) => ({ where: where[i] }), new Map([["pier-tron", "Tron"], ["pier-solana", "Solana"]]));
    expect([...m]).toEqual([["Tron", 2], ["Solana", 1]]);
    expect(berthedByChain(null, () => null, new Map()).size).toBe(0);
  });

  it("shows min(berthed, cap) per port and none at all without a current fleet", () => {
    const ports = outerQuayStations(anchors), out = slots(QUAY_PER_PORT * 7);
    fillQuays(out, ports, new Map([["Tron", 9], ["Solana", 1]]), QUAY_CAP.high);
    expect(out.slice(0, 4).filter((w) => w.visible)).toHaveLength(4);
    expect(out.slice(4, 8).filter((w) => w.visible)).toHaveLength(1);
    expect(out.slice(8).some((w) => w.visible)).toBe(false);
    expect(out[0].gait + out[0].hammer).toBe(0);
    fillQuays(out, ports, new Map([["Tron", 9]]), QUAY_CAP.low);
    expect(out.filter((w) => w.visible)).toHaveLength(2);
    fillQuays(out, ports, null, QUAY_CAP.high);
    expect(out.some((w) => w.visible)).toBe(false);
  });
});

describe("the Supply-Weighted Grade Seal and the office steles", () => {
  const boat = (grade: string | null, supply: number | null, chains: Array<[string, number]> = [], state = "sailing") =>
    ({ grade, supply, state, chainShares: chains.map(([chain, usd]) => ({ chain, share: 0, usd })) });

  it("weights the live fleet's grades by complete supply; unrated, unsized, wrecked and reserve carry no weight", () => {
    const seal = supplyWeightedGrade([boat("A", 900), boat("C+", 100), boat(null, 5000), boat("F", null), boat("F", 1e9, [], "wrecked"), boat("F", 1e9, [], "reserve")])!;
    expect(seal.score).toBeCloseTo(3.8, 9);
    expect(seal.grade).toBe("A");
    expect(seal.supplyUsd).toBe(1000);
    expect(supplyWeightedGrade([boat(null, 10), boat("A", 0)])).toBeNull();
    expect([4, 3, 2, 1, 0, 3.49, 0.49].map(sealGrade)).toEqual(["A", "B", "C", "D", "F", "B", "F"]);
  });

  it("strikes each office's stele from the supply on its own chain", () => {
    const g = officeGrades([boat("A", 1, [["Ethereum", 100], ["Tron", 10]]), boat("D", 1, [["Tron", 90], ["Hyperliquid L1", 5]])], ["ethereum", "tron", "hyperliquid-l1", "solana"]);
    expect(g.get("ethereum")!.grade).toBe("A");
    expect(g.get("tron")!.score).toBeCloseTo((4 * 10 + 1 * 90) / 100, 9);
    expect(g.get("hyperliquid-l1")!.grade).toBe("D");
    expect(g.get("solana")).toBeNull();
    expect(steleLabel("hyperliquid-l1")).toBe("HYPE");
    expect(steleLabel("bsc")).toBe("BSC");
  });

  it("never paints a grade, the seal, the dial or the frieze in the One Scarlet or the warm-hue guard", () => {
    for (const hex of [...Object.values(GRADE_COL), MINT_GOLD, BURN_INDIGO, STONE]) {
      expect(isAlarmScarlet(hex), hex).toBe(false);
      expect(inWarmHueGuard(hex), hex).toBe(false);
    }
  });
});

describe("the Customs House in double entry", () => {
  const hourly = (mint: number, burn: number) => Array.from({ length: 24 }, (_, i) => ({ hourTs: 3600 * (1000 + i), netUsd: mint - burn, mintUsd: mint, burnUsd: burn, valuation: "complete" as const }));
  const reading = (mint: number, burn: number, stale = false) => ({ hourly: hourly(mint, burn), net24hUsd: 24 * (mint - burn), scope: ["Ethereum"], stale, available: true });

  it("splits the day at its proportion and carries the net; banked or partly valued: nothing entered", () => {
    const led = flowLedger(civicFlows(reading(3e6, 1e6)), true)!;
    expect(led.mintShare).toBeCloseTo(0.75, 9);
    expect(led.mint.gross).toBe(72e6);
    expect(led.burn.share).toBeCloseTo(0.25, 9);
    expect(led.mint.net).toBe(48e6);
    expect(flowLedger(civicFlows(reading(3e6, 1e6, true)), true)).toBeNull();
    expect(flowLedger(civicFlows(reading(3e6, 1e6)), false)).toBeNull();
    expect(flowLedger(civicFlows(null), true)).toBeNull();
    expect(flowLedger(civicFlows(reading(0, 0)), true)).toBeNull();
    expect(usdShort(1.234e9)).toBe("$1.23B");
    expect(usdShort(-412e6)).toBe("−$412M");
  });

  it("parks the dial at neutral (no pigment, the hand at XII) and leaves the ledger unentered when banked", () => {
    const fills: string[] = [], texts: string[] = [];
    let handTo: [number, number] | null = null;
    const ctx = new Proxy({} as Record<string, unknown>, {
      get(t, k: string) {
        if (k in t) return t[k];
        if (k === "fill") return () => fills.push(String(t.fillStyle));
        if (k === "fillText") return (s: string) => texts.push(s);
        if (k === "lineTo") return (x: number, y: number) => { handTo = [x, y]; };
        if (k === "measureText") return (s: string) => ({ width: s.length * 8 });
        return () => undefined;
      },
      set(t, k: string, v) { t[k] = v; return true; },
    }) as unknown as CanvasRenderingContext2D;
    const slot = { x: 0, y: 0, w: 256, h: 256 };
    paintFlowDial(ctx, slot, null);
    expect(fills).not.toContain(MINT_GOLD);
    expect(fills).not.toContain(BURN_INDIGO);
    expect(handTo![0]).toBeCloseTo(128, 6);
    expect(handTo![1]).toBeLessThan(128);
    fills.length = 0;
    paintFlowDial(ctx, slot, 0.75);
    expect(fills).toContain(MINT_GOLD);
    expect(fills).toContain(BURN_INDIGO);
    expect(handTo![0]).toBeLessThan(128);   // three quarters round: the hand at IX
    texts.length = 0;
    paintLedgerPage(ctx, { x: 0, y: 0, w: 1024, h: 122 }, "mint", null);
    expect(texts).toEqual([]);
    paintLedgerPage(ctx, { x: 0, y: 0, w: 1024, h: 122 }, "mint", { gross: 72e6, share: 0.75, net: 48e6 });
    expect(texts).toContain("$72.0M");
    expect(texts).toContain("net $48.0M");
    texts.length = 0;
    paintLedgerPage(ctx, { x: 0, y: 0, w: 1024, h: 122 }, "burn", { gross: 24e6, share: 0.25, net: 48e6 });
    expect(texts.some((s) => s.startsWith("net"))).toBe(false);
    // the grade board with no reading: no seal letter, unprinted steles
    texts.length = 0; fills.length = 0;
    paintGradeBoard(ctx, { x: 0, y: 0, w: 1024, h: 392 }, null, null, [{ slug: "tron", label: "TRON", grade: null }]);
    expect(texts).not.toContain("BY SUPPLY");
    expect(texts).toContain("TRON");
    expect(fills).toContain(STONE);
  });
});
