import { describe, expect, it, vi } from "vitest";
import { sameSamples } from "./__fixtures__/pcm";
import { BANK_LAZY, BANK_REFRESH, CLIP_BANK_BUDGET_BYTES, CLIP_BANK_FLOOR_BYTES, ClipBank, clipBankBudgetFor, MUSIC_PCM_RESERVE_BYTES } from "./bank";
import { DROPLET_RATE, DROPLET_SEC } from "./beds/audio-beds";
import { CLIP_KINDS, CLIP_MONO, CLIP_RATE, SYNTHS, makeRng, renderNow, type ClipKind } from "./dsp";
import { HarbourAir } from "./engine/harbour-air";
import { PCM_BUDGET_BYTES, UI_GRAIN_BYTES } from "./engine/mix";
import { NOISE_POOL_BYTES } from "./engine/noise-pool";
import { MUSIC_PCM_BUDGET_BYTES, MUSIC_PINK_BYTES } from "./music";
import { silkBankBytes } from "./synth/silk-pluck";
import { struckBronzeBankBytes } from "./synth/struck-bronze";
import { waterHarpBankBytes } from "./synth/water-harp";
import { woodMarimbaBankBytes } from "./synth/wood-marimba";

const MiB = 1024 * 1024;

/** Just enough of a BaseAudioContext for the bank (and the Air): buffers that keep their channels. */
function fakeContext(sampleRate = 48000): BaseAudioContext {
  const node = () => ({ gain: { value: 1 }, frequency: { value: 0 }, Q: { value: 0 }, connect: (n: unknown) => n, disconnect() {} });
  return {
    currentTime: 0,
    sampleRate,
    createBuffer(channels: number, length: number, sr: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        length, sampleRate: sr, numberOfChannels: channels, duration: length / sr,
        copyToChannel(src: Float32Array, ch: number, offset = 0) { data[ch]!.set(src, offset); },
        getChannelData(ch: number) { return data[ch]!; },
      };
    },
    createGain: node,
    createBiquadFilter: node,
    createConvolver: () => ({ ...node(), channelCount: 2, channelCountMode: "max", normalize: true, buffer: null }),
  } as unknown as BaseAudioContext;
}

