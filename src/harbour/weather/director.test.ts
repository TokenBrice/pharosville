import { describe, expect, it, vi } from "vitest";
import { fallbackSeasonWeights, seasonForMonth, snowShareFor } from "../season/calendar";
import { dewRime } from "./dew";
import { buildBolt, jagged } from "./lightning";
import {
  FRONT_MIN, FRONT_SEC, moonbowLight, RAINBOW_SEC, recoveryLine, stormOf, stormTrend, showerEnvelope, targetsForLevel, WeatherDirector, type DirectorInput,
} from "./director";

const input = (level: number | null, band: DirectorInput["band"], extra: Partial<DirectorInput> = {}): DirectorInput =>
  ({ level, band, snowShare: 0, sunUp: 1, time: 0, ...extra });

/** Step the director for `sec` seconds in 0.1 s frames. */
function run(d: WeatherDirector, sec: number, inp: DirectorInput): void {
  for (let t = 0; t < sec; t += 0.1) d.step(0.1, { ...inp, time: inp.time + t });
}

describe("weather grammar: storminess is data", () => {
  it("calm is fair and dry; storminess rises monotonically with the band", () => {
    const calm = targetsForLevel(0);
    expect(calm.steady + calm.shower).toBe(0);
    expect(calm.strikesPerMin).toBe(0);
    let prev = targetsForLevel(0);
    for (let l = 0.5; l <= 4; l += 0.5) {
      const t = targetsForLevel(l);
      expect(t.cloud).toBeGreaterThanOrEqual(prev.cloud);
      expect(t.wind).toBeGreaterThanOrEqual(prev.wind);
      expect(t.steady).toBeGreaterThanOrEqual(prev.steady);
      expect(t.strikesPerMin).toBeGreaterThanOrEqual(prev.strikesPerMin);
      prev = t;
    }
  });

  it("watch is at most a brief drizzle; alert showers; lightning only from warning", () => {
    const w = targetsForLevel(1);
    expect(w.steady).toBe(0);
    expect(w.shower).toBeLessThan(0.2);
    expect(targetsForLevel(2).strikesPerMin).toBe(0);
    expect(targetsForLevel(3).strikesPerMin).toBeGreaterThan(0);
    expect(targetsForLevel(4).steady).toBe(1);
    // a Watch shower cell rains only briefly (well under half the cycle)
    let wet = 0;
    for (let t = 0; t < 600; t += 1) if (showerEnvelope(t, w.showerOn) > 0.05) wet++;
    expect(wet / 600).toBeLessThan(0.3);
  });

  it("the deck and wind follow the model's own law", () => {
    expect(targetsForLevel(2).cloud).toBeCloseTo(0.15 + 2 * 0.22);
    expect(targetsForLevel(3).wind).toBeCloseTo(0.8);
  });

  it("snaps to the first reading, then eases (no popping) and lingers", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(4, "DANGER"));
    expect(d.state.precip).toBeCloseTo(1);
    expect(d.state.cloud).toBeCloseTo(1);
    // the band clears: one frame later the rain is still there, a minute later mostly gone
    d.step(0.1, input(0, "CALM"));
    expect(d.state.precip).toBeGreaterThan(0.95);
    // (a four-band drop crosses as a clearing line: the rain stops once it has passed overhead)
    run(d, 90, input(0, "CALM"));
    expect(d.state.precip).toBeLessThan(0.45);
    run(d, 240, input(0, "CALM"));
    expect(d.state.precip).toBeLessThan(0.01);
    // the ground dries slowly after the rain
    expect(d.state.wetness).toBeGreaterThan(0.05);
  });

  it("unknown eases toward the non-analytical boot pose instead of snapping in one frame", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(4, "DANGER"));
    expect(d.state.precip).toBeCloseTo(1);
    // the reading goes unavailable/stale: one frame later the storm is still showing, only easing toward neutral
    d.step(0.1, input(null, null));
    expect(d.state).toMatchObject({ level: null, band: null, front: null, recovery: null });
    expect(d.state.cloud).toBeGreaterThan(0.9);
    expect(d.state.wind).toBeGreaterThan(0.8);
    expect(d.state.precip).toBeGreaterThan(0.95);
    expect(d.state.strikesPerMin).toBeGreaterThan(5);
    // no recovery history survives the outage, and the weather settles on the boot pose over time
    run(d, 1800, input(null, null));
    expect(d.state.cloud).toBeCloseTo(0.38, 5);
    expect(d.state.wind).toBeCloseTo(0.3, 5);
    expect(d.state.windNow).toBeCloseTo(0.3, 5);
    expect(d.state.precip).toBeCloseTo(0, 4);
    expect(d.state.rain).toBeCloseTo(0, 4);
    expect(d.state.snow).toBeCloseTo(0, 4);
    expect(d.state.strikesPerMin).toBeCloseTo(0, 4);
    expect(d.state.strikeKm[0]).toBeCloseTo(12, 2);
    expect(d.state.strikeKm[1]).toBeCloseTo(18, 2);
    expect(d.state.gloom).toBeCloseTo(0, 5);
    expect(d.state.wetness).toBeCloseTo(0, 2);
    expect(d.state.rainbow).toBe(0);
    expect(d.state.breaks).toBeCloseTo(0, 4);
    expect(d.state.squall.pos).toBeCloseTo(0, 3);
    expect(d.state.squall.k).toBeCloseTo(0, 3);
    d.step(0.1, input(0, "CALM"));
    expect(d.state.recovery).toBeNull();
    expect(d.rainbowRemaining).toBe(0);
  });

  it("snow vs rain is the season's; the intensity is the band's", () => {
    expect(snowShareFor([0, 0, 0, 1])).toBe(1);
    expect(snowShareFor([0, 1, 0, 0])).toBe(0);
    const d = new WeatherDirector();
    d.step(0.1, input(4, "DANGER", { snowShare: 1 }));
    expect(d.state.snow).toBeCloseTo(1);
    expect(d.state.rain).toBeCloseTo(0);
    // snow lies, it does not wet
    run(d, 30, input(4, "DANGER", { snowShare: 1 }));
    expect(d.state.wetness).toBeLessThan(0.2);
  });

  it("a recovery from Alert+ to Watch- hangs a rainbow by day, never on load, never at night", () => {
    const d = new WeatherDirector();
    run(d, 1, input(0, "CALM"));
    expect(d.rainbowRemaining).toBe(0);
    run(d, 60, input(3, "WARNING", { still: true }));
    expect(d.state.band).toBe("WARNING");
    d.step(0.1, input(1, "WATCH", { still: true }));
    expect(d.rainbowRemaining).toBe(0); // the weather is still showing Warning, so no recovery yet
    run(d, 40, input(1, "WATCH", { still: true }));
    expect(d.rainbowRemaining).toBeGreaterThan(RAINBOW_SEC - 60);
    run(d, 120, input(1, "WATCH", { time: 10 }));
    expect(d.state.rainbow).toBeGreaterThan(0.5);
    const n = new WeatherDirector();
    run(n, 2, input(3, "WARNING", { sunUp: 0 }));
    run(n, 120, input(0, "CALM", { sunUp: 0 }));
    expect(n.state.rainbow).toBe(0);
    // first load straight into calm: nothing to recover from
    const f = new WeatherDirector();
    run(f, 60, input(0, "CALM"));
    expect(f.state.rainbow).toBe(0);
  });
});

