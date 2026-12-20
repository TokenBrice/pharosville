import { describe, expect, it } from "vitest";
import layout from "../data/layout.json";
import type { HarbourLayout, HullClass } from "../layout/types";
import { AIR_DRAFT_SAFETY_M, bridgeGeoms, heelMargin, hullProfile, MAX_SWELL_M, requiredClearance } from "../sim/bridges";
import { EV_NONE, EV_REJOIN } from "../sim/sim";
import { REEF_FURL, YARD_BRACE_MAX } from "./fleet-motion-glsl";
import {
  bridgeDistance, CORTEGE_RADIUS_M, cortegeDip, courtesyFlying, distressFlying, PLIMSOLL_BRIDGE_FADE_M, PLIMSOLL_DRAFT_M, PLIMSOLL_FULL, plimsollDraft,
  plimsollLiftCap, REEF_BY_BAND, reefTarget, SALUTE_DIP, yardBrace,
} from "./shipcraft";

const CURRENT = { stablecoins: { state: "current" }, pegSummary: { state: "current" }, stress: { state: "current" } };
const stale = (k: string) => ({ ...CURRENT, [k]: { state: "stale" } });

describe("P2-A reefed canvas: DEWS Alert / Warning / Danger, on current readings only", () => {
  it("reefs deeper with each band, and never on calm, missing or stale evidence", () => {
    expect(reefTarget({ dews: "ALERT" }, CURRENT)).toBe(REEF_BY_BAND.ALERT);
    expect(reefTarget({ dews: "WARNING" }, CURRENT)).toBe(REEF_BY_BAND.WARNING);
    expect(reefTarget({ dews: "DANGER" }, CURRENT)).toBe(1);
    expect(REEF_BY_BAND.ALERT).toBeLessThan(REEF_BY_BAND.WARNING);
    expect(REEF_BY_BAND.WARNING).toBeLessThan(REEF_BY_BAND.DANGER);
    for (const dews of ["CALM", "WATCH", null] as const) expect(reefTarget({ dews }, CURRENT), String(dews)).toBe(0);
    for (const k of ["stablecoins", "stress"]) expect(reefTarget({ dews: "DANGER" }, stale(k)), k).toBe(0);
    expect(reefTarget({ dews: "DANGER" }, null)).toBe(0);
    expect(reefTarget(undefined, CURRENT)).toBe(0);
    // the deepest reef drops less than half the canvas: a reefed hull still reads under sail
    expect(REEF_FURL).toBeGreaterThan(0.2);
    expect(REEF_FURL).toBeLessThan(0.5);
  });
});

describe("P2-A wind-braced square yards", () => {
  const N = 0, E = Math.PI / 2, S = Math.PI;
  it("square before the wind, braced sharp up close-hauled, never past ±24°", () => {
    // heading north, wind from the south (dead astern): square
    expect(yardBrace(N, S, 0.5, 0, 0, 1)).toBeCloseTo(0, 6);
    // wind from the north-east (close-hauled on the starboard bow): fully braced
    expect(yardBrace(N, Math.PI / 4, 0.5, 0, 0, 1)).toBeCloseTo(YARD_BRACE_MAX, 6);
    // a beam reach sits between
    const beam = yardBrace(N, E, 0.5, 0, 0, 1);
    expect(beam).toBeGreaterThan(0.1 * YARD_BRACE_MAX);
    expect(beam).toBeLessThan(YARD_BRACE_MAX);
    expect(YARD_BRACE_MAX).toBeCloseTo((24 * Math.PI) / 180, 9);
    for (let h = -3; h <= 3; h += 0.37) for (let w = -3; w <= 3; w += 0.41) {
      const b = yardBrace(h, w, 1, Math.sin(h) * 6, Math.cos(h) * 6, 1);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(YARD_BRACE_MAX + 1e-12);
    }
  });
  it("braces to the apparent wind: her own way draws it forward", () => {
    // a broad reach in light air: her way swings the apparent wind ahead, so she braces up further
    const still = yardBrace(N, (3 * Math.PI) / 4, 0, 0, 0, 1), sailing = yardBrace(N, (3 * Math.PI) / 4, 0, 0, 5, 1);
    expect(sailing).toBeGreaterThan(still);
  });
  it("holds square with the canvas furled", () => {
    expect(yardBrace(N, Math.PI / 4, 0.5, 0, 0, 0)).toBe(0);
    expect(yardBrace(N, Math.PI / 4, 0.5, 0, 0, 0.5)).toBeCloseTo(0.5 * YARD_BRACE_MAX, 6);
  });
});

