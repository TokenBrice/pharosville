// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cornerBoxes } from "../engine/proscenium";
import layout from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { highestOnScreen, ISLAND_LIFT, islandRim, marinaShore } from "./ChartLabels";
import { chainIslands } from "./places";
import { toArchipelago } from "./PortolanStrip";
import { PROSCENIUM_CHROME, ProsceniumReader } from "./ProsceniumLayer";
import type { HarbourUIStore } from "./store";

/** Wave 1 gate: the Atlas cartouches' anchors, the Portolan Strip's crumb and tick, the proscenium's chrome. */
const L = layout as unknown as HarbourLayout;
const css = readFileSync(resolve(process.cwd(), "src/harbour/ui/harbour-ui.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("the Atlas cartouches", () => {
  it("pins Ethereum to its marina's quay, landward of every pierhead, never the open water south of them", () => {
    const pier = L.piers.find((p) => p.chain === "Ethereum")!;
    const at = marinaShore(L, "Ethereum")!;
    const quays = pier.segments.filter((g) => g.kind === "quay");
    expect(quays.length).toBeGreaterThan(0);
    expect(at[2]).toBeCloseTo(quays[0].a[1], 6); // on the quay line (+Z is south)
    for (const g of pier.segments.filter((s) => s.kind === "finger")) expect(at[2]).toBeLessThan(Math.max(g.a[1], g.b[1]));
    const water = L.labels!.find((l) => l.id === "harbour-ethereum")!.anchor;
    expect(at[2]).toBeLessThan(water[2] - 200);
    const xs = pier.segments.flatMap((g) => [g.a[0], g.b[0]]);
    expect(at[0]).toBeGreaterThanOrEqual(Math.min(...xs));
    expect(at[0]).toBeLessThanOrEqual(Math.max(...xs));
    expect(marinaShore(L, "Nowhere")).toBeNull();
  });

  it("gives every outer island its main coast as waterline pin candidates", () => {
    const outer = chainIslands(L).filter((i) => i.id !== "civic-acropolis");
    expect(outer.map((i) => i.chain).sort()).toEqual(["Arbitrum", "BSC", "Base", "Hyperliquid L1", "Polygon", "Solana", "Tron"]);
    for (const isl of outer) {
      const rim = islandRim(isl), main = isl.land.reduce((a, b) => (b.outer.length > a.outer.length ? b : a));
      expect(rim).toHaveLength(main.outer.length);
      for (const [x, y, z] of rim) {
        expect(y).toBeLessThan(2);
        expect(x).toBeGreaterThanOrEqual(isl.bounds.min[0] - 1e-6); expect(x).toBeLessThanOrEqual(isl.bounds.max[0] + 1e-6);
        expect(z).toBeGreaterThanOrEqual(isl.bounds.min[2] - 1e-6); expect(z).toBeLessThanOrEqual(isl.bounds.max[2] + 1e-6);
      }
    }
  });

  it("pins to the coast point standing highest on screen, wherever the rose points, on a 22–34 px leader", () => {
    const out = { x: 0, y: 0, visible: false };
    expect(highestOnScreen([{ x: 5, y: 80, visible: true }, { x: 9, y: 20, visible: false }, null, { x: 7, y: 40, visible: true }], out)).toEqual({ x: 7, y: 40, visible: true });
    expect(highestOnScreen([{ x: 1, y: 1, visible: false }, null], { x: 0, y: 0, visible: false })).toBeNull();
    // the highest rim point moves with the orbit: turned 180°, the southern coast stands on top
    const isl = chainIslands(L).find((i) => i.chain === "Tron")!, rim = islandRim(isl);
    const north = rim.reduce((a, b) => (b[2] < a[2] ? b : a)), south = rim.reduce((a, b) => (b[2] > a[2] ? b : a));
    const shot = (yaw: number) => {
      const cam = new THREE.PerspectiveCamera(44, 1.6, 1, 5000), [cx, , cz] = [isl.center[0], 0, isl.center[1]];
      cam.position.set(cx + Math.sin(yaw) * 600, 900, cz + Math.cos(yaw) * 600); cam.lookAt(cx, 0, cz); cam.updateMatrixWorld();
      const pts = rim.map(([x, y, z]) => { const v = new THREE.Vector3(x, y, z).project(cam); return { x: v.x, y: -v.y, visible: v.z < 1 }; });
      const top = highestOnScreen(pts, { x: 0, y: 0, visible: false })!;
      return rim[pts.findIndex((p) => p.x === top.x && p.y === top.y)];
    };
    expect(shot(0)).toEqual(north);
    expect(shot(Math.PI)).toEqual(south);
    expect(ISLAND_LIFT).toBeGreaterThanOrEqual(22);
    expect(ISLAND_LIFT).toBeLessThanOrEqual(34);
    expect(css).toContain(`.hb-label[data-kind="island"] .hb-label-leader { height: ${ISLAND_LIFT - 1}px; }`);
  });
});