describe("W01 weather fronts", () => {
  it("never on load; a big enough change sends a front, a small one eases in place", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(3, "WARNING"));
    expect(d.state.front).toBeNull();
    run(d, 5, input(3 + FRONT_MIN * 0.8, "WARNING"));
    expect(d.state.front).toBeNull();
    const e = new WeatherDirector();
    e.step(0.1, input(1, "WATCH"));
    e.step(0.1, input(2, "ALERT"));
    expect(e.state.front).not.toBeNull();
    expect(e.state.front!.to).toBe(2);
  });

  it("the local weather turns only as the front passes overhead, and the front then clears away", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(1, "WATCH"));
    run(d, FRONT_SEC * 0.2, input(3, "WARNING"));
    expect(d.state.level).toBeCloseTo(1, 5);            // still out over the sea
    run(d, FRONT_SEC * 0.4, input(3, "WARNING"));
    expect(d.state.level!).toBeGreaterThan(2);
    run(d, FRONT_SEC * 0.5, input(3, "WARNING"));
    expect(d.state.front).toBeNull();
    expect(d.state.level).toBe(3);
  });

  it("reduced motion: no sweep, the weather eases in place", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(0, "CALM"));
    d.step(0.1, input(3, "WARNING", { still: true }));
    expect(d.state.front).toBeNull();
  });

  it("the trend line says the same thing as the front", () => {
    expect(stormTrend(null)).toBeNull();
    expect(stormTrend({ from: 1, to: 2.1, progress: 0.3 })?.text).toBe("rising toward Alert");
    expect(stormTrend({ from: 3.4, to: 1, progress: 0.5 })?.text).toBe("easing toward Watch");
    expect(stormTrend({ from: 1, to: 2, progress: 1 })).toBeNull();
    expect(stormTrend({ from: 1, to: 1 + FRONT_MIN * 0.9, progress: 0.2 })).toBeNull();
    const d = new WeatherDirector();
    d.step(0.1, input(1, "WATCH"));
    d.step(0.1, input(2, "ALERT"));
    expect(stormTrend(d.state.front)?.dir).toBe("rising");
  });

  it("records the recovery the eased weather reached, never ahead of the band shown", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(3, "WARNING"));
    d.step(0.1, input(1, "WATCH", { time: 42 }));
    // the raw reading dropped to Watch, but the clearing line has not passed overhead yet
    expect(d.state.band).toBe("WARNING");
    expect(d.state.recovery).toBeNull();
    let t = 42.1;
    for (; t < 130 && d.state.recovery == null; t += 0.1) d.step(0.1, input(1, "WATCH", { time: t }));
    expect(d.state.recovery).not.toBeNull();
    expect(d.state.recovery!.fromBand).toBe("WARNING");
    expect(d.state.recovery!.atSec).toBeGreaterThan(42);
    expect(d.state.band).toBe("WATCH");
    expect(d.rainbowRemaining).toBeGreaterThan(0);
  });

  it("keeps the pre-recovery storm peak band instead of collapsing the recovery to Alert", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(4, "DANGER", { still: true }));
    run(d, 120, input(1, "WATCH", { still: true }));
    expect(d.state.recovery?.fromBand).toBe("DANGER");
    expect(d.state.band).toBe("WATCH");
    expect(d.rainbowRemaining).toBeGreaterThan(0);
    // a later, milder recovery names its own peak rather than the earlier storm
    run(d, 60, input(3, "WARNING", { still: true }));
    run(d, 120, input(0, "CALM", { still: true }));
    expect(d.state.recovery?.fromBand).toBe("WARNING");
  });
});

