import { afterEach, describe, expect, it, vi } from "vitest";
import { performScore, SOUNDING_SECONDS, soundingScore, type SoundingDelta } from "./sounding-stone";
import { memorialScore, memorialStrata, MAX_ECHOES, performMemorial } from "./unplayed-names";

const AT = Date.UTC(2026, 10, 8, 12);
const delta = (patch: Partial<SoundingDelta> = {}): SoundingDelta => ({
  previousAtMs: AT - 86400e3, currentAtMs: AT, psi: { from: 60, to: 62 }, supply: { from: 100e9, to: 101e9, count: 40 }, shoals: { entered: ["USDX"], left: [] }, ...patch,
});

/** A minimal Web Audio double that records every scheduled oscillator. */
function fakeContext() {
  const oscillators: Array<{ freq: number; start: number; stop: number[] }> = [];
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() });
  const node = () => ({ connect: vi.fn((n: unknown) => n), disconnect: vi.fn() });
  const ctx = {
    currentTime: 1, destination: node(),
    createGain: () => ({ ...node(), gain: param() }),
    createOscillator: () => {
      const rec = { freq: 0, start: 0, stop: [] as number[] };
      oscillators.push(rec);
      return { ...node(), type: "sine", detune: param(), frequency: { set value(v: number) { rec.freq = v; }, get value() { return rec.freq; } },
        start: (t: number) => { rec.start = t; }, stop: (t: number) => { rec.stop.push(t); } };
    },
  };
  return { ctx: ctx as unknown as AudioContext, oscillators };
}

afterEach(() => { vi.useRealTimers(); });

describe("the Sounding Stone", () => {
  it("is twelve seconds, deterministic, and voices each verified change with its caption at the same moment", () => {
    const score = soundingScore(delta());
    expect(score).toEqual(soundingScore(delta()));
    expect(score.duration).toBe(SOUNDING_SECONDS);
    expect(Math.max(...score.events.map((e) => e.at + e.dur))).toBeLessThanOrEqual(SOUNDING_SECONDS);
    const psi = score.events.filter((e) => e.at >= 2 && e.at < 4);
    expect(psi[1].freq / psi[0].freq).toBeCloseTo(1.5); // a rising fifth
    expect(score.captions.map((c) => c.text)).toEqual([
      "Since your reading at 2026-11-07 12:00 UTC, compared with 2026-11-08 12:00 UTC.",
      "PSI rose from 60.0 to 62.0: a rising fifth.",
      "Supply across 40 comparable coins rose from $100.00B to $101.00B.",
      "1 off peg now and on peg in your saved reading (USDX): a low stone chime each.",
      "End of the sounding.",
    ]);
    expect(score.events.filter((e) => e.voice === "stone")).toHaveLength(1);
    const falling = soundingScore(delta({ psi: { from: 62, to: 60 } })).events.filter((e) => e.at >= 2 && e.at < 4);
    expect(falling[1].freq / falling[0].freq).toBeCloseTo(2 / 3);
  });

  it("keeps quiet stillness, never calm, when the comparison is missing or unchanged", () => {
    const none = soundingScore(delta({ previousAtMs: null }));
    expect(none.events).toHaveLength(1);
    expect(none.events[0].voice).toBe("breath");
    expect(none.captions[0].text).toContain("Stillness here is not calm");
    const gaps = soundingScore(delta({ psi: null, supply: null, shoals: null }));
    expect(gaps.events.some((e) => e.voice === "string" || e.voice === "stone")).toBe(false);
    expect(gaps.captions.map((c) => c.text).slice(1, 4)).toEqual(["PSI comparison unavailable: silence, not calm.", "Supply comparison unavailable: silence, not calm.", "Shoals comparison unavailable: no chime."]);
    const held = soundingScore(delta({ psi: { from: 60, to: 60 }, shoals: { entered: [], left: [] } }));
    const unison = held.events.filter((e) => e.at >= 2 && e.at < 4);
    expect(unison[0].freq).toBe(unison[1].freq);
    expect(held.events.some((e) => e.voice === "stone")).toBe(false);
    // Coverage gap on the Shoals must scope the no-change caption to comparable coins and disclose unmatched rows.
    const gapped = soundingScore(delta({ shoals: { entered: [], left: [], comparable: 1, unmatchedPrev: 1, unmatchedCur: 0 } }));
    expect(gapped.captions[3].text).toContain("1 comparable coin");
    expect(gapped.captions[3].text).toContain("1 uncompared");
    expect(gapped.captions[3].text).not.toBe("Same coins on the Shoals: no stone chime.");
  });

  it("schedules every voice on the gestured context, captions on time, and stops cleanly on demand", async () => {
    vi.useFakeTimers();
    const { ctx, oscillators } = fakeContext(), captions: string[] = [];
    const score = soundingScore(delta());
    const perf = performScore(ctx, score, (t) => captions.push(t));
    expect(oscillators.length).toBe(score.events.reduce((n, e) => n + (e.voice === "breath" ? 2 : 3), 0));
    expect(Math.min(...oscillators.map((o) => o.start))).toBeCloseTo(1.05);
    vi.advanceTimersByTime(2000);
    expect(captions).toHaveLength(2);
    perf.stop(); perf.stop();
    vi.advanceTimersByTime(200);
    await perf.done;
    expect(oscillators.every((o) => o.stop.at(-1) === 1.13)).toBe(true);
    vi.advanceTimersByTime(20000);
    expect(captions).toHaveLength(2);
  });
});