describe("P2-A Plimsoll waterline draft (7 d supply momentum)", () => {
  it("loads an expanding coin down and lightens a contracting one, in full at ±10%", () => {
    expect(plimsollDraft({ supply: 110, supplyPrevWeek: 100 }, CURRENT)).toBeCloseTo(-PLIMSOLL_DRAFT_M, 9);
    expect(plimsollDraft({ supply: 90, supplyPrevWeek: 100 }, CURRENT)).toBeCloseTo(PLIMSOLL_DRAFT_M, 9);
    expect(plimsollDraft({ supply: 300, supplyPrevWeek: 100 }, CURRENT)).toBeCloseTo(-PLIMSOLL_DRAFT_M, 9);
    expect(plimsollDraft({ supply: 105, supplyPrevWeek: 100 }, CURRENT)).toBeCloseTo(-PLIMSOLL_DRAFT_M * 0.05 / PLIMSOLL_FULL, 9);
    expect(plimsollDraft({ supply: 100, supplyPrevWeek: 100 }, CURRENT)).toBeCloseTo(0, 12);
  });
  it("floats at her plain waterline without a current reading or a finite, positive week-ago amount", () => {
    for (const [supply, prev] of [[null, 100], [100, null], [100, 0], [0, 100], [Number.NaN, 100], [100, Infinity], [-5, 100]] as const) {
      expect(plimsollDraft({ supply, supplyPrevWeek: prev }, CURRENT), `${supply}/${prev}`).toBe(0);
    }
    expect(plimsollDraft({ supply: 90 }, CURRENT)).toBe(0); // no week-ago reading
    expect(plimsollDraft({ supply: 90, supplyPrevWeek: 100 }, stale("stablecoins"))).toBe(0);
    expect(plimsollDraft({ supply: 90, supplyPrevWeek: 100 }, null)).toBe(0);
    expect(plimsollDraft(undefined, CURRENT)).toBe(0);
  });

  it("never spends the bridges' air-draft safety: no lift wherever any of her could lie beneath a deck", () => {
    const L = layout as unknown as HarbourLayout & { hull: { loa: Record<HullClass, number>; beam: Record<HullClass, number>; mastAboveDeck: Record<HullClass, number> } };
    const decks = bridgeGeoms(L);
    expect(decks.length).toBeGreaterThan(0);
    expect(PLIMSOLL_DRAFT_M).toBeLessThan(AIR_DRAFT_SAFETY_M);
    let under = 0, lifted = 0;
    for (const cls of Object.keys(L.hull.loa) as HullClass[]) {
      const loa = L.hull.loa[cls], beam = L.hull.beam[cls];
      const hull = hullProfile({ loa: L.hull.loa, deckY: L.deckY ?? 1.2, mast: L.hull.mastAboveDeck }, loa, beam, cls);
      for (const g of decks) {
        const nx = -g.uz, nz = g.ux;
        for (let a = -loa - 50; a <= g.len + loa + 50; a += 2) for (let c = -g.hw - loa - 50; c <= g.hw + loa + 50; c += 2) {
          const x = g.ax + g.ux * a + nx * c, z = g.az + g.uz * a + nz * c;
          const d = bridgeDistance(decks, x, z), lift = Math.min(PLIMSOLL_DRAFT_M, plimsollLiftCap(d, loa));
          if (d < loa / 2 + 4) {
            // any of her could lie beneath the deck: the lighter hull rises not at all, so her whole requirement (air
            // draft + swell + heel + AIR_DRAFT_SAFETY_M) still fits under the soffit the planner cleared her for
            under++;
            expect(lift, `${cls} at ${x.toFixed(1)},${z.toFixed(1)}`).toBe(0);
            expect(hull.airDraft + lift + MAX_SWELL_M + heelMargin(beam) + AIR_DRAFT_SAFETY_M).toBeLessThanOrEqual(requiredClearance(hull) + 1e-9);
          } else if (d > loa / 2 + 4 + PLIMSOLL_BRIDGE_FADE_M) { lifted++; expect(lift).toBeCloseTo(PLIMSOLL_DRAFT_M, 9); }
        }
      }
    }
    expect(under).toBeGreaterThan(100);
    expect(lifted).toBeGreaterThan(100);
  });
  it("fades the lift in smoothly before a deck (no pop)", () => {
    let prev = 0;
    for (let d = 0; d <= 80; d += 0.5) {
      const c = plimsollLiftCap(d, 13);
      expect(c).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(c - prev).toBeLessThan(0.02);
      prev = c;
    }
    expect(bridgeDistance([], 0, 0)).toBe(Infinity);
    expect(plimsollLiftCap(Infinity, 26)).toBe(PLIMSOLL_DRAFT_M);
  });
});

