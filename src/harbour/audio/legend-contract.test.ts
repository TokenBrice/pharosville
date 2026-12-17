import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BY_EAR, DATA_CUE_CLAUSES, SOUND_COVE, SOUND_DECORATIVE, SOUND_FLOW, SOUND_FOG, SOUND_PHAROS, SOUND_SELECT, SOUND_SURF,
  SOUND_WEATHER,
} from "./legend";

const CLAUSES = [SOUND_SURF, SOUND_WEATHER, SOUND_FOG, SOUND_PHAROS, SOUND_FLOW, SOUND_SELECT, SOUND_COVE, SOUND_DECORATIVE];
const CUE_IDS = [
  "surf", "shoals", "wind", "rain", "thunder", "storm-weight", "recovery-one-third", "stale-veil", "foghorn",
  "kento", "pharos-breath", "pharos-fire", "pharos-cadence", "mint", "burn", "ship-depeg-sawari", "cove-death",
  "cove-anniversary",
] as const;

describe("the By ear legend contract", () => {
  it("keeps every clause in BY_EAR and maps every data-coupled cue id to one of them", () => {
    for (const clause of CLAUSES) {
      expect(typeof clause).toBe("string");
      expect(clause.length).toBeGreaterThan(20);
      expect(BY_EAR).toContain(clause);
    }
    expect(BY_EAR).toBe(CLAUSES.join(" "));
    for (const id of CUE_IDS) {
      const clause = DATA_CUE_CLAUSES[id];
      expect(clause, id).toBeTruthy();
      expect(CLAUSES, id).toContain(clause);
      expect(BY_EAR, id).toContain(clause);
    }
    expect(Object.keys(DATA_CUE_CLAUSES).sort()).toEqual([...CUE_IDS].sort());
  });

  it("stays plain-spoken: no unverified clean on-peg claim, and recovery is explicitly not depeg resolution", () => {
    for (const clause of CLAUSES) {
      expect(clause).not.toMatch(/clean[- ]on[- ]peg/i);
      expect(clause).not.toMatch(/clean[- ]peg/i);
    }
    expect(DATA_CUE_CLAUSES["recovery-one-third"]).toBe(SOUND_WEATHER);
    expect(SOUND_WEATHER).toContain("rising glass-bronze bloom");
    expect(SOUND_WEATHER).toContain("stress easing, not depeg resolution");
    expect(SOUND_SELECT).toContain("current peg reading");
    expect(SOUND_DECORATIVE).toContain("lamp waves");
    expect(SOUND_DECORATIVE).toContain("songbirds");
    expect(SOUND_DECORATIVE).toContain("crickets");
    expect(SOUND_DECORATIVE).not.toContain("wreck-cove bell");
    expect(DATA_CUE_CLAUSES["cove-death"]).toBe(SOUND_COVE);
    expect(DATA_CUE_CLAUSES["cove-anniversary"]).toBe(SOUND_COVE);
    expect(DATA_CUE_CLAUSES["cove-death"]).not.toBe(SOUND_DECORATIVE);
    expect(DATA_CUE_CLAUSES["cove-anniversary"]).not.toBe(SOUND_DECORATIVE);
    expect(SOUND_COVE).toContain("Wreck Cove");
  });

  it("legend.ts has zero runtime imports (pure data, no three, no Web Audio, no DOM)", () => {
    const src = readFileSync(new URL("./legend.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/^\s*import\b/m);
    expect(src).not.toMatch(/^\s*export\s+\*\s+from\b/m);
    expect(src).not.toMatch(/\brequire\s*\(/);
    expect(src).not.toMatch(/\bimport\s*\(/);
    expect(src).not.toMatch(/\b(?:AudioContext|window|document|THREE)\b/);
  });
});
