import { afterEach, describe, expect, it, vi } from "vitest";
import { buildHarbourModel } from "../model/build";
import type { HarbourPayloads } from "../model/types";
import {
  applyDevOverrides, deriveTargets, lampStepForBand, mastForBand, reachForScore, seaStepForShare, tideFromFraction, tideFromPct,
  TIDE_FULL_SCALE_PCT,
} from "./bind";
import { sceneParams } from "./scene-params";

const NOW = 1_790_000_000_000;
const fresh = { updatedAt: NOW / 1000 - 60, ageSeconds: 60, status: "fresh" as const };
const snap = <T,>(data: T) => ({ data, meta: fresh, fetchedAtMs: NOW });

function drop(p: HarbourPayloads, key: keyof HarbourPayloads): HarbourPayloads {
  const out = { ...p };
  delete out[key];
  return out;
}

function payloads(over: HarbourPayloads = {}): HarbourPayloads {
  const base: HarbourPayloads = {
    stablecoins: snap({ peggedAssets: [
      { id: "a", name: "A", symbol: "A", pegType: "peggedUSD", circulating: { peggedUSD: 90e9 }, chainCirculating: { Ethereum: { current: 90e9 } }, chains: ["Ethereum"] },
      { id: "b", name: "B", symbol: "B", pegType: "peggedUSD", circulating: { peggedUSD: 5e9 }, chainCirculating: { Tron: { current: 5e9 } }, chains: ["Tron"] },
    ] }) as NonNullable<HarbourPayloads["stablecoins"]>,
    stability: snap({ current: { score: 91.2, band: "BEDROCK" } }) as NonNullable<HarbourPayloads["stability"]>,
    pegSummary: snap({ coins: [{ id: "a", currentDeviationBps: 2, activeDepeg: false }, { id: "b", currentDeviationBps: -300, activeDepeg: true }] }) as NonNullable<HarbourPayloads["pegSummary"]>,
    stress: snap({ signals: { a: { score: 10, band: "CALM" }, b: { score: 70, band: "ALERT" } } }) as NonNullable<HarbourPayloads["stress"]>,
    chains: snap({ chains: [], globalChange7dPct: -0.0036 }) as NonNullable<HarbourPayloads["chains"]>,
  };
  return { ...base, ...over };
}

const derive = (p: HarbourPayloads, attempted = true) =>
  deriveTargets({ model: buildHarbourModel(p, NOW), chainsChange7d: (p.chains?.data as { globalChange7dPct?: number } | undefined)?.globalChange7dPct, stablecoinsAttempted: attempted });