describe("returning from a null reading", () => {
  it("continues from the eased weather mid-outage instead of snapping every channel in one frame", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(4, "DANGER"));
    for (let i = 0; i < 20; i++) d.step(0.1, input(null, null));
    const before = {
      cloud: d.state.cloud, precip: d.state.precip, wind: d.state.wind, gloom: d.state.gloom,
      strikes: d.state.strikesPerMin, windNow: d.state.windNow,
    };
    expect(before.cloud).toBeGreaterThan(0.9);
    expect(before.precip).toBeGreaterThan(0.9);
    d.step(0.1, input(0, "CALM"));
    expect(d.state.level).not.toBeNull();
    expect(d.state.band).not.toBeNull();
    expect(Math.abs(d.state.cloud - before.cloud)).toBeLessThan(0.001);
    expect(Math.abs(d.state.precip - before.precip)).toBeLessThan(0.01);
    expect(Math.abs(d.state.wind - before.wind)).toBeLessThan(0.01);
    expect(Math.abs(d.state.gloom - before.gloom)).toBeLessThan(0.002);
    expect(Math.abs(d.state.strikesPerMin - before.strikes)).toBeLessThan(0.01);
    expect(Math.abs(d.state.windNow - before.windNow)).toBeLessThan(0.01);
    run(d, 240, input(0, "CALM"));
    expect(d.state.level).toBeCloseTo(0, 5);
    expect(d.state.cloud).toBeLessThan(0.2);
    expect(d.state.precip).toBeLessThan(0.05);
  });
});

