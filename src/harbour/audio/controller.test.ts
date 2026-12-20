// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineContext } from "../engine/types";
import { TITANS } from "../fleet/titans";
import { anniversaryToday } from "../model/anniversary";
import {
  attentionFor, beamBreathPeak, beamCrossed, behindOf, burnRateOf, CONCH_GAP_SEC, conchDue, deepAttentionFor,
  frontThunderDue, momentCue, passAllowed, STALE_FOG, weatherInputs,
} from "./feed";
import { BREATH_PEAK, birdThinning, cicadaLevel, dayClock, hourStrikes, settleDb, settleRate, gustSwell } from "./ambience";
import { VOLUME_DEFAULT_STEP } from "./engine/mix";
import {
  CLOSE_AFTER_MS, getSoundController, initialLastOn, musicStateOf, SOUND_STORAGE_KEY, TRIM_AFTER_MS,
  type SoundController, type SoundMode, type SoundSnapshot,
} from "./controller";
import { directorInput } from "./music";

describe("harbour sound: weather and season inputs", () => {
  it("absent services read as fair weather with no season colour", () => {
    const i = weatherInputs(undefined, undefined, 0.35, 0);
    expect(i).toMatchObject({ storm: 0, rain: 0, snow: 0, wet: 0, wind: 0.35, spring: 0, summer: 0, autumn: 0, winter: 0, snowCover: 0 });
  });

  it("storminess is the DEWS level (continuous), or the band when no level is shown yet", () => {
    expect(weatherInputs({ state: { level: 4 } }, undefined, 0.3, 0).storm).toBe(1);
    expect(weatherInputs({ state: { level: 2.4 } }, undefined, 0.3, 0).storm).toBeCloseTo(0.6);
    expect(weatherInputs({ state: { level: null }, band: "ALERT" }, undefined, 0.3, 0).storm).toBe(0.5);
    expect(weatherInputs({ state: { level: 4 } }, undefined, 0.3, 0).gust).toBe(1);
  });

  it("precipitation type and intensity come from the weather; season weights and snow cover from the calendar", () => {
    const i = weatherInputs(
      { state: { level: 3, wind: 0.8, wetness: 0.7 }, precip: { rain: 0, snow: 0.62 } },
      { weights: [0, 0, 0.2, 0.8], snowCover: 0.9 }, 0.3, 0,
    );
    expect(i).toMatchObject({ rain: 0, snow: 0.62, wind: 0.8, wet: 0.7, autumn: 0.2, winter: 0.8, snowCover: 0.9 });
  });

  it("prefers the eased gusting windNow, and exposes dewsKnown, recovery and the precipitation gate", () => {
    const i = weatherInputs(
      { state: { level: 1.2, wind: 0.2, windNow: 0.77, recovery: { fromBand: "WARNING", atSec: 100 } }, recoveryLine: "Recovered from Warning just now", precip: { rain: 0.15, snow: 0 } },
      undefined, 0.3, 0,
    );
    expect(i).toMatchObject({ wind: 0.77, dewsKnown: true, recovery: true });
    expect(i.precipGate).toBeCloseTo(0.5, 6);
    expect(weatherInputs({ state: { level: null, wind: 0.4, recovery: null } }, undefined, 0.3, 0))
      .toMatchObject({ wind: 0.4, dewsKnown: false, recovery: false, precipGate: 0 });
    expect(weatherInputs({ state: { level: null }, band: "ALERT" }, undefined, 0.3, 0).dewsKnown).toBe(true);
    // the gate follows rain + 0.6 * snow through smoothstep(x, 0.05, 0.25)
    expect(weatherInputs({ precip: { rain: 0.05, snow: 0 } }, undefined, 0.3, 0).precipGate).toBe(0);
    expect(weatherInputs({ precip: { rain: 0.25, snow: 0 } }, undefined, 0.3, 0).precipGate).toBe(1);
    expect(weatherInputs({ precip: { rain: 0.15, snow: 0 } }, undefined, 0.3, 0).precipGate).toBeCloseTo(0.5, 6);
    expect(weatherInputs({ precip: { rain: 0, snow: 1 } }, undefined, 0.3, 0).precipGate).toBe(1);
    expect(weatherInputs({ precip: { rain: 0.15, snow: 0.5 } }, undefined, 0.3, 0).precipGate)
      .toBeGreaterThan(weatherInputs({ precip: { rain: 0.15, snow: 0 } }, undefined, 0.3, 0).precipGate!);
  });

  it("recovery follows the live 210 s recoveryLine, clearing on expiry or when a new storm rises", () => {
    const line = "Recovered from Warning just now";
    expect(weatherInputs({ state: { level: 1.5 }, recoveryLine: line }, undefined, 0.3, 0).recovery).toBe(true);
    expect(weatherInputs({ state: { level: null }, recoveryLine: line }, undefined, 0.3, 0).recovery).toBe(true);
    // a new storm (level > 1.5) silences the recovery tone even if the line has not expired yet
    expect(weatherInputs({ state: { level: 1.6 }, recoveryLine: line }, undefined, 0.3, 0).recovery).toBe(false);
    expect(weatherInputs({
      state: { level: 2, recovery: { fromBand: "WARNING", atSec: 10 } }, recoveryLine: line,
    }, undefined, 0.3, 0).recovery).toBe(false);
    // expired window (recoveryLine null) clears recovery even while state.recovery still lingers
    expect(weatherInputs({
      state: { level: 0, recovery: { fromBand: "WARNING", atSec: 10 } }, recoveryLine: null,
    }, undefined, 0.3, 0).recovery).toBe(false);
    expect(weatherInputs({ state: { level: 0 } }, undefined, 0.3, 0).recovery).toBe(false);
    // band-only levels obey the same <= 1.5 rule
    expect(weatherInputs({ state: { level: null }, band: "WATCH", recoveryLine: line }, undefined, 0.3, 0).recovery).toBe(true);
    expect(weatherInputs({ state: { level: null }, band: "ALERT", recoveryLine: line }, undefined, 0.3, 0).recovery).toBe(false);
  });
});