describe("P2-A distress ensign, courtesy pennant and the silent cortège", () => {
  it("raises the distress ensign ONLY for a current observed active depeg; never on stale peg, recovery, fund or wreck", () => {
    expect(distressFlying({ activeDepeg: true }, true, false, false, false, false)).toBe(true);
    expect(distressFlying({ activeDepeg: true }, true, true, true, false, false)).toBe(true);
    expect(distressFlying({ activeDepeg: true }, false, true, true, false, false)).toBe(false); // stale peg: never scarlet
    expect(distressFlying({ activeDepeg: false }, true, true, false, false, false)).toBe(false); // recovered while adrift
    expect(distressFlying({ activeDepeg: false }, true, false, true, false, false)).toBe(false); // recovered while shoaled
    expect(distressFlying({ activeDepeg: false }, true, false, false, false, false)).toBe(false);
    expect(distressFlying({ activeDepeg: true }, true, true, true, true, false)).toBe(false);
    expect(distressFlying({ activeDepeg: true }, true, true, true, false, true)).toBe(false);
  });
  it("flies a courtesy pennant only on a current circuit passage to a chain's pier", () => {
    const boat = { state: "circuit" as const, circuit: [{}, {}] };
    const berth = { kind: "berth", where: "pier-ethereum" };
    expect(courtesyFlying(boat, true, true, EV_NONE, false, berth)).toBe(true);
    expect(courtesyFlying(boat, true, true, EV_NONE, false, { kind: "mooring", where: "pier-tron" })).toBe(true);
    expect(courtesyFlying(boat, false, true, EV_NONE, false, berth)).toBe(false);               // stale fleet
    expect(courtesyFlying(boat, true, false, EV_NONE, false, berth)).toBe(false);               // at rest
    expect(courtesyFlying(boat, true, true, EV_REJOIN, false, berth)).toBe(false);              // a one-off voyage
    expect(courtesyFlying(boat, true, true, EV_NONE, true, berth)).toBe(false);                 // a decorative outing
    expect(courtesyFlying({ ...boat, circuit: [{}] }, true, true, EV_NONE, false, berth)).toBe(false);
    expect(courtesyFlying({ ...boat, state: "moored" }, true, true, EV_NONE, false, berth)).toBe(false);
    for (const kind of ["far", "shoals", "wreck", "reserve"]) expect(courtesyFlying(boat, true, true, EV_NONE, false, { kind, where: "far" }), kind).toBe(false);
    expect(courtesyFlying(boat, true, true, EV_NONE, false, null)).toBe(false);
    expect(courtesyFlying(undefined, true, true, EV_NONE, false, berth)).toBe(false);
  });
  it("dips colours to half-mast within half the cortège's reach, easing to none at its edge; a salute is lighter", () => {
    expect(cortegeDip(0)).toBe(1);
    expect(cortegeDip(CORTEGE_RADIUS_M * 0.5)).toBe(1);
    expect(cortegeDip(CORTEGE_RADIUS_M)).toBe(0);
    expect(cortegeDip(CORTEGE_RADIUS_M * 2)).toBe(0);
    const mid = cortegeDip(CORTEGE_RADIUS_M * 0.75);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(SALUTE_DIP).toBeLessThan(1);
  });
});
