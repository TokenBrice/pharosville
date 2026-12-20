import { describe, expect, it } from "vitest";
import { PHAROSVILLE_ENDPOINT_REGISTRY } from "@shared/lib/pharosville-endpoint-registry";
import { DATA_CUE_CLAUSES } from "../audio/legend";
import { CHART_LENSES } from "../fleet/chart-lens";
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

  it("One Scarlet: only observed distress or the current alarm ring/Danger pennant may print scarlet", () => {
    expect([...SCARLET_CUES].sort()).toEqual(["selection-ring", "shoals", "storm-mast"]);
    for (const c of VISUAL_CUE_CLAUSES.filter((x) => x.scarletAllowed)) {
      expect(["pegSummary", "stress"], c.id).toContain(c.endpoint);
      expect(c.signal, c.id).toMatch(/observed off peg|at Danger|active depeg/);
      expect(c.signal, c.id).toMatch(/scarlet/);
    }
    // a cue that may not print scarlet never claims it, and early warnings are never a depeg's scarlet
    for (const c of VISUAL_CUE_CLAUSES.filter((x) => !x.scarletAllowed)) expect(c.signal, c.id).not.toMatch(/scarlet/i);
  });

  it("P2-A: warning is not distress, and each new cue reads its own source on its own channel", () => {
    const of = (id: string) => VISUAL_CUE_CLAUSES.find((c) => c.id === id)!;
    // the ring: scarlet only for an observed depeg; DEWS Alert+ is the ochre warning, with the reefed canvas
    expect(of("selection-ring").signal).toMatch(/scarlet only while an active depeg is observed/);
    expect(of("selection-ring").signal).toMatch(/ochre at a current DEWS Alert/);
    expect(of("reefed-sails")).toMatchObject({ endpoint: "stress", channel: "sail-reef", scarletAllowed: false });
    expect(of("plimsoll-draft")).toMatchObject({ endpoint: "stablecoins", channel: "waterline-draft", scarletAllowed: false });
    expect(of("plimsoll-draft").signal).toMatch(/0\.18 m deeper.*0\.18 m lighter/);
    // the distress ensign goes up at once for an observed depeg, under way too
    expect(of("shoals").signal).toMatch(/at once, under way or at rest/);
    for (const id of ["courtesy-pennant", "custody-thread", "reserve-stencil"]) expect(of(id).endpoint, id).toBe("stablecoins");
    for (const id of ["wreck-patina", "epitaph-sigils", "cortege"]) expect(of(id).endpoint, id).toBe("register");
    expect(of("epitaph-sigils").missingBehavior).toMatch(/never \$0/);
    expect(of("cortege").reducedMotion).toMatch(/without .*flashing/);
    // one clause, one channel, per opt-in chart lens; each names its washi-grey missing reading
    for (const lens of CHART_LENSES) {
      const c = of(`lens-${lens}`);
      expect(c.channel, lens).toBe(`lens-${lens}-cloth`);
      expect(c.signal, lens).toMatch(/chart lens on/);
      expect(c.missingBehavior, lens).toMatch(/washi grey/);
      expect(c.scarletAllowed, lens).toBe(false);
    }
    expect(of("lens-grade").endpoint).toBe("safetyGrades");
    expect(of("lens-flow").endpoint).toBe("mintBurn");
  });

  it("maps every audio DATA_CUE_CLAUSES entry to its visual cue twin", () => {
    const ids = new Set(VISUAL_CUE_CLAUSES.map((c) => c.id));
    const audioToVisual: Record<keyof typeof DATA_CUE_CLAUSES, readonly string[]> = {
      surf: ["sea-swell"],
      shoals: ["shoals"],
      wind: ["dews-weather"],
      rain: ["dews-weather"],
      thunder: ["dews-lightning"],
      "storm-weight": ["dews-weather", "storm-mast"],
      "recovery-one-third": ["dews-weather"],
      "stale-veil": ["stale-fog"],
      foghorn: ["stale-fog"],
      kento: ["kento-slip"],
      "pharos-breath": ["psi-beam"],
      "pharos-fire": ["psi-beam"],
      "pharos-cadence": ["psi-beam"],
      mint: ["mint-burn"],
      burn: ["mint-burn"],
      "ship-depeg-sawari": ["shoals", "selection-ring"],
      "cove-death": ["wreck-cove"],
      "cove-anniversary": ["wreck-cove"],
    };
    expect(Object.keys(audioToVisual).sort()).toEqual(Object.keys(DATA_CUE_CLAUSES).sort());
    for (const [audioId, visualIds] of Object.entries(audioToVisual)) {
      expect(visualIds.length, audioId).toBeGreaterThan(0);
      for (const vid of visualIds) expect(ids.has(vid), `${audioId} -> ${vid}`).toBe(true);
    }
    for (const id of ["stern-lamps", "mover-flags", "psi-shutter", "masthead-signals", "hull-class", "chain-circuits", "reserve-linen", "harbour-office", "registry-grades", "maiden-voyage"]) {
      expect(ids.has(id), id).toBe(true);
    }
  });
});