describe("harbour sound: summer cicadas", () => {
  it("sing only in summer afternoons, fading at the edges", () => {
    expect(cicadaLevel(1, 15)).toBe(1);
    expect(cicadaLevel(1, 8)).toBe(0);
    expect(cicadaLevel(1, 22)).toBe(0);
    expect(cicadaLevel(1, 12)).toBeGreaterThan(0);
    expect(cicadaLevel(1, 12)).toBeLessThan(1);
    expect(cicadaLevel(0, 15)).toBe(0);
    expect(cicadaLevel(0.5, 15)).toBeCloseTo(0.5);
  });

  it("thin the birdsong only while they play", () => {
    expect(birdThinning(0)).toBe(1);
    expect(birdThinning(1)).toBeLessThan(birdThinning(0.5));
    expect(birdThinning(1)).toBeGreaterThan(0);
  });
});

describe("harbour sound: the ten-minute settle", () => {
  it("attention holds for three idle minutes, then eases to zero over one", () => {
    expect(attentionFor(0)).toBe(1);
    expect(attentionFor(179)).toBe(1);
    expect(attentionFor(210)).toBeCloseTo(0.5);
    expect(attentionFor(240)).toBe(0);
    expect(attentionFor(3600)).toBe(0);
  });

  it("deep attention holds for ten idle minutes, then eases to zero over the next ten", () => {
    expect(deepAttentionFor(0)).toBe(1);
    expect(deepAttentionFor(599)).toBe(1);
    expect(deepAttentionFor(600)).toBe(1);
    expect(deepAttentionFor(900)).toBeCloseTo(0.5);
    expect(deepAttentionFor(1200)).toBe(0);
    expect(deepAttentionFor(3600)).toBe(0);
  });

  it("settled: 1.5 dB down and ~30 % sparser; the breathing never exceeds ±1.5 dB", () => {
    let lo = Infinity, hi = -Infinity;
    for (let t = 0; t < 3600; t += 1.3) { const d = settleDb(1, t, 0.7); lo = Math.min(lo, d); hi = Math.max(hi, d); }
    expect(hi).toBeLessThanOrEqual(1.5 + 1e-9);
    expect(lo).toBeGreaterThanOrEqual(-1.5 - 1e-9);
    expect(hi - lo).toBeGreaterThan(2);          // it does breathe
    for (const t of [0, 77, 400]) expect(settleDb(0, t, 0.7) - settleDb(1, t, 0.7)).toBeCloseTo(-1.5);
    expect(settleRate(1)).toBe(1);
    expect(settleRate(0)).toBeCloseTo(0.7);
  });

  it("two-tier settle: the second −1.5 dB at 10–20 min stacks to −3 dB and defaults to awake", () => {
    for (const t of [0, 77, 400]) {
      expect(settleDb(1, t, 0.7, 0)).toBeCloseTo(settleDb(1, t, 0.7, 1) - 1.5);
      expect(settleDb(0, t, 0.7, 1) - settleDb(1, t, 0.7, 1)).toBeCloseTo(-1.5);
      expect(settleDb(0, t, 0.7, 0) - settleDb(1, t, 0.7, 1)).toBeCloseTo(-3);
      expect(settleDb(1, t, 0.7)).toBe(settleDb(1, t, 0.7, 1));
      // 3–4 min: attention 0, deep 1 → −1.5 dB; 10–20+ min: both 0 → −3 dB
      expect(settleDb(0, t, 0.7, 1)).toBeCloseTo(settleDb(1, t, 0.7, 1) - 1.5);
      expect(settleDb(0, t, 0.7, 0)).toBeCloseTo(settleDb(1, t, 0.7, 1) - 3);
    }
  });
});

describe("harbour sound: front/back cue", () => {
  it("only sources behind the look are darkened, most when straight behind and far", () => {
    expect(behindOf(0, -500, 0, -1)).toBe(0);       // ahead
    expect(behindOf(500, 0, 0, -1)).toBe(0);        // beside
    expect(behindOf(0, 500, 0, -1)).toBeGreaterThan(0.9);
    expect(behindOf(0, 20, 0, -1)).toBeLessThan(0.4); // at the listener's feet: barely
  });
});

describe("harbour sound: the Burn's furnace", () => {
  it("follows the burn activity, and is silent when the reading is stale, banked or missing", () => {
    expect(burnRateOf({ burnRate: 0.6, banked: false })).toBeCloseTo(0.6);
    expect(burnRateOf({ burnRate: 0.6, banked: true })).toBe(0);
    expect(burnRateOf({ banked: false })).toBe(0);
    expect(burnRateOf(undefined)).toBe(0);
    expect(burnRateOf({ burnRate: Number.NaN })).toBe(0);
  });

  it("reads displayed levels and gates on the exposed plot map", () => {
    expect(burnRateOf({ burnRate: 0.2, levels: { mint: 0.4, burn: 0.8 }, banked: false })).toBeCloseTo(0.8);
    expect(burnRateOf({ burnRate: 0.2, levels: { mint: 0.4, burn: 0.8 }, banked: true })).toBe(0);
    const plots = (...kinds: string[]) => new Map(kinds.map((kind) => [kind, { kind }]));
    expect(burnRateOf({ burnRate: 0.8, banked: false, plots: plots("burn") })).toBeCloseTo(0.8);
    expect(burnRateOf({ levels: { mint: 0.4, burn: 0.8 }, banked: false, plots: plots("burn") })).toBeCloseTo(0.8);
    expect(burnRateOf({ burnRate: 0.8, banked: false, plots: plots("mint") })).toBe(0);
    expect(burnRateOf({ burnRate: 0.8, banked: false, plots: plots() })).toBe(0);
  });
});