describe("honest recovery: only an observed storm peak can be recovered from", () => {
  it("never celebrates weather reconstructed from residual cloud after an outage", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(4, "DANGER"));
    // a brief outage: the deck still shows a storm, so the rejoin reconstructs a Warning-ish level from the cloud
    for (let i = 0; i < 20; i++) d.step(0.1, input(null, null));
    expect(d.state.cloud).toBeGreaterThan(0.9);
    run(d, 240, input(0, "CALM"));
    expect(d.state.band).toBe("CALM");
    expect(d.state.recovery).toBeNull();
    expect(d.rainbowRemaining).toBe(0);
    expect(recoveryLine(d.state.recovery, 240)).toBeNull();
  });

  it("names no band above the peak a current reading actually reported", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(4, "DANGER"));
    for (let i = 0; i < 20; i++) d.step(0.1, input(null, null));
    // the first reading back is a real Alert: the reconstructed Warning shown on rejoin is not what was observed
    run(d, 120, input(2, "ALERT", { still: true }));
    run(d, 200, input(0, "CALM", { still: true }));
    expect(d.state.recovery?.fromBand).toBe("ALERT");
    expect(d.rainbowRemaining).toBeGreaterThan(0);
  });

  it("still recovers from an observed storm, and needs a fresh one for the next bow", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(3, "WARNING", { still: true }));
    run(d, 200, input(0, "CALM", { still: true }));
    expect(d.state.recovery?.fromBand).toBe("WARNING");
    // calm since: a Watch wobble is no storm, so nothing new is latched
    run(d, 400, input(1, "WATCH", { still: true }));
    run(d, 200, input(0, "CALM", { still: true }));
    expect(d.state.recovery?.fromBand ?? null).not.toBe("ALERT");
  });
});

describe("W03 sunbreaks and W09 squalls", () => {
  it("breaks open as the rain eases and after a recovery, never under Danger's deck", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(4, "DANGER", { still: true }));
    run(d, 120, input(4, "DANGER", { still: true }));
    expect(d.state.breaks).toBeLessThan(0.01);
    run(d, 60, input(1, "WATCH", { still: true }));
    expect(d.state.breaks).toBeGreaterThan(0.5);
    const c = new WeatherDirector();
    run(c, 120, input(0, "CALM"));
    expect(c.state.breaks).toBe(0);
  });

  it("squalls only at Watch and Alert, overhead at the shower's crest", () => {
    const k = (l: number) => { const d = new WeatherDirector(); d.step(0.1, input(l, null)); d.step(0.1, input(l, null)); return d.state.squall.k; };
    expect(k(0)).toBe(0);
    expect(k(1)).toBeGreaterThan(0.4);
    expect(k(2)).toBeGreaterThan(0.9);
    expect(k(3.5)).toBe(0);
    const d = new WeatherDirector();
    d.step(0.1, input(2, "ALERT"));
    for (let t = 0; t < 400; t += 0.5) {
      d.step(0.5, input(2, "ALERT", { time: t }));
      const env = showerEnvelope(t, targetsForLevel(2).showerOn);
      expect(Math.abs(d.state.squall.pos - 1)).toBeCloseTo(1 - env, 5);
    }
  });
});