describe("readings → world targets", () => {
  it("PSI: reach is monotonic and spreads the BEDROCK range", () => {
    expect(reachForScore(97) - reachForScore(91)).toBeGreaterThan(0.12);
    expect(reachForScore(55)).toBeLessThan(0.15);
    expect(reachForScore(10)).toBe(0);
    expect(reachForScore(100)).toBe(1);
  });

  it("PSI: 3-step lamp and the band's sweep period", () => {
    expect([lampStepForBand("BEDROCK"), lampStepForBand("STEADY"), lampStepForBand("TREMOR"), lampStepForBand("FRACTURE"), lampStepForBand("CRISIS"), lampStepForBand("MELTDOWN")]).toEqual([0, 0, 1, 1, 2, 2]);
    const t = derive(payloads());
    expect(t.psi).toMatchObject({ lit: true, band: "BEDROCK", sweepSec: 12, lamp: 0 });
  });

  it("PSI: a null band is an unlit lantern, never BEDROCK", () => {
    const t = derive(payloads({ stability: snap({ current: null }) as NonNullable<HarbourPayloads["stability"]> }));
    expect(t.psi.lit).toBe(false);
    expect(t.psi.band).toBeNull();
    expect(t.psi.reach).toBe(0);
  });

  it("PSI (DA-09): qualified when either early-warning input is unavailable, and only while lit", () => {
    const deg = (dews: boolean, depeg: boolean, current: { score: number; band: string } = { score: 91.2, band: "BEDROCK" }) => derive(payloads({
      stability: snap({ current: { ...current, inputDegradation: { dewsUnavailable: dews, depegEventsUnavailable: depeg } } }) as NonNullable<HarbourPayloads["stability"]>,
    })).psi.qualified;
    expect(derive(payloads()).psi.qualified).toBe(false);          // no inputDegradation block
    expect(deg(false, false)).toBe(false);
    expect(deg(true, false)).toBe(true);
    expect(deg(false, true)).toBe(true);
    expect(deg(true, true, { score: 91.2, band: "WHATEVER" })).toBe(false);   // unlit: no shutter on a dark lantern
    expect(applyDevOverrides(derive(payloads()), new URLSearchParams("psiQualified=1")).psi.qualified).toBe(true);
    expect(applyDevOverrides(derive(payloads()), new URLSearchParams("psi=none&psiQualified=1")).psi.qualified).toBe(false);
  });

  it("sea state: 4 declared steps of the supply-weighted off-peg share", () => {
    expect([0.001, 0.005, 0.019, 0.02, 0.099, 0.1, 0.5].map(seaStepForShare)).toEqual([0, 1, 1, 2, 2, 3, 3]);
    expect(derive(payloads()).sea).toBe(2); // ~5 % of supply on the Shoals
    expect(derive(payloads()).seaCoverage).toEqual({ coverage: 1, unobservedShare: 0, range: [5 / 95, 5 / 95], uncertain: false });
  });

  it("sea state: supply without a peg reading that could change the step withholds the sea, never calm", () => {
    const noPegFor = (ids: string[]) => payloads({ pegSummary: snap({ coins: [{ id: "a", currentDeviationBps: 2, activeDepeg: false }, { id: "b", currentDeviationBps: -300, activeDepeg: true }].filter((c) => !ids.includes(c.id)) }) as NonNullable<HarbourPayloads["pegSummary"]> });
    // A (90/95) unobserved beside B's confirmed 5 %: [5 %, 100 %] spans steps 2 and 3
    const gap = derive(noPegFor(["a"]));
    expect(gap.sea).toBeNull();
    expect(gap.seaCoverage).toMatchObject({ uncertain: true, range: [5 / 95, 1] });
    expect(gap.seaCoverage?.unobservedShare).toBeCloseTo(90 / 95, 12);
    // zero matching peg rows: total uncertainty, still no calm sea
    const none = derive(noPegFor(["a", "b"]));
    expect(none.sea).toBeNull();
    expect(none.seaCoverage).toEqual({ coverage: 0, unobservedShare: 1, range: [0, 1], uncertain: true });
    // a stale peg feed reports no coverage at all (the sea is unknown)
    const stalePeg = derive(payloads({ pegSummary: { ...payloads().pegSummary!, meta: { ...fresh, status: "stale" as never, ageSeconds: 1e7, updatedAt: NOW / 1000 - 1e7 } } }));
    expect(stalePeg.sea).toBeNull();
    expect(stalePeg.seaCoverage).toBeNull();
  });

  it("weather and cones follow the same supply-weighted DEWS band, unknown stays unknown", () => {
    const t = derive(payloads());
    // one small ALERT coin under a CALM giant: the weather is calm, so the mast flies no cone ...
    expect(t.weather?.band).toBe("CALM");
    expect(t.cones).toBe(0);
    expect(t.pennant).toBe(false);
    // ... and the panel still gets the individual alert
    expect(t.alerts.map((a) => a.id)).toEqual(["b"]);
    expect(t.weather?.cloud).toBeGreaterThan(0.15);
    expect([mastForBand("CALM"), mastForBand("WATCH"), mastForBand("ALERT"), mastForBand("WARNING"), mastForBand("DANGER")])
      .toEqual([{ cones: 0, pennant: false }, { cones: 1, pennant: false }, { cones: 2, pennant: false }, { cones: 3, pennant: false }, { cones: 4, pennant: true }]);
    expect(mastForBand(null)).toEqual({ cones: null, pennant: false });
    const u = derive(drop(payloads(), "stress"));
    expect(u.weather).toBeNull();
    expect(u.cones).toBeNull();
    expect(u.alerts).toEqual([]);
  });

  it("weather, cones and alerts follow stress truth, not stablecoins freshness (D4-05)", () => {
    const staleFleet = payloads({ stablecoins: { ...payloads().stablecoins!, meta: { ...fresh, status: "stale" } } });
    const freshTargets = derive(payloads());
    expect(freshTargets.stormFlags.map((flag) => flag.id)).toEqual(["b"]);
    const live = derive(staleFleet);
    expect(live.fog).toBe(true);
    expect(live.weather?.band).toBe("CALM");
    expect(live.weather?.level).toBeCloseTo(10 / 95, 9);
    expect(live.cones).toBe(0);
    expect(live.pennant).toBe(false);
    expect(live.alerts.map((a) => a.id)).toEqual(["b"]);
    expect(live.stormFlags).toEqual(freshTargets.stormFlags);
    // truly stale or missing stress still clears the weather and mast
    const staleStress = payloads({ stress: { ...payloads().stress!, meta: { ...fresh, status: "stale" } } });
    for (const p of [staleStress, drop(payloads(), "stress")]) {
      const t = derive(p);
      expect(t.weather).toBeNull();
      expect(t.cones).toBeNull();
      expect(t.pennant).toBe(false);
      expect(t.alerts).toEqual([]);
      expect(t.stormFlags).toEqual([]);
    }
  });

  it("tide: globalChange7dPct is a fraction; signed-sqrt against the full scale; slack near zero", () => {
    expect(tideFromFraction(-0.0036).pct).toBeCloseTo(-0.36);
    expect(tideFromFraction(-0.0036).level).toBeCloseTo(-Math.sqrt(0.36 / TIDE_FULL_SCALE_PCT));
    expect(tideFromPct(0.005).level).toBe(0);
    expect(tideFromPct(5).level).toBe(1);
    expect(tideFromFraction(undefined)).toEqual({ pct: null, level: 0 });
    expect(derive(drop(payloads(), "chains")).tide.pct).toBeNull();
  });

  it("fog only for retained, dated stale /api/stablecoins", () => {
    expect(derive(payloads()).fog).toBe(false);
    const stale = payloads({ stablecoins: { ...payloads().stablecoins!, meta: { ...fresh, status: "stale" } } });
    expect(derive(stale).fog).toBe(true);
    expect(derive(drop(payloads(), "stablecoins"), false).fog).toBe(false); // still syncing
    expect(derive(drop(payloads(), "stablecoins"), true).fog).toBe(false);
    expect(derive(payloads({ stablecoins: { ...payloads().stablecoins!, meta: null, staleFallback: true } })).fog).toBe(false);
    expect(derive(payloads({ stablecoins: { ...payloads().stablecoins!, meta: null } })).fog).toBe(false);
    // a stale side endpoint dims its landmark, never fogs the harbour
    const sideStale = derive(payloads({ stress: { ...payloads().stress!, meta: { ...fresh, status: "stale" } } }));
    expect(sideStale.fog).toBe(false);
    expect(sideStale.landmarks["storm-mast"].state).toBe("stale");
    expect(derive(drop(payloads(), "mintBurn")).landmarks["customs-house"].state).toBe("unknown");
  });

  it("fog = stale fleet data only: no weather, front, beam, sea, tide or side-endpoint reading rolls it in (E10)", () => {
    const base = derive(payloads());
    for (const q of ["dews=DANGER", "dews=WARNING", "weather=ALERT", "psi=none", "psiScore=12", "offpeg=0.25", "tide=-4", "cones=5", "stale=mintBurn,chains,stress"]) {
      expect(applyDevOverrides(base, new URLSearchParams(q)).fog, q).toBe(false);
    }
    expect(applyDevOverrides(base, new URLSearchParams("stale=1")).fog).toBe(true);
    expect(applyDevOverrides(base, new URLSearchParams("stale=stablecoins&dews=DANGER")).fog).toBe(true);
  });

  it("dev overrides", () => {
    const t = applyDevOverrides(derive(payloads()), new URLSearchParams("psi=TREMOR&psiScore=55&offpeg=0.06&dews=ALERT&stale=1"));
    expect(t.psi).toMatchObject({ lit: true, band: "TREMOR", lamp: 1, sweepSec: 6, score: 55 });
    expect(t.sea).toBe(2);
    expect(t.weather?.band).toBe("ALERT");
    expect(t.cones).toBe(2);
    expect(t.fog).toBe(true);
    expect(t.landmarks.harbour.state).toBe("stale");
    expect(applyDevOverrides(t, new URLSearchParams("psi=none")).psi.lit).toBe(false);
    expect(applyDevOverrides(t, new URLSearchParams("dews=DANGER"))).toMatchObject({ cones: 4, pennant: true });
  });
});

describe("sceneParams", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("keeps the requested composition without pinning market conditions on a public link", () => {
    vi.stubEnv("DEV", false);
    const q = sceneParams("?season=spring&t=6.5&view=heart&sea=3&debugWake=1&debugSea=2&cloud=1&wind=1&lamp=2&reach=1&front=DANGER&rainbow=1&squall=1");
    expect(q.toString()).toBe("season=spring&t=6.5&view=heart");
  });

  it("lets invalid development controls fall through to the model", () => {
    vi.stubEnv("DEV", true);
    expect(sceneParams("?sea=NaN&lamp=3&reach=Infinity&wind=bad&cloud=").toString()).toBe("");
    expect(sceneParams("?sea=0&lamp=2&reach=0.4&wind=0").toString()).toBe("sea=0&lamp=2&reach=0.4&wind=0");
  });
});