describe("harbour sound: the beam's passing", () => {
  it("keeps the daytime breath at 70 percent of night, with the night ceiling unchanged", () => {
    expect(beamBreathPeak(1, true, 1, 0)).toBe(BREATH_PEAK);
    for (const reach of [0, 0.5, 1]) {
      expect(beamBreathPeak(reach, true, 0, 0)).toBeCloseTo(0.7 * beamBreathPeak(reach, true, 1, 0), 8);
    }
  });

  it("is heard once, as the sweep crosses the camera's bearing (not at the far side)", () => {
    expect(beamCrossed(-0.1, 0.05)).toBe(true);
    expect(beamCrossed(0.1, -0.05)).toBe(true);
    expect(beamCrossed(-0.3, -0.1)).toBe(false);
    expect(beamCrossed(3.1, -3.1)).toBe(false);
    expect(beamCrossed(Number.NaN, 0.1)).toBe(false);
  });

  it("follows the beam's reach, is nothing unlit, mutes under stale fog, never above its ceiling (−28 dBFS after the master)", () => {
    expect(beamBreathPeak(0.8, false, 1, 0)).toBe(0);
    expect(beamBreathPeak(0.8, true, 1, 0.5)).toBe(0);
    expect(beamBreathPeak(1, true, 1, 0)).toBeLessThanOrEqual(BREATH_PEAK);
    expect(beamBreathPeak(1, true, 1, 0) * 0.63).toBeLessThan(10 ** (-28 / 20) + 1e-9);
    expect(beamBreathPeak(0.9, true, 1, 0)).toBeGreaterThan(beamBreathPeak(0.2, true, 1, 0));
    expect(beamBreathPeak(0.9, true, 0, 0)).toBeLessThan(beamBreathPeak(0.9, true, 1, 0));
  });
});

describe("harbour sound: the day clock", () => {
  it("the dawn chorus, the noon hush and the deep night each hold their hours", () => {
    expect(dayClock(6).chorus).toBe(1);
    expect(dayClock(9).chorus).toBe(0);
    expect(dayClock(13).hush).toBe(1);
    expect(dayClock(17).hush).toBe(0);
    expect(dayClock(23.5).deep).toBe(1);
    expect(dayClock(2).deep).toBe(1);
    expect(dayClock(12).deep).toBe(0);
    expect(dayClock(19).deep).toBe(0);
  });

  it("the hour bell strikes once per hour 06–22, three times at noon, never at night, never a peal", () => {
    expect(hourStrikes(5)).toBe(0);
    expect(hourStrikes(6)).toBe(1);
    expect(hourStrikes(12)).toBe(3);
    expect(hourStrikes(16)).toBe(1);
    expect(hourStrikes(22)).toBe(1);
    expect(hourStrikes(23)).toBe(0);
    expect(hourStrikes(0)).toBe(0);
  });
});

describe("harbour sound: Wreck Cove's anniversary bell (deathDate)", () => {
  const today = new Date(2026, 3, 22, 12);   // 22 April 2026, local
  it("is the same month and day as a full death date from an earlier year", () => {
    expect(anniversaryToday("2024-04-22", today)).toBe(true);
    expect(anniversaryToday("2024-04-21", today)).toBe(false);
    expect(anniversaryToday("2024-05-22", today)).toBe(false);
    expect(anniversaryToday("2026-04-22", today)).toBe(false);   // died today: not yet an anniversary
  });
  it("a month-only date has no day, so never an anniversary", () => {
    expect(anniversaryToday("2024-04", today)).toBe(false);
    expect(anniversaryToday("", today)).toBe(false);
    expect(anniversaryToday(undefined, today)).toBe(false);
  });
});

describe("harbour sound: the shared gust field", () => {
  it("the swell follows the paw; its size is the wind strength only, never above the free-running gusts' ceiling", () => {
    for (const wind of [0, 0.3, 1]) {
      expect(gustSwell(1, wind, 0.5, 0.5)).toBeGreaterThan(gustSwell(0, wind, 0.5, 0.5));
      expect(gustSwell(0, wind, 0.5, 1)).toBeLessThanOrEqual(0.5);   // a lull is a lull in any wind
    }
    expect(gustSwell(1, 1, 0.5, 0.5) - gustSwell(0, 1, 0.5, 0.5)).toBeGreaterThan(3 * (gustSwell(1, 0, 0.5, 0.5) - gustSwell(0, 0, 0.5, 0.5)));
    expect(gustSwell(1, 1, 1, 1)).toBeLessThanOrEqual(0.35 + 0.5 + 0.6 + 0.4);
    expect(Number.isFinite(gustSwell(Number.NaN, 0.3, 0.3, 0.3))).toBe(true);
  });
});

describe("harbour sound: thunder ahead of a storm front", () => {
  it("two far rolls while a rising front that brings lightning is still upwind; none otherwise", () => {
    const f = (from: number, to: number, progress: number) => ({ from, to, progress });
    expect(frontThunderDue(null)).toBe(-1);
    expect(frontThunderDue(f(1, 3, 0))).toBe(0);
    expect(frontThunderDue(f(1, 3, 0.1))).toBe(1);
    expect(frontThunderDue(f(1, 3, 0.25))).toBe(2);
    expect(frontThunderDue(f(1, 3, 0.4))).toBe(-1);     // overhead: the local storm speaks
    expect(frontThunderDue(f(3, 1, 0.1))).toBe(-1);     // a clearing line: no thunder
    expect(frontThunderDue(f(0, 2, 0.1))).toBe(-1);     // toward Alert: no lightning in that band, no thunder
    expect(frontThunderDue(f(2.9, 3.1, 0.1))).toBe(-1); // a small move eases in place
  });
});

describe("harbour sound: event cues", () => {
  it("a staged launch rings the buoy, a staged death the cove's bell; depeg, recovery and the rest stay silent", () => {
    expect(momentCue("launch")).toBe("launch-bell");
    expect(momentCue("death")).toBe("cove-bell");
    for (const k of ["depeg", "recovery", "psi-band", "dews-band", "flow-hour", "hull-class", "grade"]) expect(momentCue(k)).toBeNull();
  });
  it("the conch: all ten live titans (D-5), at most one per three minutes, never over a staged moment or stale fog", () => {
    const live = Object.keys(TITANS);
    expect(live).toHaveLength(10);
    for (const id of live) {
      expect(conchDue(id, 1000, -Infinity, false, 0)).toBe(true);
      // zero overlap with the stale veil and its foghorn (both at fog ≥ STALE_FOG)
      expect(conchDue(id, 1000, -Infinity, false, STALE_FOG - 1e-6)).toBe(true);
      expect(conchDue(id, 1000, -Infinity, false, STALE_FOG)).toBe(false);
    }
    expect(conchDue("not-a-titan", 1000, -Infinity, false)).toBe(false);
    expect(conchDue("usdc-circle", 1000, 1000 - CONCH_GAP_SEC + 1, false)).toBe(false);
    expect(conchDue("usdc-circle", 1000, 1000 - CONCH_GAP_SEC, false)).toBe(true);
    expect(conchDue("usde-ethena", 1000, -Infinity, true)).toBe(false);
  });
});

