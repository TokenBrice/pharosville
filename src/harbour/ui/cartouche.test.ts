import * as THREE from "three";
import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import type { HarbourLayout } from "../layout/types";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildLabels, CrestLozenge, ISLAND_LIFT, islandRim, leaderGeometry, marinaShore, PinDiamond, placeCartouche, type CartoucheSpot } from "./ChartLabels";
import { isAlarmScarlet } from "../world/woodblock-palette";
import type { HarbourUIStore } from "./store";
import { cullLabels, type LabelBox } from "./cull";
import { money } from "./format";
import { overlaps } from "./measurements";
import { chainIslands } from "./places";
import { crestInk, shortPort } from "./PortolanStrip";
import type { ScreenPoint } from "./services";

const L = layout as unknown as HarbourLayout;
const VP = { w: 1600, h: 1000 };
/** The default HUD at 1600×1000 with no sheet open: the corner mark (~340×88 at 14, 14), the one occupied surface. */
const MARK: LabelBox = { x: 14, y: 14, w: 340, h: 88, visible: true };
const spot = (): CartoucheSpot => ({ x: 0, y: 0, pinX: 0, pinY: 0, below: false });
const pt = (x: number, y: number, visible = true): ScreenPoint => ({ x, y, visible });
const clear = (b: { x: number; y: number; w: number; h: number }) => b.x >= 4 && b.y >= 4 && b.x + b.w <= VP.w - 4 && b.y + b.h <= VP.h - 4 && !overlaps(b, MARK, 6);

describe("outer island cartouches: fall back before ever culling", () => {
  it("keeps the default spot over the highest rim pin when it is clear", () => {
    const s = placeCartouche([pt(800, 400), pt(760, 430), pt(840, 470)], 160, 26, VP, [MARK], spot())!;
    expect(s).toMatchObject({ x: 720, y: 400 - 26 - ISLAND_LIFT, pinX: 800, pinY: 400, below: false });
    expect(leaderGeometry({ x: s.x, y: s.y, w: 160, h: 26 }, s.pinX, s.pinY, false)).toEqual({ length: ISLAND_LIFT - 2, transform: "none" });
  });

  it("restores Hyperliquid's slip when its rim pin (370, 134) puts it on the corner mark", () => {
    const w = 170, h = 26;
    // the regression: the default box (y 80…106) lies on the mark, and was discarded
    expect(overlaps({ x: 370 - w / 2, y: 134 - h - ISLAND_LIFT, w, h }, MARK, 6)).toBe(true);
    const rim = [pt(370, 134), pt(420, 150), pt(470, 190), pt(430, 240), pt(360, 230), pt(320, 180)];
    const s = placeCartouche(rim, w, h, VP, [MARK], spot())!;
    expect(s).not.toBeNull();
    expect(clear({ x: s.x, y: s.y, w, h })).toBe(true);
    // the leader still reaches a real rim pin
    expect(rim.some((p) => p.x === s.pinX && p.y === s.pinY)).toBe(true);
    const g = leaderGeometry({ x: s.x, y: s.y, w, h }, s.pinX, s.pinY, s.below);
    expect(g.length).toBeGreaterThan(0);
    expect(g.length).toBeLessThan(w + 60);
  });

  it("flips below the coast, its leader running up, when nothing above clears", () => {
    // a wide overlay over everything above y 330 (every spot over the coast)
    const roof: LabelBox = { x: 0, y: 0, w: 1600, h: 330, visible: true };
    const rim = [pt(700, 270), pt(760, 300), pt(720, 340)];
    const s = placeCartouche(rim, 150, 26, VP, [roof], spot())!;
    expect(s.below).toBe(true);
    expect(s.pinY).toBe(340);
    expect(s.y).toBe(340 + ISLAND_LIFT);
    const g = leaderGeometry({ x: s.x, y: s.y, w: 150, h: 26 }, s.pinX, s.pinY, true);
    expect(g.transform).toContain("rotate(");
    expect(g.length).toBeCloseTo(ISLAND_LIFT - 1, 6);
  });

  it("keeps the viewport's edge: an island pinned at the very top slides or flips inside", () => {
    const s = placeCartouche([pt(900, 20), pt(950, 60), pt(880, 90)], 150, 26, VP, [], spot())!;
    expect(clear({ x: s.x, y: s.y, w: 150, h: 26 })).toBe(true);
  });

  it("returns null with no rim point on screen", () => {
    expect(placeCartouche([pt(1, 1, false), null], 100, 20, VP, [], spot())).toBeNull();
  });

  it.each([-40, -20, 0, 20, 40])("letters all eight chain islands cleanly at 1600×1000 from the Atlas preset (yaw %s°), with real supply figures", (yawDeg) => {
    const a = { ...L.camera!.presets.atlas!, yawDeg };
    const cam = new THREE.PerspectiveCamera(a.fovDeg, VP.w / VP.h, 1, 8000);
    const yaw = THREE.MathUtils.degToRad(a.yawDeg), pitch = THREE.MathUtils.degToRad(a.pitchDeg), [tx, ty, tz] = a.target;
    cam.position.set(tx + Math.sin(yaw) * Math.cos(pitch) * a.distance, ty + Math.sin(pitch) * a.distance, tz + Math.cos(yaw) * Math.cos(pitch) * a.distance);
    cam.lookAt(tx, ty, tz); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const project = ([x, y, z]: readonly number[]): ScreenPoint => {
      const v = new THREE.Vector3(x, y, z).project(cam);
      return { x: (v.x + 1) / 2 * VP.w, y: (1 - v.y) / 2 * VP.h, visible: v.z < 1 && v.x > -1.05 && v.x < 1.05 && v.y > -1.05 && v.y < 1.1 };
    };
    // supply as the live harbours report it (order of magnitude of the Nov 2026 readings)
    const SUPPLY: Record<string, number> = { Ethereum: 128.4e9, Tron: 81.2e9, Solana: 14.6e9, BSC: 11.3e9, "Hyperliquid L1": 5.1e9, Base: 4.6e9, Arbitrum: 4.4e9, Polygon: 2.9e9 };
    const islands = chainIslands(L);
    expect(islands).toHaveLength(8);
    const boxes: LabelBox[] = [];
    for (const isl of islands) {
      const text = `${shortPort(isl.chain!)} · ${money(SUPPLY[isl.chain!])}`;
      // the italic semibold lead at ~10 px a glyph, 10 px padding a side; a 26 px slip
      const w = text.length * 10 + 20, h = 26;
      let box: LabelBox;
      if (isl.id === "civic-acropolis") {
        const p = project(marinaShore(L, isl.chain!)!);
        box = { x: p.x - w / 2, y: p.y - h - ISLAND_LIFT, w, h, visible: p.visible };
      } else {
        const rim = islandRim(isl).map(project), peakY = project([isl.center[0], isl.maxElevation, isl.center[1]]).y;
        const s = placeCartouche(rim, w, h, VP, [MARK], spot(), peakY);
        expect(s, isl.chain ?? "").not.toBeNull();
        box = { x: s!.x, y: s!.y, w, h, visible: true };
      }
      expect(clear(box), `${isl.chain} ${JSON.stringify(box)}`).toBe(true);
      boxes.push(box);
    }
    // and the cull keeps every one of them (none overlaps another)
    expect(cullLabels(boxes, 6, VP)).toEqual(boxes.map(() => true));
  });
});