describe("the Portolan Strip", () => {
  it("climbs to the archipelago once: the store's own step, else the Atlas view", () => {
    const goToView = vi.fn(), goToArchipelago = vi.fn(() => undefined);
    toArchipelago({ goToArchipelago, goToView } as unknown as HarbourUIStore);
    expect(goToArchipelago).toHaveBeenCalledOnce();
    expect(goToView).not.toHaveBeenCalled();
    toArchipelago({ goToView } as unknown as HarbourUIStore);
    expect(goToView).toHaveBeenCalledWith("atlas");
  });

  it("keeps the largest collapsed supply tick 2 px clear of the 24 px rail's inner edge", () => {
    const m = /\.hb-portolan:not\(:hover, :focus-within, \[data-open="true"\]\) \.hb-port-tick \{ position: absolute; left: (\d+)px; width: calc\((\d+)px \+ var\(--k, 0\) \* (\d+)px\);/.exec(css);
    expect(m).toBeTruthy();
    const [left, base, span] = m!.slice(1).map(Number);
    expect(css).toContain('.hb-portolan:not(:hover, :focus-within, [data-open="true"]) .hb-port { width: 24px; }');
    expect(left + base + span).toBeLessThanOrEqual(22); // --k = 1, the largest harbour
  });
});

describe("the proscenium's chrome", () => {
  afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); });
  const at = (el: Element, r: { left: number; top: number; right: number; bottom: number }) => {
    el.getBoundingClientRect = () => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => r }) as DOMRect;
  };
  const reader = () => new ProsceniumReader({
    ctx: { rig: { yawOffset: 0, homeYawMix: 1, distance: 1280, pitch: 1, hasAltitudeCurve: true, atlasMix: 1 }, uniforms: { uNight: { value: 0 } }, services: new Map(), camera: new THREE.PerspectiveCamera() },
    getSnapshot: () => ({ hover: null, selected: null }),
  } as unknown as HarbourUIStore);

  it("measures the mark, the Portolan Strip and the instruments, at every altitude, keeping an opened one's resting box", () => {
    vi.stubGlobal("innerWidth", 1600); vi.stubGlobal("innerHeight", 1000);
    expect(PROSCENIUM_CHROME).toEqual([".hb-mark", ".hb-portolan", ".hb-instruments"]);
    const mark = document.createElement("div"), ports = document.createElement("nav"), instruments = document.createElement("div");
    mark.className = "hb-mark"; ports.className = "hb-portolan"; instruments.className = "hb-instruments";
    document.body.append(mark, ports, instruments);
    at(mark, { left: 14, top: 14, right: 320, bottom: 52 });
    at(ports, { left: 14, top: 600, right: 46, bottom: 986 });
    at(instruments, { left: 1400, top: 760, right: 1586, bottom: 986 });
    const r = reader();
    r.read(1000);
    expect(r.frame.chrome.map((c) => [c.left, c.bottom])).toEqual([[14, 52], [14, 986], [1400, 986]]);
    // the crag would run under the Portolan Strip: it is left bare
    expect(cornerBoxes(r.frame).map((b) => b.corner)).not.toContain("bl");
    expect(cornerBoxes({ ...r.frame, chrome: [r.frame.chrome[0]] }).map((b) => b.corner)).toContain("bl");
    // the strip unrolls its names on a press: it keeps its resting box, so the corner does not pop in and out
    ports.dataset.open = "true"; at(ports, { left: 14, top: 300, right: 260, bottom: 986 });
    r.read(1600);
    expect(r.frame.chrome[1].right).toBe(46);
    // gone (a sheet took the corner): no longer measured
    instruments.remove();
    r.read(2200);
    expect(r.frame.chrome).toHaveLength(2);
  });
});