describe("harbour sound: passing hulls", () => {
  it("at most two in any ten seconds", () => {
    const recent: number[] = [];
    let heard = 0;
    for (let t = 0; t < 60; t += 0.25) if (passAllowed(recent, t)) { recent.push(t); heard++; }
    expect(heard).toBe(12);
    const r2 = [0, 1];
    expect(passAllowed(r2, 9.9)).toBe(false);
    expect(passAllowed(r2, 10)).toBe(true);
  });
});

describe("harbour music: what the controller tells the director", () => {
  it("maps the feed's hour, seasons, weather and data truth onto the director's inputs", () => {
    const m = musicStateOf({
      hour: 18.5, night: 0.4, spring: 0.1, summer: 0.2, autumn: 0.7, winter: 0, storm: 0.3, rain: 0.2, snow: 0.1, fog: 0.1,
      attention: 0.5, deepAttention: 0.6, garden: 0.4, gardenPan: -0.2, dewsKnown: true, psiLit: true, pegCurrent: true,
      seaAvailable: true, stale: false, nextBeamAt: 42.5, calmPsi: true, reduced: true,
    });
    expect(m).toEqual({
      hour: 18.5, night: 0.4, seasons: [0.1, 0.2, 0.7, 0], storm: 0.3, rain: 0.2, snow: 0.1, fog: 0.1, attention: 0.5,
      deepAttention: 0.6, garden: 0.4, gardenPan: -0.2,
      dewsKnown: true, psiLit: true, seaAvailable: true, stale: false, nextBeamAt: 42.5, calmPsi: true, reduced: true,
    });
    expect(directorInput(m)).toMatchObject({
      hour: 18.5, seasons: [0.1, 0.2, 0.7, 0], stale: false, seaAvailable: true, nextBeamAt: 42.5, calmPsi: true,
      garden: 0.4, gardenPan: -0.2,
    });
  });

  it("forwards TRUE staleness only: fog alone or a peg reading not yet current is not a stale veil", () => {
    // the feed decides staleness (fog ≥ 0.35 or stale truth); the controller no longer re-derives it from fog or peg
    expect(musicStateOf({ stale: true }).stale).toBe(true);
    expect(musicStateOf({ fog: 0.35, pegCurrent: true }).stale).toBe(false);
    expect(musicStateOf({ fog: 0, pegCurrent: false }).stale).toBe(false);
    expect(musicStateOf({}).stale).toBe(false);
    // …but missing readings still shelter the music (as "awaiting readings"), and a beam is never invented
    expect(musicStateOf({})).toMatchObject({ dewsKnown: false, psiLit: false, seaAvailable: false, nextBeamAt: null, calmPsi: false });
    expect(musicStateOf({})).toMatchObject({ garden: 0, gardenPan: 0, deepAttention: 1 });
    expect(musicStateOf({ dewsKnown: true, psiLit: true, seaAvailable: false }).seaAvailable).toBe(false);
  });

  it("the speaker's one click opens the music, except for an active ambience-only visitor", () => {
    expect(initialLastOn("off")).toBe("harbour-music");
    expect(initialLastOn("harbour-music")).toBe("harbour-music");
    expect(initialLastOn("music")).toBe("music");
    expect(initialLastOn("ambience")).toBe("ambience");
  });
});

describe("harbour sound: the controller's Phase 3 routing (injected fakes)", () => {
  type Internals = {
    amb: unknown; music: unknown; ac: unknown; mode: string; snapshot: { mode: string; status: string };
    wireRitualHooks(): void; forwardRecovery(): void;
  };
  const made: SoundController[] = [];
  afterEach(() => { for (const c of made.splice(0)) c.dispose(); vi.useRealTimers(); });
  function rig() {
    const ctl = getSoundController({ services: new Map() } as unknown as EngineContext);
    made.push(ctl);
    const cue = { bus: "cue" };
    const amb = {
      ac: { currentTime: 3 }, cueIn: () => cue, onAnniversary: null as unknown, onBonsho: null as unknown, onLampNote: null as unknown,
      onCivicRipple: null as unknown, oneThird: vi.fn(), pause: vi.fn(), resume: vi.fn(), fadeOut: vi.fn(), trim: vi.fn(),
      dispose: vi.fn(async () => {}),
    };
    const music = {
      triggerRin: vi.fn(() => ({})), triggerBonsho: vi.fn(() => ({})), triggerOneThird: vi.fn(() => ({})),
      dispose: vi.fn(async () => {}), pause: vi.fn(), resume: vi.fn(), clock: { scale: [0, 2, 5, 7, 9] },
    };
    const ac = { state: "running", suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}), close: vi.fn(async () => {}), removeEventListener: vi.fn() };
    const c = ctl as unknown as Internals;
    c.amb = amb; c.music = music; c.ac = ac;
    return { ctl, c, amb, music, ac, cue };
  }

  it("the anniversary sounds BOTH the struck rin and its flageolet 0.6 s later, and the bonshō, dry on the cue bus", () => {
    const { c, amb, music, cue } = rig();
    c.wireRitualHooks();
    const handle = (amb.onAnniversary as (l: number, p: number, t: number) => unknown)(0.8, 0.2, 10);
    expect(handle).toBeTruthy();
    expect(music.triggerRin.mock.calls).toEqual([
      [10, undefined, 0.2, 0.8, false, cue],
      [10.6, undefined, 0.2, expect.closeTo(0.28, 9), true, cue],
    ]);
    expect((amb.onBonsho as (l: number, p: number, t: number) => unknown)(0.7, -0.1, 4)).toBeTruthy();
    expect(music.triggerBonsho).toHaveBeenCalledWith(4, -0.1, 0.7, cue);
  });

  it("a recovery One Third sounds only while the sound is playing (a recovery missed while paused never replays)", () => {
    const { c, amb, music, cue } = rig();
    c.snapshot = { mode: "music", status: "paused" };
    c.forwardRecovery();
    expect(music.triggerOneThird).not.toHaveBeenCalled();
    expect(amb.oneThird).not.toHaveBeenCalled();
    c.snapshot = { mode: "music", status: "playing" };
    c.forwardRecovery();
    expect(music.triggerOneThird).toHaveBeenCalledWith(3, cue);
  });

  it("stop() while the music is chosen still releases the music and its ritual hooks, then trims and closes", () => {
    vi.useFakeTimers();
    const { ctl, c, amb, music, ac } = rig();
    c.mode = "music";
    c.wireRitualHooks();
    expect(amb.onAnniversary).toBeTruthy();
    ctl.stop();
    expect(music.dispose).toHaveBeenCalledOnce();
    expect(c.music).toBeNull();
    expect([amb.onAnniversary, amb.onBonsho, amb.onLampNote, amb.onCivicRipple]).toEqual([null, null, null, null]);
    expect(ctl.playing).toBe(false);
    vi.advanceTimersByTime(TRIM_AFTER_MS);
    expect(amb.trim).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(CLOSE_AFTER_MS);
    expect(ac.close).toHaveBeenCalledOnce();
  });
});