describe("harbour sound: the clip bank's PCM diet", () => {
  it("holds the eager kinds before any lazy kind is asked for, every clip finite and below full scale", () => {
    const bank = new ClipBank(fakeContext(), 12345);
    bank.buildAll();
    expect(bank.bytes).toBeLessThanOrEqual(3.5 * MiB);
    expect(bank.bytes).toBeGreaterThan(1.5 * MiB);
    for (const kind of CLIP_KINDS.filter((k) => !BANK_LAZY.has(k))) {
      const b = bank.pick(kind, () => 0.5)!;
      expect(b).toBeTruthy();
      expect(b.sampleRate).toBe(CLIP_RATE[kind]);
      expect(b.numberOfChannels).toBe(CLIP_MONO.has(kind) ? 1 : 2);
      for (let c = 0; c < b.numberOfChannels; c++) {
        let peak = 0, finite = true;
        for (const v of b.getChannelData(c)) {
          if (!Number.isFinite(v)) finite = false;
          peak = Math.max(peak, Math.abs(v));
        }
        expect(finite, `${kind}[${c}]`).toBe(true);
        expect(peak, `${kind}[${c}]`).toBeLessThan(1);
      }
    }
    for (const kind of CLIP_KINDS.filter((k) => BANK_LAZY.has(k))) expect(bank.pick(kind, () => 0)).toBeNull();
  });

  it("keeps crackle in rotation and synthesises the six retired foley variants only on demand", () => {
    const bank = new ClipBank(fakeContext(), 7);
    bank.buildAll();
    expect(BANK_REFRESH).toContain("crackle");
    for (const kind of ["unroll", "latch", "flick"] as const) {
      expect(BANK_REFRESH).not.toContain(kind);
      expect(bank.ready(kind)).toBe(false);
      expect(bank.want(kind)).toBe(true);
      bank.buildAll();
      const first = bank.pick(kind, () => 0);
      expect(first).toBeTruthy();
      expect(bank.pick(kind, () => 0)).not.toBe(first);
    }
  });

  it("replaces the shifted buffer after same-kind eviction instead of holding 200 B under a 120 B cap", () => {
    const ac = fakeContext();
    const bank = new ClipBank(ac, 7, { budgetBytes: 120 });
    const put = (kind: ClipKind, slot: number, bytes: number) =>
      bank["store"](kind, slot, ac.createBuffer(1, bytes / 4, ac.sampleRate));
    put("lap", 0, 40);
    put("lap", 1, 80);
    put("lap", 1, 120);
    expect(bank.evictions).toBe(1);
    expect(bank.bytes).toBe(120);
    const kept = bank.pick("lap", () => 0);
    expect(kept?.length).toBe(30);
    put("lap", 0, 124);
    put("shore", 0, 4);
    expect(bank.pick("lap", () => 0)).toBe(kept);
    expect(bank.ready("shore")).toBe(false);
    expect(bank.bytes).toBe(120);
  });

  it("keeps every warmed kind ≤ 5.5 MiB, and the engine's whole PCM (Air + noise + clips + music) ≤ 12 MiB", () => {
    const bank = new ClipBank(fakeContext(), 12345);
    for (const kind of CLIP_KINDS) bank.want(kind);
    bank.buildAll();
    for (const kind of CLIP_KINDS) expect(bank.pick(kind, () => 0)).toBeTruthy();
    expect(bank.bytes).toBeLessThanOrEqual(CLIP_BANK_BUDGET_BYTES);
    expect(CLIP_BANK_BUDGET_BYTES).toBe(5.5 * MiB);
    const lane = new HarbourAir(fakeContext());
    const air = lane.bytes;
    lane.dispose();
    expect(air).toBeGreaterThan(1.5 * MiB);
    expect(air).toBeLessThan(2 * MiB);
    expect(NOISE_POOL_BYTES).toBeLessThan(2.6 * MiB);
    // Ink & Air holds the silk pluck's nine roots, the shared 38 KB pink buffer and Phase 2B's baked voices
    // (wood marimba, water harp, struck bronze): inside its budget, which sits inside the engine's 2.1 MiB reserve
    const music = silkBankBytes() + woodMarimbaBankBytes() + waterHarpBankBytes() + struckBronzeBankBytes() + MUSIC_PINK_BYTES;
    expect(music).toBeLessThanOrEqual(MUSIC_PCM_BUDGET_BYTES);
    expect(MUSIC_PCM_BUDGET_BYTES).toBeLessThanOrEqual(MUSIC_PCM_RESERVE_BYTES);
    expect(air + NOISE_POOL_BYTES + bank.bytes + MUSIC_PCM_BUDGET_BYTES).toBeLessThanOrEqual(12 * MiB);
    expect(PCM_BUDGET_BYTES).toBe(12 * MiB);
  });

  it("evicts its oldest spare variants (lazy first) to hold a smaller budget, never an eager kind's last one", () => {
    const budget = 2.5 * MiB;
    const bank = new ClipBank(fakeContext(), 777, { budgetBytes: budget });
    expect(bank.budgetBytes).toBe(budget);
    for (const kind of CLIP_KINDS) bank.want(kind);
    bank.buildAll();
    expect(bank.bytes).toBeLessThanOrEqual(budget);
    expect(bank.evictions).toBeGreaterThan(0);
    for (const kind of CLIP_KINDS.filter((k) => !BANK_LAZY.has(k))) expect(bank.ready(kind)).toBe(true);
    // the renewal keeps to it too
    for (let i = 0; i < 3; i++) { bank.refresh(); bank.buildAll(); expect(bank.bytes).toBeLessThanOrEqual(budget); }
  });

  it("at 48/96 kHz: Air + noise + the whole warmed bank + droplets + the music (reserve and budget) ≤ 12 MiB", () => {
    const droplets = Math.round(DROPLET_SEC * DROPLET_RATE) * 4;
    let tighterAir = 0, tighterBudget = 0;
    for (const sr of [48000, 96000] as const) {
      const lane = new HarbourAir(fakeContext(sr));
      const air = lane.bytes;
      lane.dispose();
      const budget = clipBankBudgetFor({ totalBytes: PCM_BUDGET_BYTES, airBytes: air, noiseBytes: NOISE_POOL_BYTES, dropletBytes: droplets });
      expect(budget, `${sr} Hz`).toBeGreaterThanOrEqual(CLIP_BANK_FLOOR_BYTES);
      expect(budget, `${sr} Hz`).toBeLessThanOrEqual(CLIP_BANK_BUDGET_BYTES);
      if (sr > 48000) expect(air).toBe((1.4 + 2.2) * 2 * sr * 4); // compact IRs above 48 kHz
      expect(air + NOISE_POOL_BYTES + budget + droplets + UI_GRAIN_BYTES + MUSIC_PCM_RESERVE_BYTES, `${sr} Hz`).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
      expect(air + NOISE_POOL_BYTES + budget + droplets + UI_GRAIN_BYTES + MUSIC_PCM_BUDGET_BYTES, `${sr} Hz`).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
      if (sr === 96000) { tighterAir = air; tighterBudget = budget; }
    }
    const bank = new ClipBank(fakeContext(96000), 4242, { budgetBytes: tighterBudget });
    for (const kind of CLIP_KINDS) bank.want(kind);
    bank.buildAll();
    expect(bank.bytes).toBeLessThanOrEqual(tighterBudget);
    expect(tighterAir + NOISE_POOL_BYTES + bank.bytes + droplets + UI_GRAIN_BYTES + MUSIC_PCM_RESERVE_BYTES).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
    expect(tighterAir + NOISE_POOL_BYTES + bank.bytes + droplets + UI_GRAIN_BYTES + MUSIC_PCM_BUDGET_BYTES).toBeLessThanOrEqual(PCM_BUDGET_BYTES);
  });
});