describe("W07 moonbow and the recovery line", () => {
  it("a night recovery hangs a moonbow only under a bright moon", () => {
    expect(moonbowLight(0.1, 1)).toBe(0);
    expect(moonbowLight(0.9, 1)).toBe(1);
    expect(moonbowLight(0.9, 0)).toBe(0);
    const d = new WeatherDirector();
    run(d, 2, input(3, "WARNING", { sunUp: 0, moonUp: 1, still: true }));
    run(d, 150, input(0, "CALM", { sunUp: 0, moonUp: 1, still: true }));
    expect(d.state.rainbow).toBeGreaterThan(0.5);
  });

  it("says when and from what it recovered, for as long as the bow may hang", () => {
    expect(recoveryLine(null, 10)).toBeNull();
    expect(recoveryLine({ fromBand: "ALERT", atSec: 100 }, 120)).toBe("Recovered from Alert just now");
    expect(recoveryLine({ fromBand: "WARNING", atSec: 100 }, 100 + 185)).toBe("Recovered from Warning 3 min ago");
    expect(recoveryLine({ fromBand: "ALERT", atSec: 100 }, 101 + RAINBOW_SEC)).toBeNull();
  });
});

describe("storm grade", () => {
  it("is zero at WATCH and full by WARNING, monotone in between", () => {
    expect(stormOf(targetsForLevel(1).cloud)).toBe(0);
    expect(stormOf(targetsForLevel(3).cloud)).toBe(1);
    expect(stormOf(0.565)).toBeCloseTo(0.5, 12);
  });
});

describe("calendar fallback", () => {
  it("months map to seasons, flipped south of the equator", () => {
    expect(seasonForMonth(1, false)).toBe("winter");
    expect(seasonForMonth(4, false)).toBe("spring");
    expect(seasonForMonth(7, false)).toBe("summer");
    expect(seasonForMonth(10, false)).toBe("autumn");
    expect(seasonForMonth(1, true)).toBe("summer");
    expect(seasonForMonth(7, true)).toBe("winter");
  });

  it("gives one whole season's weights: the ?season= / ?month= override, else the date's month", () => {
    const get = (q: Record<string, string>) => (k: string) => q[k] ?? null, june = new Date(2026, 5, 15);
    vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(0);
    expect(fallbackSeasonWeights(get({}), june)).toEqual([0, 1, 0, 0]);
    expect(fallbackSeasonWeights(get({ month: "1" }), june)).toEqual([0, 0, 0, 1]);
    expect(fallbackSeasonWeights(get({ month: "13" }), june)).toEqual([0, 1, 0, 0]);
    expect(fallbackSeasonWeights(get({ month: "1", season: "autumn" }), june)).toEqual([0, 0, 1, 0]);
    vi.restoreAllMocks();
  });
});

describe("lightning bolts", () => {
  it("are deterministic polylines from the cloud base to the horizon with forks", () => {
    let s = 1;
    const R = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const bolts = buildBolt(0, 3, 4, R);
    expect(bolts.length).toBeGreaterThanOrEqual(3);
    const main = bolts[0].pts;
    expect(main[0][1]).toBe(4);
    expect(main[main.length - 1][1]).toBeLessThan(0.1);
    expect(jagged([0, 1], [0, 0], 0.3, 3, R)).toHaveLength(9);
  });
});

