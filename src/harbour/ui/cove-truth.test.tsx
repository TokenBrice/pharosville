// @vitest-environment jsdom
import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import * as THREE from "three";
import { afterEach, describe, expect, it } from "vitest";
import type { DeadStablecoin } from "@shared/types/market";
import layoutJson from "../data/layout.json";
import { buildOcclusionBVH } from "../engine/bvh";
import type { EngineContext } from "../engine/types";
import { isHero } from "../fleet/wreck-forms";
import type { HarbourLayout } from "../layout/types";
import { deadSummaries, FAMILIES, installDeadRecords } from "../model/obituary";
import { WRECK_RULE, wreckFormLine } from "./facts";
import { ObituaryPanel } from "./Panel";
import { StoreContext } from "./hooks";
import { panelFixture } from "./__fixtures__/store";
import { AnalyticPicking } from "./picking";
import { boundsCenter, buildPlaceIndex, COVE_FOCUS_RANGE, placeById } from "./place-index";
import type { CoveMarkLike } from "./services";

afterEach(cleanup);

describe("D11 truth in copy: the $1B+ hero hulks", () => {
  const heroes = [...deadSummaries().values()].filter((d) => isHero(d.peakMcap));

  it("names the great hulk the cove draws for all five $1B+ collapses, never their cause family's form", () => {
    expect(heroes.map((d) => d.symbol).sort()).toEqual(["BUSD", "FEI", "MIM", "USDN", "UST"]);
    for (const d of heroes) {
      const line = wreckFormLine(d.family, d.peakMcap);
      expect(line, d.symbol).toContain("great hulk");
      expect(line).toContain("$1B or more");
      if (d.family !== "decree") expect(line).not.toContain(FAMILIES[d.family].form);
    }
    // below the line the family's own form stands
    expect(wreckFormLine("spiral", 8e8)).toBe(FAMILIES.spiral.form);
    expect(WRECK_RULE).toContain("$1B or more lies as a monumental great hulk whatever its cause");
  });

  it("prints the hulk in the obituary while the cause of death stays factual and apart", () => {
    const rows: DeadStablecoin[] = heroes.map((d) => ({ id: d.id, name: d.name, symbol: d.symbol, deathDate: d.deathDate, causeOfDeath: d.cause, peakMcap: d.peakMcap ?? undefined, pegCurrency: d.pegCurrency, obituary: "A collapse.", sourceUrl: "", sourceLabel: "" }) as DeadStablecoin);
    installDeadRecords(rows);
    for (const d of heroes) {
      const f = panelFixture();
      const { unmount } = render(<StoreContext.Provider value={f.store}><ObituaryPanel id={d.id} titleRef={createRef()} /></StoreContext.Provider>);
      const where = document.querySelector(".hb-where")!.textContent!;
      expect(where, d.symbol).toContain("great hulk");
      if (d.family !== "decree") {
        expect(where).not.toContain(FAMILIES[d.family].form);
        expect(screen.getByText(FAMILIES[d.family].name)).toBeTruthy();
      }
      unmount();
    }
  });
});