it("retires old weather without refreshing it, retains active buffers, and rebuilds only on new demand", () => {
  const ac = fakeContext() as BaseAudioContext & { currentTime: number };
  const bank = new ClipBank(ac, 12345);
  expect(bank.want("thunder")).toBe(true);
  expect(bank.want("thunder")).toBe(false);
  expect(bank.want("shore")).toBe(false);
  bank.buildAll();
  expect(bank.ready("thunder")).toBe(true);
  const playing = bank.pick("thunder", makeRng(2))!, before = bank.bytes;
  ac.currentTime = 31;
  for (let n = 0; n < 16; n++) {
    bank.refresh();
    const queued = bank as unknown as { queue: Array<{ kind: ClipKind }> };
    expect(queued.queue.every(({ kind }) => kind !== "thunder")).toBe(true);
    bank.buildAll();
  }
  ac.currentTime = 121;
  bank.refresh();
  expect(bank.pick("thunder", makeRng(2))).toBeNull();
  expect(bank.ready("thunder")).toBe(false);
  expect(bank.bytes).toBeLessThan(before);
  expect(playing.getChannelData(0).some((value) => value !== 0)).toBe(true);
  expect(bank.want("thunder")).toBe(true);
  bank.buildAll();
  expect(bank.pick("thunder", makeRng(2))).toBeTruthy();
});