describe("P3-03 honest recovery: stale-gated, and never sound-only at night", () => {
  const storm = (extra: Partial<DirectorInput> = {}) => {
    const d = new WeatherDirector();
    run(d, 60, input(3, "WARNING", { still: true, ...extra }));
    return d;
  };

  it("never latches a recovery seen on stale readings (the crossing is consumed, not deferred)", () => {
    const d = storm();
    run(d, 60, input(1, "WATCH", { still: true, stale: true }));
    expect(d.state.band).toBe("WATCH");
    expect(d.state.recovery).toBeNull();
    expect(d.rainbowRemaining).toBe(0);
    expect(d.state.rainbow).toBe(0);
    // fresh again: the crossing is not replayed late
    run(d, 30, input(1, "WATCH", { still: true }));
    expect(d.state.recovery).toBeNull();
    expect(d.state.rainbow).toBe(0);
  });

  it("clears a live recovery the moment the readings go stale (bow, sunbreak window and DOM line)", () => {
    const d = storm();
    // late in the window, the rain mostly settled: the open breaks are mostly the recovery's
    run(d, 180, input(1, "WATCH", { still: true }));
    expect(d.state.recovery).not.toBeNull();
    expect(d.rainbowRemaining).toBeGreaterThan(0);
    expect(d.state.rainbow).toBeGreaterThan(0.5);
    const breaksBefore = d.state.breaks;
    expect(breaksBefore).toBeGreaterThan(0.9);
    d.step(0.1, input(1, "WATCH", { still: true, stale: true, time: 241 }));
    expect(d.state.recovery).toBeNull();
    expect(d.rainbowRemaining).toBe(0);
    // the very first stale frame: the bow is gone (no 25 s fade) and so is the recovery's share of the breaks (what
    // stays is the storm's own: the rain still falling away)
    expect(d.state.rainbow).toBe(0);
    expect(d.state.breaks).toBeLessThan(breaksBefore - 0.5);
    expect(recoveryLine(d.state.recovery, 241)).toBeNull();
    run(d, 120, input(1, "WATCH", { still: true, stale: true, time: 242 }));
    expect(d.state.rainbow).toBe(0);
    expect(d.state.breaks).toBeLessThan(0.05);
  });

  it("drops a strong live bow on the very first missing-reading frame, and ?rainbow=1 cannot hold it", () => {
    const d = storm();
    run(d, 120, input(1, "WATCH", { still: true }));
    expect(d.state.rainbow).toBeGreaterThan(0.5);
    d.step(0.1, input(null, null, { forceRainbow: true, time: 121 }));
    expect(d.state.rainbow).toBe(0);
    run(d, 30, input(null, null, { forceRainbow: true, time: 122 }));
    expect(d.state.rainbow).toBe(0);
    // stale with the dev switch: still nothing
    const e = storm();
    run(e, 120, input(1, "WATCH", { still: true }));
    expect(e.state.rainbow).toBeGreaterThan(0.5);
    e.step(0.1, input(1, "WATCH", { still: true, stale: true, forceRainbow: true, time: 121 }));
    expect(e.state.rainbow).toBe(0);
  });

  it("drops the bow, its line and its share of the sunbreaks on the frame the observed membership changes", () => {
    const d = storm();
    run(d, 180, input(1, "WATCH", { still: true, coverageKey: "a,b" }));
    expect(d.state.recovery).not.toBeNull();
    expect(d.state.rainbow).toBeGreaterThan(0.5);
    const breaks = d.state.breaks;
    d.step(0.1, input(1, "WATCH", { still: true, coverageKey: "a", time: 241 }));
    expect(d.state.recovery).toBeNull();
    expect(d.state.rainbow).toBe(0);
    expect(d.state.breaks).toBeLessThan(breaks - 0.5);
  });

  it("never reads a storm first reported by a new membership over calm weather as a recovery", () => {
    const d = new WeatherDirector();
    run(d, 5, input(0, "CALM", { still: true, coverageKey: "a" }));
    d.step(0.1, input(3, "WARNING", { still: true, coverageKey: "a,b", time: 5 }));
    expect(d.state.band).toBe("CALM");
    expect(d.state.recovery).toBeNull();
    expect(d.rainbowRemaining).toBe(0);
  });

  it("retires a front already crossing when motion is reduced, and eases on from the weather shown", () => {
    const d = new WeatherDirector();
    d.step(0.1, input(0, "CALM"));
    run(d, 35, input(4, "DANGER", { time: 100 }));
    expect(d.state.front!.progress).toBeCloseTo(0.5, 1);
    const shown = d.state.level!;
    d.step(0.1, input(4, "DANGER", { still: true, time: 135 }));
    expect(d.state.front).toBeNull();
    expect(Math.abs(d.state.level! - shown)).toBeLessThan(0.05);
    run(d, 120, input(4, "DANGER", { still: true, time: 136 }));
    expect(d.state.level).toBeCloseTo(4, 1);
    // a dev-pinned front still holds for captures
    const pinned = new WeatherDirector();
    pinned.step(0.1, input(0, "CALM"));
    pinned.step(0.1, input(4, "DANGER"));
    pinned.step(0.1, input(4, "DANGER", { still: true, frontPin: 0.5 }));
    expect(pinned.state.front!.progress).toBe(0.5);
  });

  it("keeps the storm's own sunbreaks when the readings go stale (only the recovery's share is cut)", () => {
    const d = new WeatherDirector();
    run(d, 120, input(4, "DANGER", { still: true }));
    // easing to Alert: the rain falls away faster than it lingers (W03), no recovery (Alert stays >= 2)
    run(d, 40, input(2, "ALERT", { still: true, time: 200 }));
    expect(d.state.recovery).toBeNull();
    const before = d.state.breaks;
    expect(before).toBeGreaterThan(0.1);
    d.step(0.1, input(2, "ALERT", { still: true, stale: true, time: 241 }));
    expect(d.state.breaks).toBeGreaterThan(before - 0.05);
  });

  it("never latches on a missing reading (level null)", () => {
    const d = storm();
    run(d, 60, input(null, null));
    run(d, 60, input(1, "WATCH", { still: true }));
    expect(d.state.recovery).toBeNull();
  });

  it("a night recovery under a new moon still shows (the clearing veil), and none by day or night when stale", () => {
    const d = storm({ sunUp: 0, night: 1, moonUp: 0 });
    run(d, 120, input(1, "WATCH", { still: true, sunUp: 0, night: 1, moonUp: 0 }));
    expect(d.state.recovery).not.toBeNull();
    expect(d.state.rainbow).toBeGreaterThan(0.5);
    // dusk (night below 0.5) without the sun or a bright moon: nothing hangs
    const e = storm({ sunUp: 0, night: 0.4 });
    run(e, 120, input(1, "WATCH", { still: true, sunUp: 0, night: 0.4 }));
    expect(e.state.rainbow).toBe(0);
    const s = storm({ sunUp: 0, night: 1 });
    run(s, 120, input(1, "WATCH", { still: true, sunUp: 0, night: 1, stale: true }));
    expect(s.state.rainbow).toBe(0);
  });
});