describe("the Unplayed Names", () => {
  const wrecks = [
    { symbol: "UST", peakMcap: 18.7e9 }, { symbol: "USDN", peakMcap: 1.1e9 }, { symbol: "HUSD", peakMcap: 6e8 },
    { symbol: "ESD", peakMcap: 4e7 }, { symbol: "TINY", peakMcap: 2e6 }, { symbol: "LOST", peakMcap: null }, { symbol: "ZERO", peakMcap: 0 },
  ];
  it("strikes one bronze bowl per recorded-peak stratum, largest first, and never invents an unrecorded peak", () => {
    expect(memorialStrata(wrecks).map((s) => [s.id, s.coins.map((c) => c.symbol)])).toEqual([
      ["1b", ["UST", "USDN"]], ["100m", ["HUSD"]], ["10m", ["ESD"]], ["under", ["TINY"]], ["none", ["LOST", "ZERO"]],
    ]);
    const score = memorialScore(wrecks, false);
    expect(score).toEqual(memorialScore(wrecks, false));
    const firsts = score.strikes.filter((s, i, all) => i === 0 || s.at - all[i - 1].at >= 2);
    expect(firsts.map((s) => s.freq)).toEqual([196, 233.08, 261.63, 293.66, 220]);
    expect(score.strikes.filter((s) => s.muted).every((s) => s.gain < 0.25)).toBe(true);
    expect(score.captions.map((c) => c.text)).toEqual([
      "7 stablecoins rest in Wreck Cove. One bronze bowl for each stratum of their recorded peak.",
      "2 coins with a recorded peak of $1B or more: UST, USDN.",
      "1 coin with a recorded peak from $100M to under $1B: HUSD.",
      "1 coin with a recorded peak from $10M to under $100M: ESD.",
      "1 coin with a recorded peak under $10M: TINY.",
      "2 coins with no recorded peak: LOST, ZERO.",
      "End of the memorial.",
    ]);
    expect(score.captions.join(" ")).not.toMatch(/\d{4}-\d{2}/); // no dates are voiced or invented
  });

  it("caps the echoes, and keeps a slower cadence with no echoes under reduced motion", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ symbol: `C${i}`, peakMcap: 2e9 }));
    expect(memorialScore(many, false).strikes).toHaveLength(MAX_ECHOES);
    const calm = memorialScore(wrecks, true);
    expect(calm.strikes).toHaveLength(5);
    expect(calm.strikes[1].at - calm.strikes[0].at).toBe(7);
    expect(memorialScore([], false).captions[0].text).toBe("No wreck is recorded: the bowls stay silent.");
  });

  it("performs on the gestured context and releases every node on Stop", async () => {
    vi.useFakeTimers();
    const { ctx, oscillators } = fakeContext(), captions: string[] = [];
    const perf = performMemorial(ctx, memorialScore(wrecks, true), (t) => captions.push(t));
    vi.advanceTimersByTime(2100);
    expect(captions).toHaveLength(2);
    perf.stop();
    vi.advanceTimersByTime(200);
    await perf.done;
    expect(oscillators.every((o) => o.stop.at(-1)! <= 1.16 + 1e-9)).toBe(true);
  });
});