describe("harbour sound: v2 storage, four modes and emergency guards", () => {
  const made: SoundController[] = [];
  const mk = () => { const c = getSoundController({ services: new Map() } as unknown as EngineContext); made.push(c); return c; };
  afterEach(() => { for (const c of made.splice(0)) c.dispose(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("defaults a fresh visitor to off with the harbour and music ready and full default preferences", () => {
    const ctl = mk();
    expect(ctl.mode).toBe("off");
    expect(ctl.snapshot.volume).toBe(VOLUME_DEFAULT_STEP);
    expect(ctl.snapshot).toEqual({ mode: "off", status: "off", volume: 10, balance: "balanced", output: "speakers", soften: false, musicCues: false });
    expect(initialLastOn(ctl.mode)).toBe("harbour-music");
  });

  it.each([
    ["on", "on", "harbour-music"],
    ["on", "off", "ambience"],
    ["on", null, "ambience"],
    ["off", "on", "off"],
    ["off", "off", "off"],
    [null, null, "off"],
  ] as const)("migrates legacy harbour.sound=%s / harbour.music=%s to %s losslessly", (sound, music, expected) => {
    if (sound) localStorage.setItem("harbour.sound", sound);
    if (music) localStorage.setItem("harbour.music", music);
    const ctl = mk();
    expect(ctl.mode).toBe(expected);
    expect(ctl.snapshot).toMatchObject({ mode: expected, volume: 10, balance: "balanced", output: "speakers", soften: false, musicCues: false });
  });

  it("parses, clamps and validates harbour.sound.v2, falling back to defaults on malformed JSON", () => {
    localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify({ v: 2, mode: "music", volume: 99, balance: "sea", output: "mono", soften: true, musicCues: true }));
    let ctl = mk();
    expect(ctl.snapshot).toEqual({ mode: "music", status: "paused", volume: 10, balance: "sea", output: "mono", soften: true, musicCues: true });
    localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify({ v: 2, mode: "bogus", volume: -4.7, balance: "left", output: "tv", soften: "yes", musicCues: 0 }));
    ctl = mk();
    expect(ctl.snapshot).toEqual({ mode: "off", status: "off", volume: 0, balance: "balanced", output: "speakers", soften: false, musicCues: false });
    localStorage.setItem(SOUND_STORAGE_KEY, "{not json");
    localStorage.setItem("harbour.sound", "on");
    ctl = mk();
    expect(ctl.snapshot.volume).toBe(VOLUME_DEFAULT_STEP);
    expect(ctl.snapshot).toEqual({ mode: "off", status: "off", volume: 10, balance: "balanced", output: "speakers", soften: false, musicCues: false });
  });

  it("persists every setting to v2, notifies subscribers and keeps legacy keys in sync", () => {
    const ctl = mk(), changed = vi.fn();
    ctl.subscribe(changed);
    ctl.setMode("music");
    ctl.setVolume(4); ctl.setBalance("sea"); ctl.setOutput("headphones"); ctl.setSoften(true); ctl.setMusicCues(true);
    expect(changed).toHaveBeenCalledTimes(6);
    expect(JSON.parse(localStorage.getItem(SOUND_STORAGE_KEY)!)).toEqual({
      v: 2, mode: "music", volume: 4, balance: "sea", output: "headphones", soften: true, musicCues: true,
    });
    expect(ctl.snapshot).toMatchObject({ volume: 4, balance: "sea", output: "headphones", soften: true, musicCues: true });
    expect([localStorage.getItem("harbour.sound"), localStorage.getItem("harbour.music")]).toEqual(["on", "on"]);
    ctl.setMode("ambience");
    expect([localStorage.getItem("harbour.sound"), localStorage.getItem("harbour.music")]).toEqual(["on", "off"]);
    ctl.setMode("harbour-music");
    expect([localStorage.getItem("harbour.sound"), localStorage.getItem("harbour.music")]).toEqual(["on", "on"]);
    ctl.setMode("off");
    expect([localStorage.getItem("harbour.sound"), localStorage.getItem("harbour.music")]).toEqual(["off", "off"]);
  });

  type Rig = {
    amb: Record<string, unknown> | null; music: unknown; ac: unknown; mode: SoundMode; snapshot: SoundSnapshot;
    musicFailed: boolean;
    applyPrefs(): void;
    reconcile(): void;
  };
  function modeRig() {
    vi.useFakeTimers();
    const ctl = mk();
    const amb = {
      ac: { currentTime: 1 }, cueIn: () => ({}), onAnniversary: null, onBonsho: null, onLampNote: null, onCivicRipple: null,
      setVolumeStep: vi.fn(), setBalance: vi.fn(), setOutputMode: vi.fn(), setSoftenSudden: vi.fn(), setModeGates: vi.fn(),
      fadeIn: vi.fn(), fadeOut: vi.fn(), pause: vi.fn(), resume: vi.fn(), trim: vi.fn(), dispose: vi.fn(async () => {}),
      cue: vi.fn(), panelCue: vi.fn(), hover: vi.fn(), selectShip: vi.fn(), musicIn: () => ({}), setPhraseActive: vi.fn(),
      engine: { voices: {} },
    };
    const music = {
      musicOut: { disconnect: vi.fn() },
      dispose: vi.fn(async () => {}), pause: vi.fn(), resume: vi.fn(), clock: { scale: [0, 2, 5, 7, 9] }, finalRel: 0,
      triggerRin: vi.fn(() => ({})), triggerBonsho: vi.fn(() => ({})), triggerOneThird: vi.fn(() => ({})), triggerLampNote: vi.fn(),
      triggerCivicRipple: vi.fn(), set: vi.fn(),
    };
    const ac = {
      state: "running", currentTime: 1, resume: vi.fn(async () => {}), suspend: vi.fn(async () => {}),
      close: vi.fn(async () => {}), removeEventListener: vi.fn(), addEventListener: vi.fn(),
    };
    const c = ctl as unknown as Rig;
    c.amb = amb; c.ac = ac;
    return { ctl, c, amb, music, ac };
  }

  it("applies stored preferences and each mode's gate plan to the loaded ambience", () => {
    const { ctl, c, amb, music } = modeRig();
    c.music = music;
    ctl.setMode("harbour-music");
    expect(amb.setVolumeStep).toHaveBeenLastCalledWith(10);
    expect(amb.setBalance).toHaveBeenLastCalledWith("balanced");
    expect(amb.setOutputMode).toHaveBeenLastCalledWith("speakers");
    expect(amb.setSoftenSudden).toHaveBeenLastCalledWith(false);
    expect(amb.setModeGates).toHaveBeenLastCalledWith({ ambience: true, music: true, cue: true });
    ctl.setMusicCues(true);
    ctl.setMode("music");
    expect(amb.setModeGates).toHaveBeenLastCalledWith({ ambience: false, music: true, cue: true });
    ctl.setMusicCues(false);
    expect(amb.setModeGates).toHaveBeenLastCalledWith({ ambience: false, music: true, cue: false });
    ctl.setVolume(3); ctl.setBalance("sea"); ctl.setOutput("mono"); ctl.setSoften(true);
    expect(amb.setVolumeStep).toHaveBeenLastCalledWith(3);
    expect(amb.setBalance).toHaveBeenLastCalledWith("sea");
    expect(amb.setOutputMode).toHaveBeenLastCalledWith("mono");
    expect(amb.setSoftenSudden).toHaveBeenLastCalledWith(true);
    ctl.setMode("ambience");
    expect(amb.setModeGates).toHaveBeenLastCalledWith({ ambience: true, music: false, cue: true });
    expect(music.dispose).toHaveBeenCalledOnce();
    expect(c.music).toBeNull();
    // Non-default stored v2 record is restored verbatim and applied on boot/reconcile.
    localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify({ v: 2, volume: 4, balance: "sea", output: "mono", soften: true, mode: "music", musicCues: false }));
    const saved = modeRig();
    saved.c.applyPrefs();
    saved.c.reconcile();
    expect(saved.ctl.snapshot).toMatchObject({ mode: "music", volume: 4, balance: "sea", output: "mono", soften: true, musicCues: false });
    expect(saved.amb.setVolumeStep).toHaveBeenCalledWith(4);
    expect(saved.amb.setBalance).toHaveBeenCalledWith("sea");
    expect(saved.amb.setOutputMode).toHaveBeenCalledWith("mono");
    expect(saved.amb.setSoftenSudden).toHaveBeenCalledWith(true);
    expect(saved.amb.setModeGates).toHaveBeenLastCalledWith({ ambience: false, music: true, cue: false });
  });

  it.each(["music", "harbour-music"] as const)("requests %s before the feeder resolves and tolerates a missing score", async (mode) => {
    const { ctl, c, amb } = modeRig();
    c.amb = null;
    let release = () => {};
    const ready = new Promise<void>((resolve) => { release = resolve; });
    const requested = vi.fn();
    vi.doMock("./ambience", () => ({ Ambience: class { constructor() { Object.assign(this, amb); } } }));
    vi.doMock("./feed", async () => {
      await ready;
      return { Feeder: class { feed = vi.fn(); dispose = vi.fn(); } };
    });
    vi.doMock("./music", () => { requested(); throw new Error("offline"); });
    try {
      ctl.setMode(mode);
      await vi.waitFor(() => expect(requested).toHaveBeenCalledOnce());
      expect(c.amb).toBeNull();
      expect(ctl.snapshot).toMatchObject({ status: "starting", musicLoading: true });
      release();
      await vi.dynamicImportSettled();
      expect(ctl.snapshot).toMatchObject({ mode, status: "playing", musicFailed: true });
      expect(ctl.snapshot.musicLoading).toBeFalsy();
      expect(amb.resume).toHaveBeenCalled();
    } finally {
      release();
      vi.doUnmock("./ambience");
      vi.doUnmock("./feed");
      vi.doUnmock("./music");
    }
  });

  it.each(["off", "ambience"] as const)("cuts the retiring score before reopening the gate from %s", async (mode) => {
    const { ctl, c, amb, music } = modeRig();
    c.music = music;
    music.dispose.mockImplementation(() => new Promise<void>((resolve) => setTimeout(resolve, 900)));
    const Music = vi.fn(class {
      pause = vi.fn(); resume = vi.fn(); dispose = vi.fn(async () => {});
    });
    vi.doMock("./music", () => ({ Music, daySeed: () => 1 }));
    try {
      ctl.setMode("harbour-music");
      ctl.setMode(mode);
      expect(music.dispose).toHaveBeenCalledExactlyOnceWith(true);
      vi.advanceTimersByTime(80);
      amb.setModeGates.mockClear();
      ctl.setMode("music");
      expect(music.musicOut.disconnect).toHaveBeenCalledBefore(amb.setModeGates);
      expect(ctl.snapshot).toMatchObject({ status: "starting", musicLoading: true });
      await vi.dynamicImportSettled();
      expect(Music).toHaveBeenCalledOnce();
      expect(music.musicOut.disconnect.mock.invocationCallOrder[0]).toBeLessThan(Music.mock.invocationCallOrder[0]!);
      expect(ctl.snapshot.status).toBe("playing");
      expect(ctl.snapshot.musicLoading).toBeFalsy();
      await vi.advanceTimersByTimeAsync(900);
      expect(ctl.playing).toBe(true);
    } finally {
      vi.doUnmock("./music");
    }
  });

  it("ignores a graph resolved after a soft stop that preserves the selected mode", async () => {
    const { ctl, c } = modeRig();
    c.amb = null;
    const Ambience = vi.fn(class {});
    vi.doMock("./ambience", () => ({ Ambience }));
    try {
      ctl.setMode("ambience");
      ctl.stop();
      await vi.dynamicImportSettled();
      expect(Ambience).not.toHaveBeenCalled();
      expect(ctl.snapshot).toMatchObject({ mode: "ambience", status: "paused" });
    } finally {
      vi.doUnmock("./ambience");
    }
  });

  it("ignores a late music failure after stop even when the mode is still music", async () => {
    const { ctl } = modeRig();
    vi.doMock("./music", () => { throw new Error("late failure"); });
    try {
      ctl.setMode("music");
      ctl.stop();
      await vi.dynamicImportSettled();
      expect(ctl.snapshot.musicFailed).toBeFalsy();
      expect(ctl.snapshot.musicLoading).toBeFalsy();
    } finally {
      vi.doUnmock("./music");
    }
  });

  it("re-arms the next gesture on WebKit interruption without an automatic resume", () => {
    const { ctl, c, ac } = modeRig();
    ctl.setMode("ambience");
    ac.state = "interrupted";
    c.reconcile();
    expect(ctl.snapshot.status).toBe("paused");
    expect(ac.resume).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pointerdown"));
    expect(ac.resume).toHaveBeenCalledTimes(2);
  });

  it("emergency-mutes while playing even when only the music failed", async () => {
    // the music's lazy chunk fails to load: the controller's own catch raises musicFailed
    vi.doMock("./music", () => { throw new Error("music chunk failed"); });
    try {
      const { ctl, c } = modeRig();
      ctl.setMode("music");
      await vi.dynamicImportSettled();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(c.musicFailed).toBe(true);
      expect(ctl.snapshot).toMatchObject({ mode: "music", status: "playing", musicFailed: true });
      await emergencyMute(ctl);
    } finally {
      vi.doUnmock("./music");
    }
  });
  async function emergencyMute(ctl: SoundController) {
    const setMode = vi.spyOn(ctl, "setMode"), retry = vi.spyOn(ctl, "retry");
    ctl.toggle();
    expect(setMode).toHaveBeenCalledExactlyOnceWith("off");
    expect(retry).not.toHaveBeenCalled();
    expect(ctl.mode).toBe("off");
    expect(ctl.snapshot.status).toBe("off");
  }

  it("the M shortcut turns sound off when unavailable or paused", () => {
    const { ctl, c } = modeRig();
    ctl.setMode("ambience");
    c.snapshot = { ...ctl.snapshot, status: "paused" };
    ctl.toggle();
    expect(ctl.mode).toBe("off");
    expect(ctl.snapshot.status).toBe("off");
    const broken = mk();
    broken.setMode("music");
    expect(broken.snapshot.status).toBe("unavailable");
    broken.toggle();
    expect(broken.mode).toBe("off");
    expect(broken.snapshot.status).toBe("off");
  });

  it("arm() ignores the arrival reveal and the m / M / Escape / Tab keys", () => {
    localStorage.setItem("harbour.sound", "on");
    const ctl = mk(), retry = vi.spyOn(ctl, "retry").mockImplementation(() => {});
    const arrival = document.createElement("div");
    arrival.className = "pv-arrival";
    document.body.append(arrival);
    document.documentElement.removeAttribute("data-pv-live");
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(retry).not.toHaveBeenCalled();
    arrival.remove();
    document.documentElement.setAttribute("data-pv-live", "");
    for (const key of ["m", "M", "Escape", "Tab"]) window.dispatchEvent(new KeyboardEvent("keydown", { key }));
    expect(retry).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(retry).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pointerdown"));
    expect(retry).toHaveBeenCalledTimes(2);
  });
  describe("arm() leaves the explicit sound controls to their own handlers", () => {
    const armed = () => {
      localStorage.setItem("harbour.sound", "on");
      document.documentElement.setAttribute("data-pv-live", "");
      const ctl = mk(), retry = vi.spyOn(ctl, "retry").mockImplementation(() => {});
      return { ctl, retry };
    };
    const fire = (target: EventTarget, type: string) => {
      const ev = type === "keydown" ? new KeyboardEvent(type, { key: "Enter", bubbles: true })
        : type === "click" ? new MouseEvent(type, { bubbles: true }) : new Event(type, { bubbles: true });
      target.dispatchEvent(ev);
    };
    afterEach(() => { document.body.replaceChildren(); });

    it.each([".hb-sound-wrap", ".hb-sound-pill"])("ignores every armed event inside %s, nested SVG and text included", (sel) => {
      const { retry } = armed();
      const wrap = document.createElement("div");
      wrap.className = sel.slice(1);
      const button = document.createElement("button");
      button.textContent = "Sound";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      svg.append(path); button.append(svg); wrap.append(button); document.body.append(wrap);
      for (const target of [wrap, button, svg, path, button.firstChild!]) {
        for (const type of ["pointerdown", "pointerup", "click", "keydown"]) fire(target, type);
      }
      expect(retry).not.toHaveBeenCalled();
      // the rest of the page still arms the sound
      const outside = document.createElement("div");
      document.body.append(outside);
      fire(outside, "click");
      expect(retry).toHaveBeenCalledOnce();
    });

    it("a press started on the controls and released outside does not retry; the next outside press does", () => {
      const { retry } = armed();
      const wrap = document.createElement("div");
      wrap.className = "hb-sound-wrap";
      const outside = document.createElement("div");
      document.body.append(wrap, outside);
      fire(wrap, "pointerdown");
      fire(outside, "pointerup");
      expect(retry).not.toHaveBeenCalled();
      fire(outside, "pointerdown");
      expect(retry).toHaveBeenCalledOnce();
      fire(outside, "pointerup");
      expect(retry).toHaveBeenCalledTimes(2);
    });
  });
});