describe("P4-08 engraved island cartouches: crest ink, pinhead, spoken freshness", () => {
  const store = { ctx: { services: new Map<string, unknown>([["layout", L]]) } } as unknown as HarbourUIStore;
  const model = (state: string) => ({
    harbours: chainIslands(L).map((i, k) => ({ chain: i.chain!, supplyUsd: (k + 1) * 1e9, share: 0.1, visitors: k + 1 })),
    truth: { stablecoins: { state } }, boats: [],
  }) as unknown as Parameters<typeof buildLabels>[1];

  it("engraves each island's crest lozenge and pinhead in its scarlet-safe mineral crest ink", () => {
    for (const isl of chainIslands(L)) {
      const ink = crestInk(isl.chain!);
      expect(isAlarmScarlet(ink), isl.chain ?? "").toBe(false);
      const lozenge = renderToStaticMarkup(createElement(CrestLozenge, { ink }));
      expect(lozenge).toContain(`fill="${ink}"`);
      expect(lozenge).toContain('aria-hidden="true"');
      expect(lozenge).toMatch(/width="7" height="7"/);
      const pin = renderToStaticMarkup(createElement(PinDiamond, { ink }));
      expect(pin).toContain(`fill="${ink}"`);
      expect(pin).toContain('aria-hidden="true"');
    }
  });

  it("speaks every island's supply and its freshness, and pins the diamond only on the outer islands' rim leaders", () => {
    for (const state of ["current", "stale"]) {
      const islands = buildLabels(store, model(state)).labels.filter((l) => l.kind === "island");
      expect(islands).toHaveLength(8);
      for (const l of islands) {
        const chain = l.hit.id;
        expect(l.label).toMatch(new RegExp(`^${chain} harbour · \\$[\\d.]+B · \\d+ vessels? · supply ${state}$`));
        expect(l.crest).toBe(crestInk(chain));
        expect(!!l.rim?.length).toBe(chain !== "Ethereum");
      }
    }
    // no model yet: the bare harbour name, still crested
    const bare = buildLabels(store, null).labels.filter((l) => l.kind === "island");
    expect(bare.every((l) => l.label === `${l.hit.id} harbour` && l.crest === crestInk(l.hit.id))).toBe(true);
  });
});