it("releases seasonal/storm variants after a quiet transition, keeping the one still asked for", () => {
  const ac = fakeContext() as BaseAudioContext & { currentTime: number };
  const bank = new ClipBank(ac, 12345);
  bank.buildAll();
  const eager = bank.bytes;
  for (const kind of CLIP_KINDS) bank.want(kind);
  bank.buildAll();
  ac.currentTime = 100;
  bank.want("drip");
  ac.currentTime = 121;
  bank.refresh();
  expect(bank.pick("drip", () => 0)).toBeTruthy();
  expect(bank.pick("thunder", () => 0)).toBeNull();
  ac.currentTime = 221;
  bank.refresh();
  bank.buildAll();
  // the refresh replaced eager variants in place: the eager footprint is unchanged
  expect(bank.bytes).toBe(eager);
});

it("trim() drops every lazy kind's PCM and queued work after idle, keeping the eager kinds pinned", () => {
  const bank = new ClipBank(fakeContext(), 12345);
  bank.buildAll();
  const eager = bank.bytes;
  bank.want("thunder"); bank.want("cicada"); bank.buildAll();
  bank.want("tolling");
  expect(bank.pending).toBe(true);
  const released = bank.trim();
  expect(released).toBeGreaterThan(0);
  expect(bank.bytes).toBe(eager);
  expect(bank.pending).toBe(false);
  for (const k of ["thunder", "cicada", "tolling"] as const) expect(bank.ready(k)).toBe(false);
  expect(bank.ready("shore")).toBe(true);
  // a lazy kind asked for again is rebuilt from scratch
  expect(bank.want("thunder")).toBe(true);
});

it("slices native copies and stores the mono kinds exactly", () => {
  const ac = fakeContext(), create = ac.createBuffer.bind(ac), copies: number[] = [];
  vi.spyOn(ac, "createBuffer").mockImplementation((...args) => {
    const buffer = create(...args), copy = buffer.copyToChannel.bind(buffer);
    vi.spyOn(buffer, "copyToChannel").mockImplementation((pcm, channel, offset) => {
      copies.push(pcm.length); copy(pcm, channel, offset);
    });
    return buffer;
  });
  const bank = new ClipBank(ac, 12345);
  bank.buildAll();
  expect(Math.max(...copies)).toBeLessThanOrEqual(6144);
  // The first lap is the first job in CLIP_FIRST (E32: the lap leads the on-ramp); its seed advances once.
  const seed = (Math.imul(12345, 1664525) + 1013904223) >>> 0;
  const source = renderNow(SYNTHS.lap(seed, CLIP_RATE.lap)), actual = bank.pick("lap", () => 0)!.getChannelData(0);
  expect(sameSamples(actual, Float32Array.from(source.L, (value, i) => (value + source.R[i]!) * 0.5))).toBe(true);
});

it("synthesises a lap before anything else, so the arrival's first sound is ready first", () => {
  const bank = new ClipBank(fakeContext(), 12345);
  while (!bank.pick("lap", () => 0)) bank.work(1);
  expect(bank.pick("shore", () => 0)).toBeNull();
});

it("drops queued bank work on repeated disposal", () => {
  const bank = new ClipBank(fakeContext(), 7);
  expect(bank.pending).toBe(true);
  bank.dispose();
  bank.dispose();
  expect(bank.pending).toBe(false);
  expect(bank.pick("shore", () => 0)).toBeNull();
});

describe("harbour sound: a clip that could not be made", () => {
  it("a refused buffer never stops the bank: the other kinds are built, and the lost one is asked for again later", () => {
    const ac = fakeContext() as BaseAudioContext & { currentTime: number };
    const bank = new ClipBank(ac, 3), make = ac.createBuffer.bind(ac);
    bank.buildAll();
    expect(bank.want("latch")).toBe(true);
    ac.createBuffer = () => { throw new RangeError("out of memory"); };
    expect(() => bank.buildAll()).not.toThrow();
    expect(bank.ready("latch")).toBe(false);
    ac.createBuffer = make;
    expect(bank.want("latch")).toBe(false); // not on every tick
    ac.currentTime += 5;
    expect(bank.want("latch")).toBe(true);
    bank.buildAll();
    expect(bank.ready("latch")).toBe(true);
    expect(bank.want("latch")).toBe(false);
  });
});