describe("harbour sound: P1-C controller hooks (formant, By ear, Music-only cue gate)", () => {
  type Hooked = {
    amb: Record<string, unknown> | null; music: unknown; ac: unknown; mode: SoundMode; feeder: unknown; snapshot: SoundSnapshot;
    prefs: { musicCues: boolean }; feed(): void; emit(): void; wireRitualHooks(): void;
  };
  const made: SoundController[] = [];
  afterEach(() => { for (const c of made.splice(0)) c.dispose(); });
  function hooked(mode: SoundMode = "harbour-music") {
    const ctl = getSoundController({ services: new Map() } as unknown as EngineContext);
    made.push(ctl);
    const c = ctl as unknown as Hooked;
    const amb = {
      ac: { currentTime: 5 }, cueIn: () => ({}), setMusicFormantHz: vi.fn(), audition: vi.fn(() => true),
      onAnniversary: null as unknown, onBonsho: null as unknown, onLampNote: null as unknown, onCivicRipple: null as unknown,
      dispose: vi.fn(async () => {}), pause: vi.fn(), trim: vi.fn(), fadeOut: vi.fn(),
    };
    const director = { tonicAt: vi.fn(() => 2) };
    const music = {
      director, set: vi.fn(), dispose: vi.fn(async () => {}), pause: vi.fn(), triggerRin: vi.fn(), triggerBonsho: vi.fn(),
      triggerLampNote: vi.fn(), triggerCivicRipple: vi.fn(),
    };
    const feeder = { feed: vi.fn(() => ({})), dispose: vi.fn(), cues: { surf: { status: "sounding", ageSec: 30 } } as Record<string, { status: string; ageSec: number | null }> };
    c.amb = amb; c.music = music; c.feeder = feeder; c.mode = mode;
    c.ac = { state: "running", currentTime: 5, suspend: vi.fn(async () => {}), resume: vi.fn(async () => {}), close: vi.fn(async () => {}), removeEventListener: vi.fn() };
    return { ctl, c, amb, director, music, feeder };
  }

  it("sings the Matsukaze formant in the music's live tonic, folded into 900–1800 Hz, and clears it without music", () => {
    const { c, amb, director } = hooked();
    c.feed();
    expect(amb.setMusicFormantHz).toHaveBeenLastCalledWith(expect.closeTo(1174.66, 6));
    c.feed();
    expect(amb.setMusicFormantHz).toHaveBeenCalledTimes(1);
    director.tonicAt.mockReturnValue(9);
    c.feed();
    expect(amb.setMusicFormantHz).toHaveBeenLastCalledWith(expect.closeTo(1760, 0));
    director.tonicAt.mockReturnValue(1);
    c.feed();
    const hz = amb.setMusicFormantHz.mock.calls.at(-1)![0] as number;
    expect(hz).toBeGreaterThanOrEqual(900);
    expect(hz).toBeLessThan(1800);
    expect(hz).toBeCloseTo(1174.66 * 2 ** (11 / 12) / 2, 3);
    c.mode = "ambience";
    c.feed();
    expect(amb.setMusicFormantHz).toHaveBeenLastCalledWith(Number.NaN);
  });

  it("publishes the live field guide while playing, and auditions only then", () => {
    const { ctl, c, amb, feeder } = hooked();
    c.emit();
    expect(ctl.snapshot.status).toBe("playing");
    c.feed();
    expect(ctl.snapshot.activeCues?.surf).toEqual({ status: "sounding", ageSec: 30 });
    const before = ctl.snapshot;
    c.feed();
    expect(ctl.snapshot).toBe(before);
    feeder.cues = { surf: { status: "silent-stale", ageSec: 900 } };
    c.feed();
    expect(ctl.snapshot.activeCues?.surf?.status).toBe("silent-stale");
    ctl.previewCue?.("surf");
    expect(amb.audition).toHaveBeenCalledWith("surf");
    // muted volume (step 0) reports muted cues and rejects previews
    ctl.setVolume(0);
    expect(ctl.snapshot.activeCues?.surf?.status).toBe("muted");
    ctl.previewCue?.("surf");
    expect(amb.audition).toHaveBeenCalledOnce();
    // Music only mode without harbour cues mutes ambience and cue buses
    ctl.setVolume(10);
    c.mode = "music";
    c.prefs.musicCues = false;
    feeder.cues = { wind: { status: "sounding", ageSec: 10 }, mint: { status: "sounding", ageSec: 10 }, kento: { status: "sounding", ageSec: 10 } };
    c.emit();
    expect(ctl.snapshot.activeCues?.wind?.status).toBe("muted");
    expect(ctl.snapshot.activeCues?.mint?.status).toBe("muted");
    expect(ctl.snapshot.activeCues?.kento?.status).toBe("sounding");
    c.mode = "off";
    c.emit();
    expect(ctl.snapshot.activeCues).toBeUndefined();
    ctl.previewCue?.("surf");
    expect(amb.audition).toHaveBeenCalledOnce();
  });

  it("Music only sounds the lamp and civic notes only with harbour cues chosen", () => {
    const { c, amb, music } = hooked("music");
    c.wireRitualHooks();
    c.prefs.musicCues = false;
    (amb.onLampNote as (f: number, p: number, v: number, t: number) => void)(440, 0, 0.5, 6);
    (amb.onCivicRipple as (k: string, p: number, l: number, t: number) => void)("mint", 0, 0.5, 6);
    expect(music.triggerLampNote).not.toHaveBeenCalled();
    expect(music.triggerCivicRipple).not.toHaveBeenCalled();
    c.prefs.musicCues = true;
    (amb.onLampNote as (f: number, p: number, v: number, t: number) => void)(440, 0, 0.5, 6);
    expect(music.triggerLampNote).toHaveBeenCalledOnce();
    c.prefs.musicCues = false;
    c.mode = "harbour-music";
    (amb.onCivicRipple as (k: string, p: number, l: number, t: number) => void)("mint", 0, 0.5, 6);
    expect(music.triggerCivicRipple).toHaveBeenCalledOnce();
  });
});