describe("cove picking: offset nameboards and the ridge", () => {
  function fixture(marks: CoveMarkLike[]) {
    const camera = new THREE.PerspectiveCamera(25, 1.6, 1, 5000);
    camera.position.set(0, 80, 160); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, height: 1000 }) as DOMRect;
    const layout = { deckY: 0, hull: { mastAboveDeck: {}, loa: {} }, landmarks: [], piers: [], zones: {}, seaLevel: 0 } as unknown as HarbourLayout;
    const cove = { marks, mark: (id: string) => marks.find((m) => m.id === id) ?? null, focus: () => {} };
    const ctx = { camera, renderer: { domElement: canvas }, services: new Map<string, unknown>([["layout", layout], ["cove", cove], ["ground", { heightAt: () => -10 }]]) } as unknown as EngineContext;
    const picking = new AnalyticPicking(ctx);
    const point = (x: number, y: number, z: number) => { const v = new THREE.Vector3(x, y, z).project(camera); return [(v.x + 1) * 800, (1 - v.y) * 500] as const; };
    return { ctx, picking, point };
  }
  const wreck = (id: string, x: number, z: number, lamp: [number, number, number] | null = null): CoveMarkLike => ({ id, x, y: 0, z, top: 2, len: 3, memorial: false, lamp });

  it("picks a wreck by her nameboard post 4.57 m off her hull origin (MUSD, rank 21)", () => {
    const f = fixture([wreck("musd", 0, 0, [-4.57, 2.2, 0])]);
    // the board on its post, well outside the hull's own circle
    const [bx, by] = f.point(-4.57, 1.4, 0), [hx, hy] = f.point(0, 0.9, 0);
    expect(Math.hypot(bx - hx, by - hy)).toBeGreaterThan(30);
    expect(f.picking.pickPlaces(bx, by)).toEqual({ kind: "wreck", id: "musd" });
    // the hull itself still answers
    expect(f.picking.pickPlaces(hx, hy)).toEqual({ kind: "wreck", id: "musd" });
    f.picking.dispose();
  });

  it("lets no wreck hidden behind the cove's ridge steal the pick", () => {
    // two wrecks on one sight line: "behind" lies beyond a ridge (seen from the camera at z = 160), "front" before it
    const f = fixture([wreck("behind", 0, -30), wreck("front", 0.3, 0)]);
    f.ctx.services.set("occlusion", buildOcclusionBVH(boxesSoup([[-20, 0, -22], [20, 12, -18]])) as never);
    const [x, y] = f.point(0, 0.9, -30);
    expect(f.picking.pickPlaces(x, y)).not.toEqual({ kind: "wreck", id: "behind" });
    // with no ridge, the nearer-on-screen wreck answers again
    f.ctx.services.delete("occlusion");
    expect(f.picking.pickPlaces(x, y)).toEqual({ kind: "wreck", id: "behind" });
    f.picking.dispose();
  });
});

describe("Wreck Cove's landing", () => {
  const L = layoutJson as unknown as HarbourLayout;
  it("frames the bay and strand from 260-340 m, facing west into the horseshoe from the east mouth", () => {
    const cove = placeById(buildPlaceIndex(L), "wreck-cove")!;
    expect(cove.focusDistance).toBeGreaterThanOrEqual(COVE_FOCUS_RANGE[0]);
    expect(cove.focusDistance).toBeLessThanOrEqual(COVE_FOCUS_RANGE[1]);
    // the camera stands east of the bay (yaw ≈ +90°: target + (sin yaw, ·, cos yaw)·d), looking west
    expect(Math.sin(cove.harbourFacingYawRad)).toBeGreaterThan(0.8);
    // the bay's wrecks sit inside the framed bounds
    const slots = (L.zones as { wreckCove: { slots: Array<{ position: number[] }> } }).wreckCove.slots;
    for (const s of slots) {
      expect(s.position[0]).toBeGreaterThanOrEqual(cove.bounds.minX); expect(s.position[0]).toBeLessThanOrEqual(cove.bounds.maxX);
      expect(s.position[2]).toBeGreaterThanOrEqual(cove.bounds.minZ); expect(s.position[2]).toBeLessThanOrEqual(cove.bounds.maxZ);
    }
    const c = boundsCenter(cove.bounds);
    expect(c[0]).toBeLessThan(-400);
  });
});

type V3 = [number, number, number];
function boxesSoup(...list: Array<[V3, V3]>): Float32Array {
  const out: number[] = [];
  for (const [[x0, y0, z0], [x1, y1, z1]] of list) {
    const c: V3[] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    for (const [a, b, cc, d] of [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]]) out.push(...c[a], ...c[b], ...c[cc], ...c[a], ...c[cc], ...c[d]);
  }
  return new Float32Array(out);
}
