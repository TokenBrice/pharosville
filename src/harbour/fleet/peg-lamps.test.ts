import * as THREE from "three";
import { createSelectionRingMaterial, SELECTION_RING_BRASS } from "./selection-marks";
import { LENS_MISSING, LENS_PALETTES } from "./chart-lens";
import { ALARM_SCARLET_BAND } from "../world/woodblock-palette";
import { linear } from "./livery";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrameState } from "../engine/types";
import { PH_ANCHORED } from "../sim/sim";
import { fleetFrameFixture } from "./fleet-test-harness";
import { FLEET_DATA_TEXELS } from "./shaders/pose";

const frame: FrameState = { delta: 1 / 60, elapsed: 2, nowMs: 0 };
const truth = (peg: string) => ({ stablecoins: { state: "current" }, pegSummary: { state: peg } });

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("location", { search: "", hash: "" });
});
afterEach(() => vi.unstubAllGlobals());

/** One hull at anchor with a peg reading, in view, at night: her anchor lamp and lantern glass are analytical (D11). */
function anchoredAtNight() {
  const f = fleetFrameFixture({ phase: PH_ANCHORED, rig: { distance: 1000 }, truth: truth("current") });
  const color = f.riding.object.geometry.getAttribute("aColor") as THREE.BufferAttribute;
  const info = f.riding.object.geometry.getAttribute("aInfo") as THREE.BufferAttribute;
  return {
    ...f,
    texture: () => f.uniforms.uFleetData.value,
    lantern: () => f.data[(f.boat.inst * FLEET_DATA_TEXELS + 2) * 4 + 2],
    /** Brightness of the submitted analytical riding sprites (her anchor lamp and its streak). */
    anchorLamp: () => {
      let sum = 0, count = 0;
      for (let k = 0; k < f.riding.count; k++) if (info.getW(k) >= 0.5) { count++; sum += color.getX(k) + color.getY(k) + color.getZ(k); }
      return { count, sum };
    },
  };
}

describe("D11 a lapsed peg reading puts out the stern / anchor lamps at once", () => {
  it("clears the held fleet's lantern glass and analytical riding sprites before the resume hold returns, once per change", () => {
    const f = anchoredAtNight();
    f.system.update(frame, f.context);
    expect(f.lantern()).toBe(1);
    expect(f.anchorLamp().count).toBe(2); // lamp + streak
    expect(f.anchorLamp().sum).toBeGreaterThan(0);
    // a night tab return with expired readings: the model ages at once, the sim holds the last fleet through its path wait
    f.sim.resumeHolding = true;
    f.model.truth = truth("stale");
    f.mesh.setMatrixAt.mockClear();
    const version = f.texture().version;
    const douse = vi.spyOn(f.riding, "douseAnalytic");
    f.system.update(frame, f.context);
    expect(f.mesh.setMatrixAt).not.toHaveBeenCalled(); // still holding: nothing re-posed
    expect(f.lantern()).toBe(0);
    expect(f.texture().version).toBeGreaterThan(version); // uploaded now, not at the hold's end
    expect(f.anchorLamp()).toEqual({ count: 2, sum: 0 });
    // change-detected: a held frame with the same evidence costs nothing more
    f.system.update(frame, f.context);
    f.system.update(frame, f.context);
    expect(douse).toHaveBeenCalledTimes(1);
    // current evidence again: the next full frame re-lights them from it (never the held, dark sprites)
    f.model.truth = truth("current");
    f.sim.resumeHolding = false;
    f.system.update(frame, f.context);
    expect(f.lantern()).toBe(1);
    expect(f.anchorLamp().sum).toBeGreaterThan(0);
    for (const state of ["unknown", "unavailable"]) {
      f.sim.resumeHolding = true;
      f.model.truth = truth(state);
      f.system.update(frame, f.context);
      expect([f.lantern(), f.anchorLamp().sum], state).toEqual([0, 0]);
      f.model.truth = truth("current");
      f.sim.resumeHolding = false;
      f.system.update(frame, f.context);
    }
    f.dispose();
  });
});

it("ages and restores the selected ring and chart paint during a held frame using service truth", () => {
  const f = anchoredAtNight();
  const material = createSelectionRingMaterial({ value: new THREE.Vector2(800, 2) });
  const ring = new THREE.Mesh(new THREE.PlaneGeometry(), material);
  Object.assign(f.boat.source, { activeDepeg: true, supply: 130, supplyPrevWeek: 100 });
  Object.assign(f.system, { selected: "coin", ring, ringK: 1 });
  f.context.services.set("ocean", { ...f.ocean, heightAt: () => 0 } as never);
  f.context.uniforms.uNight.value = 0;
  f.sim.resumeHolding = true;
  f.system.setChartLens("tide");
  for (const state of ["current", "stale", "current"]) {
    f.context.services.set("model", { truth: { stablecoins: { state }, pegSummary: { state } } } as never);
    f.system.update(frame, f.context);
    const ink = state === "current" ? LENS_PALETTES.tide[0] : LENS_MISSING;
    expect([...f.data.slice(4, 7)]).toEqual(linear(ink.cloth).map(Math.fround));
    expect("#" + material.uniforms.uColor.value.getHexString()).toBe(state === "current" ? ALARM_SCARLET_BAND.canonicalHex : SELECTION_RING_BRASS);
  }
  ring.geometry.dispose(); material.dispose(); f.dispose();
});