describe("W12 dew and rime: decorative mornings, never mist", () => {
  const AUTUMN = [0, 0, 1, 0], WINTER = [0, 0, 0, 1], SUMMER = [0, 1, 0, 0];

  it("dew on spring/autumn dawns, burning off as the sun climbs; none in summer or by day", () => {
    expect(dewRime(AUTUMN, 0.05, 7.4, 7, 10, 0)[0]).toBeGreaterThan(0.6);
    expect(dewRime(AUTUMN, 0.5, 7.4, 7, 10, 0)[0]).toBe(0);
    expect(dewRime(AUTUMN, 0.05, 13, 7, 10, 0)[0]).toBe(0);
    expect(dewRime(SUMMER, 0.05, 6.2, 6, 20, 0)[0]).toBe(0);
    expect(dewRime(AUTUMN, 0.05, 7.4, 7, 10, 0.8)[0]).toBe(0);   // rain is not dew
  });

  it("rime on cold winter dawns, melted by 10:00, never when mild", () => {
    expect(dewRime(WINTER, 0.1, 8, 7.5, 1, 0)[1]).toBeGreaterThan(0.9);
    expect(dewRime(WINTER, 0.4, 10.5, 7.5, 1, 0)[1]).toBe(0);
    expect(dewRime(WINTER, 0.1, 8, 7.5, 6, 0)[1]).toBe(0);
    expect(dewRime(AUTUMN, 0.1, 8, 7.5, 1, 0)[1]).toBe(0);
  });
});
