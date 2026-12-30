// @vitest-environment jsdom
import * as THREE from "three";
import { expect, it } from "vitest";
import type { EngineContext } from "../engine/types";
import { FleetDebugOverlay, type AuditHull, type FleetDebugView } from "./fleet-debug";

it("overlays the frame's counts and audits hulls against each other and the land, wrecks aside", () => {
  const hull = (id: string, inst: number, cx: number, wrecked = false): AuditHull => ({ id, inst, wrecked, cx, cz: 0, loa: 10, beam: 4 });
  const ctx = { services: new Map<string, unknown>([["ground", { bounds: [-500, -500, 500, 500], heightAt: (x: number) => (x > 100 ? 2 : -5) }]]) } as unknown as EngineContext;
  const view: FleetDebugView = {
    boats: [hull("a", 0, 0), hull("b", 1, 3), hull("wreck", 2, 1, true), hull("aground", 3, 200)],
    mesh: { castShadow: true, getMatrixAt: (_i: number, m: THREE.Matrix4) => m.identity() } as unknown as THREE.BatchedMesh,
    sim: undefined, stats: { full: 1, lod: 2, visible: 3, moving: 0, wakes: 0 },
    wrecks: 4, covePieces: 5, buoys: 6, lines: 7, ridingLights: 8, cpuMs: 1.234,
  };
  const overlay = new FleetDebugOverlay();
  overlay.update({ delta: 1 / 60, elapsed: 0, nowMs: 0 }, ctx, view);
  const text = document.body.textContent;
  expect(text).toContain("boats 4 · wrecks 4 (cove 5) · buoys 6");
  expect(text).toContain("lines 7 · riding lights 8");
  expect(text).toContain("hull overlaps 1 · on land/piers 1");
  overlay.remove();
  expect(document.body.childElementCount).toBe(0);
});
