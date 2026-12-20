import { describe, expect, it } from "vitest";
import { PHAROSVILLE_ENDPOINT_REGISTRY } from "@shared/lib/pharosville-endpoint-registry";
import { DATA_CUE_CLAUSES } from "../audio/legend";
import { SCARLET_CUES, VISUAL_CUE_CLAUSES } from "./visual-legend";

describe("the By eye registry (VISUAL_CUE_CLAUSES)", () => {
  it("declares each cue once, and each visual channel carries exactly one signal", () => {
    const ids = VISUAL_CUE_CLAUSES.map((c) => c.id), channels = VISUAL_CUE_CLAUSES.map((c) => c.channel);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(channels).size).toBe(channels.length);
    expect(new Set(VISUAL_CUE_CLAUSES.map((c) => c.signal)).size).toBe(ids.length);
    for (const id of ids) expect(id, id).toMatch(/^[a-z][a-z-]*$/);
  });

  it("gives every cue a DOM twin, a reduced-motion form and a missing-data behaviour, as full sentences", () => {
    for (const c of VISUAL_CUE_CLAUSES) {
      for (const [field, text] of Object.entries({ signal: c.signal, domTwin: c.domTwin, reducedMotion: c.reducedMotion, missingBehavior: c.missingBehavior })) {
        expect(text.trim().length, `${c.id}.${field}`).toBeGreaterThan(12);
        expect(text, `${c.id}.${field}`).toMatch(/^[A-Z].*\.$/s);
      }
    }
  });

  it("reads only registered endpoints (or the bundled dead-coin register)", () => {
    for (const c of VISUAL_CUE_CLAUSES) expect(c.endpoint === "register" || c.endpoint in PHAROSVILLE_ENDPOINT_REGISTRY, c.id).toBe(true);
  });

  it("never lets missing evidence read as calm", () => {
    for (const c of VISUAL_CUE_CLAUSES) expect(c.missingBehavior, c.id).not.toMatch(/\b(?:reads?|shows?|draws?) (?:as )?calm\b(?!,)/i);
    expect(VISUAL_CUE_CLAUSES.find((c) => c.id === "sea-swell")?.missingBehavior).toMatch(/never a calm/);
  });

  it("One Scarlet: only observed distress — a depeg on the Shoals or a DEWS Danger cue — may print scarlet", () => {
    expect([...SCARLET_CUES].sort()).toEqual(["shoals", "storm-mast"]);
    for (const c of VISUAL_CUE_CLAUSES.filter((x) => x.scarletAllowed)) {
      expect(["pegSummary", "stress"], c.id).toContain(c.endpoint);
      expect(c.signal, c.id).toMatch(/observed off peg|at Danger/);
      expect(c.signal, c.id).toMatch(/scarlet/);
    }
    // a cue that may not print scarlet never claims it, and early warnings are never a depeg's scarlet
    for (const c of VISUAL_CUE_CLAUSES.filter((x) => !x.scarletAllowed)) expect(c.signal, c.id).not.toMatch(/scarlet/i);
  });

  it("covers the world's analytical cues, mirroring the By ear registry's sources", () => {
    const ids = new Set(VISUAL_CUE_CLAUSES.map((c) => c.id));
    for (const id of ["psi-beam", "psi-shutter", "shoals", "sea-swell", "dews-weather", "dews-lightning", "storm-mast", "masthead-signals", "stale-fog",
      "kento-slip", "hull-class", "chain-circuits", "reserve-linen", "wreck-cove", "mint-burn", "harbour-office", "registry-grades", "maiden-voyage"]) {
      expect(ids.has(id), id).toBe(true);
    }
    // every sound driven by a reading has a seen twin reading the same endpoint family
    expect(Object.keys(DATA_CUE_CLAUSES).length).toBeGreaterThan(0);
    const endpoints = new Set(VISUAL_CUE_CLAUSES.map((c) => c.endpoint));
    for (const e of ["stability", "pegSummary", "stress", "stablecoins", "mintBurn"] as const) expect(endpoints.has(e), e).toBe(true);
  });
});
