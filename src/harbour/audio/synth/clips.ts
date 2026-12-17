/**
 * Purified, grounded maritime-garden one-shots (Phase 1B, "Nagasaki-e — The Inked Air").
 *
 * Every synthesiser is a seeded generator that yields every SLICE samples and returns a Clip that is finite,
 * deterministic per seed, peak-normalised below full scale and sealed to exact silence at both ends. Mono
 * kinds return one array as both L and R. Tonal and warm kinds keep 3–5 kHz at least 18 dB under 200–1200 Hz.
 *
 * The palette is the harbour itself: sea on sand and piles, the far Shoals, the Pharos hearth, the Mint's
 * press, hemp and wood on the pier, a buoy bell tuned in the harbour's 3-limit key (A4 = 3/2 · D4), coastal
 * birds heard wet and far, rain on the lagoon, thunder, pine needles, the shipyard's felt mallet, a far D2
 * bronze bell and a titan's horn, passing hulls and paper-and-wood foley. Nothing literal and unanchored:
 * no bamboo rocker, no iron wind bell, no bush warbler; and the old creak, cricket, crunch, adze, saw, owl,
 * gun, drizzle, rain and songbird clips are gone (rain lives in Bed C now).
 */

import {
  SLICE, TAU, Svf, cos2Tail, dcBlock, feltMalletGain, lerp, limit, logRange, makeRng, minnaertBubble, noiseOf,
  onePole, range, recursiveOsc, seal, smoothstep, PinkFilter, type Clip,
} from "./kit";

export type PurifiedClipKind =
  | "shore" | "lap" | "reef" | "crackle" | "press" | "halyard" | "bell" | "gull" | "plover" | "drip"
  | "thunder" | "rumble" | "cicada" | "rustle" | "mallet" | "nightjar" | "tolling" | "conch"
  | "swish" | "flap" | "unroll" | "latch" | "flick";

type Synth = (seed: number, sr: number) => Generator<void, Clip>;

/** Synthesis rate per kind: just above twice the highest content kept (the source node resamples on play). */
export const CLIP_RATE: Readonly<Record<PurifiedClipKind, number>> = {
  shore: 16000, lap: 16000, reef: 8000, crackle: 16000, press: 16000, halyard: 16000, bell: 12000, gull: 16000,
  plover: 16000, drip: 20000, thunder: 20000, rumble: 8000, cicada: 20000, rustle: 16000, mallet: 12000,
  nightjar: 8000, tolling: 8000, conch: 12000, swish: 12000, flap: 8000, unroll: 20000, latch: 20000, flick: 20000,
};
/** Variants held per kind. */
export const CLIP_PLAN: Readonly<Record<PurifiedClipKind, number>> = {
  shore: 3, lap: 4, reef: 2, crackle: 3, press: 2, halyard: 2, bell: 2, gull: 4, plover: 3, drip: 3, thunder: 2,
  rumble: 2, cicada: 2, rustle: 3, mallet: 2, nightjar: 2, tolling: 2, conch: 2, swish: 2, flap: 2, unroll: 2,
  latch: 2, flick: 2,
};
/** Longest clip each kind may render, s: the bank's PCM ceiling (estimateClipBankBytes) is built from these. */
export const CLIP_SECONDS: Readonly<Record<PurifiedClipKind, number>> = {
  shore: 4.5, lap: 0.9, reef: 4, crackle: 1.5, press: 0.6, halyard: 0.7, bell: 2.4, gull: 0.8, plover: 0.8,
  drip: 0.6, thunder: 2.5, rumble: 3.5, cicada: 2, rustle: 1.2, mallet: 0.3, nightjar: 2.5, tolling: 6, conch: 1.2,
  swish: 1.4, flap: 0.7, unroll: 0.16, latch: 0.09, flick: 0.12,
};
/** Stored as one channel: a single placed source, its width given by the pan lane it plays into. */
export const CLIP_MONO: ReadonlySet<PurifiedClipKind> = new Set<PurifiedClipKind>(
  (Object.keys(CLIP_RATE) as PurifiedClipKind[]).filter((k) => k !== "shore"),
);
/** Tonal and warm kinds: 3–5 kHz held at least 18 dB under 200–1200 Hz (the music's figure stays clear). */
export const CLIP_WARM: ReadonlySet<PurifiedClipKind> = new Set<PurifiedClipKind>([
  "lap", "reef", "press", "halyard", "bell", "gull", "rumble", "mallet", "nightjar", "tolling", "conch",
]);
/** Synthesised only once the scene asks (weather, season, day clock, events, passing hulls). */
export const CLIP_LAZY: ReadonlySet<PurifiedClipKind> = new Set<PurifiedClipKind>([
  "plover", "drip", "thunder", "rumble", "cicada", "rustle", "mallet", "nightjar", "tolling", "conch", "swish", "flap",
]);
/** The first of each eager kind, so the scene is audible within a few hundred ms: a lap (small, quick) first. */
export const CLIP_FIRST: readonly PurifiedClipKind[] = ["lap", "shore", "reef", "shore", "lap", "halyard", "gull", "bell", "crackle", "press"];
/** The slow replacement rotation while the sound plays: no wave is heard twice in the same form. */
export const CLIP_REFRESH: readonly PurifiedClipKind[] = ["shore", "lap", "reef", "shore", "gull", "lap", "halyard", "crackle"];

/** Bytes of PCM if every kind's every variant were warm at its longest at once (Float32). */
export function estimateClipBankBytes(): number {
  let b = 0;
  for (const k of Object.keys(CLIP_RATE) as PurifiedClipKind[]) {
    b += CLIP_PLAN[k] * Math.ceil(CLIP_SECONDS[k] * CLIP_RATE[k]) * (CLIP_MONO.has(k) ? 1 : 2) * 4;
  }
  return b;
}

/** Run a synthesiser to completion (Node, tests, offline). */
export function renderClipNow<T>(gen: Generator<void, T>): T {
  for (;;) { const s = gen.next(); if (s.done) return s.value; }
}

// ---------------------------------------------------------------------------------------------------------
// shared finishing
// ---------------------------------------------------------------------------------------------------------

const due = (i: number) => (i % SLICE) === SLICE - 1;
const samples = (sec: number, sr: number) => Math.ceil(sec * sr);
/** A clip's sample count: `sec` clamped to its kind's ceiling. */
const sized = (kind: PurifiedClipKind, sec: number, sr: number) => Math.min(samples(CLIP_SECONDS[kind], sr), samples(sec, sr));

/** Run an in-place 2-pole lowpass (`passes` cascaded) over a buffer. */
function* lowpass(x: Float32Array, sr: number, fc: number, q = Math.SQRT1_2, passes = 1): Generator<void> {
  for (let p = 0; p < passes; p++) {
    const f = new Svf(sr).set(fc, q);
    for (let i = 0; i < x.length; i++) { f.run(x[i]); x[i] = f.lp; if (due(i)) yield; }
    yield;
  }
}

/** Scale the channels so their joint peak is exactly `target`. */
function normPeak(chs: readonly Float32Array[], target: number): void {
  let p = 0;
  for (const ch of chs) for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (v > p) p = v; }
  if (!(p > 0)) return;
  const k = target / p;
  for (const ch of chs) for (let i = 0; i < ch.length; i++) ch[i] *= k;
}

/** DC-block, soft-limit, normalise to `peak`, seal both ends: the mono clip, ready. */
function* finish(x: Float32Array, sr: number, peak: number, fadeIn: number, fadeOut: number, power = false): Generator<void, Clip> {
  dcBlock(x, sr); yield;
  limit(x, 0.94);
  normPeak([x], peak); yield;
  seal(x, fadeIn * sr, fadeOut * sr, power);
  return { sr, L: x, R: x };
}

/** Add a damped sine (a modal partial) from `at` s; amplitude `amp`, decay `tau`, soft onset `rise` s. */
function* mode(x: Float32Array, sr: number, at: number, f: number, amp: number, tau: number, rise = 0.002, phase = 0): Generator<void> {
  if (f >= sr * 0.45 || amp === 0) return;
  const i0 = Math.max(0, Math.floor(at * sr)), m = Math.min(x.length - i0, Math.ceil(tau * 7 * sr));
  const o = recursiveOsc(f, sr, phase), d = Math.exp(-1 / (tau * sr)), ri = Math.max(1, rise * sr);
  let e = amp;
  for (let i = 0; i < m; i++) {
    x[i0 + i] += o.next() * e * (i < ri ? smoothstep(i / ri) : 1);
    e *= d;
    if (due(i)) yield;
  }
}

/** A paired mode: two partials `beat` Hz apart (the slow unari beating of an out-of-round bell). */
function* pair(x: Float32Array, sr: number, at: number, f: number, amp: number, tau: number, beat: number, phase: number, rise: number): Generator<void> {
  yield* mode(x, sr, at, f, amp * 0.55, tau, rise, phase);
  yield* mode(x, sr, at, f + beat, amp * 0.45, tau * 0.92, rise, phase + 1.3);
}

// ---------------------------------------------------------------------------------------------------------
// the sea
// ---------------------------------------------------------------------------------------------------------

/**
 * A sculpted wave on the shore (stereo): a 1.5 s surge, an 85 Hz sub-thump at the break, a long undertow
 * drawing back, a few foam grains above 2 kHz, the break peeling across the field, a smooth dark roll-off.
 */
export function* shore(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("shore", 4.5, sr);
  const L = new Float32Array(n), R = new Float32Array(n);
  const size = range(r, 0.6, 1), tBreak = range(r, 0.95, 1.5), tau = range(r, 0.9, 1.25);
  const p0 = range(r, -0.6, 0.6), p1 = Math.max(-0.8, Math.min(0.8, p0 + (r() < 0.5 ? -1 : 1) * range(r, 0.3, 0.6)));
  const env = (t: number) => (t < tBreak ? Math.pow(smoothstep(t / tBreak), 2) : Math.exp(-(t - tBreak) / tau) * (0.85 + 0.15 * Math.exp(-(t - tBreak) / 0.25)));
  const core = new PinkFilter(), sl = new PinkFilter(), sr2 = new PinkFilter();
  const fC = new Svf(sr), fL = new Svf(sr), fR = new Svf(sr), wL = new Svf(sr), wR = new Svf(sr);
  const thump = recursiveOsc(85, sr, 0);
  for (let i = 0; i < n; i++) {
    const t = i / sr, e = env(t);
    if ((i & 31) === 0) {
      // the brightness arrives with the crest and falls faster than the body
      const u = t - tBreak, bright = u < 0 ? smoothstep(t / tBreak) : Math.exp(-u / 0.7);
      const fc = 220 + 700 * size * bright;
      fC.set(fc, 0.7); fL.set(fc * 1.08, 0.7); fR.set(fc * 0.93, 0.7);
      const fw = 900 + 700 * Math.exp(-Math.max(0, u) / 1.5);
      wL.set(fw, 0.7); wR.set(fw * 1.1, 0.7);
    }
    fC.run(core.run(N())); fL.run(sl.run(N())); fR.run(sr2.run(N()));
    // the peel: the break runs along the shore through the surge
    const a = ((lerp(p0, p1, smoothstep((t - tBreak + 0.4) / 1.5)) + 1) * Math.PI) / 4;
    const body = fC.lp * e * 0.62;
    let l = body * Math.cos(a) * Math.SQRT2 + fL.lp * e * 0.5, rr = body * Math.sin(a) * Math.SQRT2 + fR.lp * e * 0.5;
    // the undertow's draw: a soft band hiss, independent per side
    const u = t - tBreak - 0.35, draw = u < 0 ? 0 : smoothstep(u / 0.6) * Math.exp(-u / 1.3) * 0.18 * size;
    wL.run(N()); wR.run(N());
    l += wL.bp * draw; rr += wR.bp * draw;
    // the 85 Hz sub-thump: centred (no low end is ever panned)
    const ut = t - tBreak + 0.06, th = ut < 0 ? 0 : smoothstep(ut / 0.03) * Math.exp(-ut / 0.32) * 0.08 * size;
    const s = thump.next() * th;
    L[i] = l + s; R[i] = rr + s;
    if (due(i)) yield;
  }
  // foam: sparse small bubbles above 2 kHz through the run-up, left or right
  const foam = Math.floor(range(r, 18, 40) * size);
  for (let k = 0; k < foam; k++) {
    const at = tBreak + Math.pow(r(), 1.3) * 1.8, f = logRange(r, 2000, 3600);
    minnaertBubble(3260 / f, 0.1, range(r, 5, 9) / f, sr, r() < 0.5 ? L : R, at * sr, (0.003 + 0.008 * Math.pow(r(), 2)) * size);
    if (k % 8 === 7) yield;
  }
  // smooth dark roll-off: no harsh hiss, ever
  yield* lowpass(L, sr, 2600, 0.6); yield* lowpass(R, sr, 2600, 0.6);
  // Leave the deep undertow to the continuous sea bed.
  for (const channel of [L, R]) {
    const hp = new Svf(sr).set(95, Math.SQRT1_2);
    for (let i = 0; i < n; i++) {
      hp.run(channel[i]); channel[i] = hp.hp;
      if (due(i)) yield;
    }
  }
  limit([L, R], 0.94);
  normPeak([L, R], 0.65 * (0.75 + 0.25 * size)); yield;
  seal(L, 0.02 * sr, 0.4 * sr); seal(R, 0.02 * sr, 0.4 * sr);
  return { sr, L, R };
}

/** A lap against a hull or pile: slap, a hollow wooden knock (Q 7 → 3), a delicate bubble trickle. */
export function* lap(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("lap", range(r, 0.6, 0.9), sr), x = new Float32Array(n);
  const slap = new Svf(sr).set(logRange(r, 900, 1400), 0.7), knock = new Svf(sr);
  const fBody = logRange(r, 140, 260), tauX = range(r, 0.025, 0.05), second = r() < 0.4 ? range(r, 0.12, 0.3) : -1;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if ((i & 31) === 0) knock.set(fBody, lerp(7, 3, smoothstep(t / 0.15)));
    let ex = t < 0.003 ? t / 0.003 : Math.exp(-(t - 0.003) / tauX);
    if (second > 0 && t > second) { const u = t - second; ex += 0.45 * (u < 0.003 ? u / 0.003 : Math.exp(-(u - 0.003) / tauX)); }
    const w = N() * ex;
    slap.run(w); knock.run(w);
    x[i] = slap.lp * 0.5 + knock.bpNorm * 0.85;
    if (due(i)) yield;
  }
  for (let k = 0, m = 3 + Math.floor(r() * 7); k < m; k++) {
    const f = logRange(r, 700, 1900);
    minnaertBubble(3260 / f, 0.12, range(r, 8, 16) / f, sr, x, (0.05 + Math.pow(r(), 1.3) * (n / sr - 0.3)) * sr, range(r, 0.015, 0.05));
  }
  yield;
  yield* lowpass(x, sr, 3000, 0.6);
  return yield* finish(x, sr, 0.7, 0.002, 0.12);
}

/** A far break on the Shoals: a heavy, dark roar (lowpassed 450 Hz, no 4 kHz anywhere) with a long tail. */
export function* reef(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("reef", range(r, 3.4, 4), sr), x = new Float32Array(n), T = n / sr;
  const att = range(r, 0.5, 0.9), hold = range(r, 0.3, 0.6), dec = (T - att - hold) / 2.6;
  const k1 = onePole(320, sr), kBoom = onePole(60, sr), f = new Svf(sr);
  let a = 0, b = 0, m1 = 0, m2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if ((i & 63) === 0) f.set(220 + 230 * Math.exp(-Math.max(0, t - att) / 1.2), 0.6);
    const e = t < att ? smoothstep(t / att) : t < att + hold ? 1 : Math.exp(-(t - att - hold) / dec);
    a += k1 * (N() - a); b += k1 * (a - b);
    f.run(b * 3 + N() * 0.15);
    const u = t - att * 0.7, boom = u < 0 ? 0 : smoothstep(u / 0.12) * Math.exp(-u / 0.6);
    m1 += kBoom * (N() - m1); m2 += kBoom * (m1 - m2);
    x[i] = f.lp * e + m2 * boom * 6;
    if (due(i)) yield;
  }
  yield* lowpass(x, sr, 450, Math.SQRT1_2, 2);
  return yield* finish(x, sr, 0.7, 0.05, 1);
}

// ---------------------------------------------------------------------------------------------------------
// the town: hearth, Mint, pier, bell buoy
// ---------------------------------------------------------------------------------------------------------

/**
 * The Pharos fire and the Burn hearth: a gentle 120–250 Hz roar flickering at a few Hz, sparse warm ember
 * pops (1.5–5 kHz). Overlapped end to end: equal-power ends.
 */
export function* crackle(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("crackle", 1.5, sr), x = new Float32Array(n), T = n / sr;
  const roar = new Svf(sr).set(range(r, 160, 200), 0.9), kf = onePole(4, sr), fstd = Math.sqrt(kf / 2);
  let fl = 0;
  for (let i = 0; i < n; i++) {
    fl += kf * (N() - fl);
    roar.run(N());
    x[i] = roar.bpNorm * 0.35 * Math.max(0.3, 1 + 0.45 * (fl / fstd) * 0.5);
    if (due(i)) yield;
  }
  for (let t = range(r, 0.02, 0.2); t < T - 0.05; t += -Math.log(1 - r() * 0.9999) / 7) {
    const big = Math.pow(r(), 4), f = logRange(r, 1500, 5000);
    yield* mode(x, sr, t, f, (0.12 + 0.5 * big) * (f > 3000 ? 0.6 : 1), range(r, 0.0004, 0.0012) * (1 + 1.5 * big), 0.0002, r() * TAU);
  }
  yield* lowpass(x, sr, 6000, 0.6);
  return yield* finish(x, sr, 0.6, 0.35, 0.35, true);
}

/**
 * One stroke of the Mint's press: a warm felt-wood ram (65–110 Hz) and a soft 1.6 kHz knock, carved out of
 * the 350–900 Hz pocket the music sings in.
 */
export function* press(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("press", 0.6, sr), x = new Float32Array(n);
  const f0 = range(r, 95, 110), f1 = range(r, 62, 70), felt = new Svf(sr).set(170, 0.7), knock = new Svf(sr).set(range(r, 1500, 1700), 9);
  const notch = new Svf(sr).set(560, 0.55);
  let ph = r() * TAU;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    ph += (TAU * (f1 + (f0 - f1) * Math.exp(-t / 0.05))) / sr;
    let s = Math.sin(ph) * smoothstep(t / 0.004) * Math.exp(-t / 0.13);
    felt.run(N() * Math.exp(-t / 0.03));
    s += felt.lp * 0.9;
    const u = t - 0.008;
    knock.run(u > 0 ? N() * Math.exp(-u / 0.0015) * smoothstep(u / 0.0004) : 0);
    s += knock.bpNorm * 0.22;
    // carve the 350–900 Hz pocket: subtract its band
    notch.run(s);
    x[i] = s - notch.bpNorm * 0.85;
    if (due(i)) yield;
  }
  return yield* finish(x, sr, 0.7, 0.001, 0.15);
}

/** Hemp and wood on the pier: one to three very soft, warm taps (felt-weighted wooden modes). */
export function* halyard(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const taps = 1 + Math.floor(r() * 2.6), times: number[] = [];
  for (let k = 0, t = 0.01; k < taps; k++, t += range(r, 0.14, 0.22)) times.push(t);
  const n = sized("halyard", times[times.length - 1] + 0.25, sr), x = new Float32Array(n);
  const f1 = range(r, 380, 520), tc = range(r, 0.001, 0.0016);
  for (const at of times) {
    const a = range(r, 0.55, 1);
    for (const [ratio, amp, tau] of [[1, 1, 0.045], [2.7, 0.5, 0.018], [5.1, 0.25, 0.008]] as const) {
      yield* mode(x, sr, at, f1 * ratio * range(r, 0.99, 1.01), a * amp * feltMalletGain(f1 * ratio, tc), tau, 0.0015, r() * TAU);
    }
    // the hemp brushing the post: a whisper of low noise
    const i0 = Math.floor(at * sr), m = Math.min(n - i0, Math.ceil(0.04 * sr)), k = onePole(900, sr);
    let lo = 0;
    for (let i = 0; i < m; i++) { lo += k * (N() - lo); x[i0 + i] += lo * 0.06 * a * smoothstep(i / (0.002 * sr)) * Math.exp(-i / (0.01 * sr)); }
    yield;
  }
  yield* lowpass(x, sr, 2400, 0.6);
  return yield* finish(x, sr, 0.42, 0.001, 0.08);
}

/** The buoy bell: harbour A4 = 3/2 · D4 = 440.49 Hz, paired modes beating 0.4–1.1 Hz (unari), warm lowpass. */
export const BELL_A4 = 1.5 * 293.66;
export function* bell(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("bell", 2.4, sr), x = new Float32Array(n);
  const f0 = BELL_A4, tc = range(r, 0.0012, 0.0018);
  for (const [ratio, a, tau] of [[0.5, 0.4, 1.6], [1, 1, 1.25], [1.19, 0.32, 0.8], [1.5, 0.2, 0.7], [2, 0.38, 0.55], [2.74, 0.14, 0.32]] as const) {
    yield* pair(x, sr, 0.005, f0 * ratio, a * feltMalletGain(f0 * ratio, tc), tau, range(r, 0.4, 1.1), r() * TAU, 0.003);
  }
  const ck = new Svf(sr).set(900, 1.5);
  for (let i = 0, m = Math.ceil(0.03 * sr); i < m; i++) { ck.run(N() * Math.exp(-i / (0.005 * sr)) * smoothstep(i / 12)); x[i] += ck.bpNorm * 0.05; }
  yield* lowpass(x, sr, 2200, 0.6);
  cos2Tail(x, 0.7 * sr);
  return yield* finish(x, sr, 0.6, 0.002, 0.7);
}

// ---------------------------------------------------------------------------------------------------------
// coastal birds, heard wet and far
// ---------------------------------------------------------------------------------------------------------

/** A distant gull: a soft voiced source through two vocal-tract formants (1.1 / 2.6 kHz), airy, wet. */
export function* gull(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const calls: Array<[number, number]> = [];
  for (let k = 0, t = 0.02, m = 1 + (r() < 0.45 ? 1 : 0); k < m; k++) { const d = range(r, 0.22, 0.3); calls.push([t, d]); t += d + range(r, 0.06, 0.12); }
  const last = calls[calls.length - 1];
  const n = sized("gull", last[0] + last[1] + 0.12, sr), dry = new Float32Array(n);
  const base = range(r, 650, 820), vib = range(r, 22, 30);
  const f1 = new Svf(sr).set(1100, 4), f2 = new Svf(sr).set(2600, 5);
  let ph = r() * TAU;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let f = 0, e = 0;
    for (const [at, d] of calls) {
      const u = t - at;
      if (u < 0 || u > d) continue;
      const q = u / d;
      f = base * (q < 0.25 ? lerp(0.85, 1.25, smoothstep(q / 0.25)) : lerp(1.25, 0.72, smoothstep((q - 0.25) / 0.75)));
      e = smoothstep(u / 0.03) * smoothstep((d - u) / 0.08);
    }
    let v = 0;
    if (e > 0) {
      f *= 1 + 0.015 * Math.sin(TAU * vib * t);
      ph += (TAU * f) / sr;
      for (let k = 1; k <= 6 && k * f < sr * 0.42; k++) v += Math.sin(ph * k) / Math.pow(k, 1.6);
      v = (v + N() * 0.3) * e;
    }
    f1.run(v); f2.run(v);
    dry[i] = f1.bpNorm * 0.8 + f2.bpNorm * 0.35 + v * 0.1;
    if (due(i)) yield;
  }
  // wet and far: a lowpass and one soft reflection off the water
  const x = new Float32Array(n), echo = Math.floor(range(r, 0.035, 0.06) * sr);
  for (let i = 0; i < n; i++) { x[i] = dry[i] + (i >= echo ? dry[i - echo] * 0.25 : 0); if (due(i)) yield; }
  yield* lowpass(x, sr, 3400, 0.6);
  return yield* finish(x, sr, 0.5, 0.003, 0.08);
}

/** A winter plover (chidori): a soft pure descending whistle pair, 2.4 → 1.8 kHz, airy and sparse. */
export function* plover(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const d1 = range(r, 0.15, 0.2), gap = range(r, 0.08, 0.13), d2 = range(r, 0.17, 0.24);
  const notes: Array<[number, number, number, number]> = [
    [0.02, d1, range(r, 2250, 2400), range(r, 2050, 2200)],
    [0.02 + d1 + gap, d2, range(r, 2000, 2150), range(r, 1800, 1900)],
  ];
  const n = sized("plover", 0.02 + d1 + gap + d2 + 0.1, sr), x = new Float32Array(n);
  const air = new Svf(sr);
  for (const [at, d, fa, fb] of notes) {
    const i0 = Math.floor(at * sr), m = Math.min(n - i0, Math.ceil(d * sr));
    let ph = r() * TAU;
    for (let i = 0; i < m; i++) {
      const q = i / m, f = fa * Math.pow(fb / fa, q);
      if ((i & 31) === 0) air.set(f, 6);
      ph += (TAU * f) / sr;
      const e = smoothstep(q / 0.18) * smoothstep((1 - q) / 0.35);
      air.run(N());
      x[i0 + i] += (Math.sin(ph) + 0.03 * Math.sin(2 * ph) + air.bpNorm * 0.12) * e;
      if (due(i)) yield;
    }
  }
  yield* lowpass(x, sr, 4500, 0.6);
  return yield* finish(x, sr, 0.38, 0.003, 0.06);
}

// ---------------------------------------------------------------------------------------------------------
// weather
// ---------------------------------------------------------------------------------------------------------

/** A raindrop into the lagoon: a Minnaert bubble chirp (930–2400 Hz) over a faint warm water-ring cavity. */
export function* drip(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("drip", 0.6, sr), x = new Float32Array(n);
  const drops = 1 + (r() < 0.4 ? 1 : 0);
  for (let k = 0; k < drops; k++) {
    const at = k === 0 ? 0.02 : range(r, 0.15, 0.3), f = logRange(r, 930, 2400), a = k === 0 ? 1 : range(r, 0.4, 0.7);
    // the impact: a 0.5 ms tick, softened
    const i0 = Math.floor(at * sr), tick = new Svf(sr).set(4000, 0.7);
    for (let i = 0, m = Math.ceil(0.004 * sr); i < m && i0 + i < n; i++) { tick.run(N() * Math.exp(-i / (0.0005 * sr))); x[i0 + i] += tick.lp * 0.12 * a; }
    minnaertBubble(3260 / f, range(r, 0.08, 0.16), range(r, 8, 14) / f, sr, x, (at + 0.003) * sr, 0.55 * a);
    yield* mode(x, sr, at, range(r, 300, 420), 0.1 * a, range(r, 0.03, 0.05), 0.003, r() * TAU);
  }
  yield* lowpass(x, sr, 6000, 0.6);
  return yield* finish(x, sr, 0.55, 0.002, 0.1);
}

/** The "rolling" of thunder: a slow random flutter (a few Hz) of its loudness, mean 1. */
function roller(N: () => number, sr: number, hz: number, depth: number): () => number {
  const k = onePole(hz, sr), std = Math.sqrt(k / 2);
  let a = 0, b = 0;
  return () => { a += k * (N() - a); b += k * (a - b); return Math.max(0.15, 1 + depth * (b / std) * 1.4); };
}

/** Near thunder: a crack sculpted under 3.5 kHz, the clap's boom, a deep rolling 2–3 s tail. */
export function* thunder(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("thunder", 2.5, sr), x = new Float32Array(n), T = n / sr;
  const crack = new Svf(sr).set(3500, 0.7), boom = new Svf(sr).set(range(r, 60, 80), 0.7), roll = new Svf(sr).set(range(r, 100, 140), 0.7);
  const grumble = new Svf(sr).set(range(r, 180, 240), 1);
  const t0 = 0.02, tear = range(r, 0.12, 0.22), rl = roller(N, sr, range(r, 3, 6), 0.5);
  const swells: Array<[number, number, number]> = [];
  for (let k = 0, c = range(r, 0.3, 0.6), a = 1; k < 3 + Math.floor(r() * 3); k++, c += range(r, 0.35, 0.7), a *= range(r, 0.55, 0.9)) swells.push([c, range(r, 0.3, 0.6), a]);
  const kBoom = 1 / Math.sqrt((1.11 * 70) / (sr / 2)), kRoll = 1 / Math.sqrt((1.11 * 120) / (sr / 2));
  for (let i = 0; i < n; i++) {
    const t = i / sr, u = t - t0;
    // the tear: crackling bursts thinning out
    const ce = u < 0 ? 0 : smoothstep(u / 0.002) * Math.exp(-u / (tear * 0.45)) * (0.6 + 0.4 * Math.abs(Math.sin(u * 470)));
    crack.run(N() * ce);
    const be = u < 0 ? 0 : smoothstep(u / 0.02) * Math.exp(-u / 0.55);
    let re = 0;
    for (const [c, w, a] of swells) { const z = (t - c) / (t < c ? w * 0.45 : w); re += a * Math.exp(-z * z); }
    re *= rl() * (1 - smoothstep((t - (T - 0.7)) / 0.7));
    const m = N();
    boom.run(m); roll.run(N()); grumble.run(N());
    x[i] = crack.lp * 0.55 + boom.lp * kBoom * 0.22 * be + roll.lp * kRoll * 0.12 * re + grumble.bpNorm * 0.05 * re;
    if (due(i)) yield;
  }
  dcBlock(x, sr); yield;
  limit(x, 0.94);
  normPeak([x], 0.85); yield;
  seal(x, 0.002 * sr, 0.6 * sr);
  return { sr, L: x, R: x };
}

/** Far thunder: only the low roll survives the distance, strictly under 300 Hz. */
export function* rumble(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("rumble", range(r, 3, 3.5), sr), x = new Float32Array(n), T = n / sr;
  const lo = new Svf(sr).set(range(r, 80, 120), 0.6), gr = new Svf(sr).set(range(r, 150, 190), 1.2);
  const swells: Array<[number, number, number]> = [];
  for (let k = 0, c = range(r, 0.4, 0.9), a = r() < 0.5 ? 1 : 0.7; k < 3 + Math.floor(r() * 3); k++, c += range(r, 0.5, 1), a = k === 1 ? 1 : a * range(r, 0.5, 0.9)) swells.push([c, range(r, 0.3, 0.8), a]);
  const rl = roller(N, sr, range(r, 2, 4), 0.55);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let e = 0;
    for (const [c, w, a] of swells) { const z = (t - c) / (t < c ? w * 0.45 : w); e += a * Math.exp(-z * z); }
    e = (e + 0.15 * smoothstep(t / 0.5) * Math.exp(-t / (T * 0.5))) * rl();
    lo.run(N()); gr.run(N());
    x[i] = (lo.lp * 1.0 + gr.bpNorm * 0.12) * e;
    if (due(i)) yield;
  }
  yield* lowpass(x, sr, 210, Math.SQRT1_2, 3);
  return yield* finish(x, sr, 0.7, 0.08, 0.8);
}

// ---------------------------------------------------------------------------------------------------------
// season colour: the garden
// ---------------------------------------------------------------------------------------------------------

/**
 * A twilight cicada (higurashi-like): 8–10 gentle pulses slowing 7 → 4 Hz, the carrier gliding 4.8 → 3.8 kHz,
 * soft and airy, fading as it goes: never a midday buzz.
 */
export function* cicada(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const m = 8 + Math.floor(r() * 3), starts: number[] = [];
  for (let k = 0, t = 0.04; k < m; k++) { starts.push(t); t += 1 / (7 * Math.pow(4 / 7, k / (m - 1))); }
  const pulse = 0.55 / 4.5, n = sized("cicada", starts[m - 1] + pulse + 0.08, sr), x = new Float32Array(n), T = n / sr;
  const air = new Svf(sr), am = range(r, 70, 110);
  let ph = r() * TAU;
  for (let i = 0; i < n; i++) {
    const tt = i / sr, fc = 4800 * Math.pow(3800 / 4800, Math.min(1, tt / T));
    let e = 0;
    for (let k = 0; k < m; k++) {
      const u = tt - starts[k], len = pulse * (1 + 0.4 * (k / m));
      if (u >= 0 && u < len) { const s = Math.sin((Math.PI * u) / len); e = s * s * (1 - 0.55 * (k / m)); }
    }
    if ((i & 31) === 0) air.set(fc, 3);
    ph += (TAU * fc * (1 - 0.015 * e)) / sr;
    air.run(N());
    x[i] = (Math.sin(ph) * (0.75 + 0.25 * Math.sin((TAU * am * i) / sr)) + air.bpNorm * 0.35) * e;
    if (due(i)) yield;
  }
  yield* lowpass(x, sr, 7000, 0.6);
  return yield* finish(x, sr, 0.28, 0.01, 0.06);
}

/** A soft gust through pine needles: a whisper and fine ticks, all under 3.8 kHz. */
export function* rustle(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("rustle", range(r, 0.9, 1.2), sr), x = new Float32Array(n), T = n / sr;
  const tp = range(r, 0.25, 0.45), dec = range(r, 0.25, 0.4);
  const env = (t: number) => (t < tp ? smoothstep(t / tp) : Math.exp(-(t - tp) / dec));
  const w = new Svf(sr).set(range(r, 1800, 2600), 0.6);
  for (let i = 0; i < n; i++) { w.run(N()); x[i] = w.bpNorm * env(i / sr) * 0.3; if (due(i)) yield; }
  for (let t = 0.01; t < T - 0.03;) {
    t += -Math.log(1 - r() * 0.9999) / (20 + 160 * env(t));
    const i0 = Math.floor(t * sr), f = new Svf(sr).set(logRange(r, 1800, 3400), 2), a = (0.2 + 0.6 * Math.pow(r(), 3)) * env(t), tau = range(r, 0.0003, 0.0008);
    for (let i = 0, m = Math.ceil(tau * 6 * sr); i < m && i0 + i < n; i++) { f.run(N() * Math.exp(-i / (tau * sr)) * (i < 3 ? (i + 1) / 4 : 1)); x[i0 + i] += f.bpNorm * a; }
  }
  yield;
  yield* lowpass(x, sr, 3800, Math.SQRT1_2, 2);
  return yield* finish(x, sr, 0.38, 0.01, 0.15);
}

/** The shipyard's soft wood mallet: a felt-damped knock on two modes, 180 Hz and 1.4 kHz. */
export function* mallet(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("mallet", 0.3, sr), x = new Float32Array(n), tc = range(r, 0.0007, 0.001);
  const fa = 180 * range(r, 0.96, 1.04), fb = 1400 * range(r, 0.96, 1.04), fw = range(r, 420, 560);
  yield* mode(x, sr, 0.004, fa, feltMalletGain(fa, tc), range(r, 0.06, 0.09), 0.0015, r() * TAU);
  yield* mode(x, sr, 0.004, fw, 0.35 * feltMalletGain(fw, tc), range(r, 0.025, 0.04), 0.0015, r() * TAU);
  yield* mode(x, sr, 0.004, fb, 0.6 * feltMalletGain(fb, tc), range(r, 0.015, 0.025), 0.001, r() * TAU);
  const k = onePole(140, sr);
  let lo = 0;
  for (let i = 0; i < n; i++) { lo += k * (N() - lo); x[i] += lo * 2 * smoothstep(i / (0.002 * sr)) * Math.exp(-i / (0.02 * sr)); }
  yield* lowpass(x, sr, 2200, 0.6);
  return yield* finish(x, sr, 0.5, 0.001, 0.06);
}

/** A rare, far summer-night churr: a ~1 kHz tone in 30–40 Hz pulses, under 3 kHz, swelling in and away. */
export function* nightjar(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed);
  const n = sized("nightjar", range(r, 2, 2.5), sr), x = new Float32Array(n), T = n / sr;
  const fA = range(r, 900, 1150), fB = fA * range(r, 1.05, 1.1), rA = range(r, 30, 34), rB = range(r, 36, 40), shift = range(r, 0.7, 1.4);
  let ph = 0, pp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, b = t > shift;
    ph += (TAU * (b ? fB : fA)) / sr; pp += (b ? rB : rA) / sr; pp -= Math.floor(pp);
    const pulse = Math.pow(Math.sin(Math.PI * pp), 2);
    x[i] = (Math.sin(ph) + 0.1 * Math.sin(2 * ph)) * pulse * smoothstep(t / 0.5) * smoothstep((T - t) / 0.5);
    if (due(i)) yield;
  }
  yield* lowpass(x, sr, 3000, Math.SQRT1_2, 2);
  return yield* finish(x, sr, 0.28, 0.01, 0.1);
}

/** The far D2 bronze bell (73.42 Hz): partials 1 / 1.98 / 2.66 / 3.43 / 4.41, slow unari beating, baked 1.4 kHz LP. */
export const TOLL_D2 = 73.42;
export function* tolling(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("tolling", 6, sr), x = new Float32Array(n);
  for (const [ratio, a, tau] of [[1, 1, 2.8], [1.98, 0.75, 2.2], [2.66, 0.5, 1.6], [3.43, 0.4, 1.2], [4.41, 0.3, 0.9]] as const) {
    yield* pair(x, sr, 0.004, TOLL_D2 * ratio * range(r, 0.999, 1.001), a, tau, range(r, 0.6, 1.2), r() * TAU, 0.006);
  }
  const th = new Svf(sr).set(400, 0.8);
  for (let i = 0, m = Math.ceil(0.08 * sr); i < m; i++) { th.run(N() * Math.exp(-i / (0.012 * sr)) * smoothstep(i / 8)); x[i] += th.lp * 0.35; }
  yield* lowpass(x, sr, 1400, Math.SQRT1_2, 2);
  cos2Tail(x, 1.4 * sr);
  return yield* finish(x, sr, 0.6, 0.002, 1.4);
}

// ---------------------------------------------------------------------------------------------------------
// events and passing hulls
// ---------------------------------------------------------------------------------------------------------

/** The horn's notes: A3 = 3/4 · D4 (a pure 3-limit fourth under D4) scooping up to D4. */
export const CONCH_A3 = 0.75 * 293.66;
export const CONCH_D4 = 293.66;
/** A titan's docking horn: warm, breathy, a consonant A3 → D4 scoop, at most 1.2 s. */
export function* conch(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("conch", range(r, 1.05, 1.2), sr), x = new Float32Array(n), T = n / sr;
  const g0 = range(r, 0.1, 0.13), g1 = g0 + range(r, 0.2, 0.26), vib = range(r, 4.2, 5), vph = r() * TAU;
  const breath = new Svf(sr);
  const parts: ReadonlyArray<readonly [number, number]> = [[1, 1], [2, 0.38], [3, 0.16], [4, 0.07], [5, 0.03]];
  const ph = parts.map(() => r() * TAU);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = CONCH_A3 * Math.pow(CONCH_D4 / CONCH_A3, smoothstep((t - g0) / (g1 - g0))) * (1 + 0.003 * smoothstep((t - 0.45) / 0.2) * Math.sin(TAU * vib * t + vph));
    if ((i & 31) === 0) breath.set(2 * f, 3);
    const env = smoothstep(t / 0.12) * smoothstep((T - t) / 0.3);
    let v = 0;
    for (let k = 0; k < parts.length; k++) { ph[k] += (TAU * f * parts[k][0]) / sr; v += Math.sin(ph[k]) * parts[k][1]; }
    breath.run(N());
    x[i] = (v + breath.bpNorm * 0.1) * env;
    if (due(i)) yield;
  }
  yield* lowpass(x, sr, 1400, Math.SQRT1_2, 2);
  return yield* finish(x, sr, 0.5, 0.01, 0.12);
}

/** A hull under way slides past: the bow wave's hiss sweeping 1.2–3 kHz with her approach, the wash's slop. */
export function* swish(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("swish", 1.4, sr), x = new Float32Array(n);
  const peak = range(r, 0.55, 0.75), hiss = new Svf(sr), slop = new Svf(sr).set(160, 0.7);
  const kS = 1 / Math.sqrt((1.11 * 160) / (sr / 2));
  for (let i = 0; i < n; i++) {
    const t = i / sr, z = (t - peak) / (t < peak ? 0.25 : 0.35), e = Math.exp(-z * z);
    if ((i & 15) === 0) hiss.set(1200 * Math.pow(2.5, e), 0.8);
    hiss.run(N()); slop.run(N());
    const zs = (t - peak - 0.2) / 0.35;
    x[i] = hiss.bpNorm * 0.35 * e + slop.lp * kS * 0.12 * Math.exp(-zs * zs);
    if (due(i)) yield;
  }
  for (let k = 0, m = 3 + Math.floor(r() * 4); k < m; k++) {
    const f = logRange(r, 600, 1600);
    minnaertBubble(3260 / f, 0.1, range(r, 8, 14) / f, sr, x, (peak + range(r, 0, 0.5)) * sr, range(r, 0.02, 0.05));
  }
  yield;
  return yield* finish(x, sr, 0.42, 0.05, 0.25);
}

/** Her sail shakes once as she passes: three to five soft flogs of canvas (body ~220 Hz, cloth 1.2–2 kHz). */
export function* flap(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("flap", 0.7, sr), x = new Float32Array(n);
  const body = new Svf(sr).set(range(r, 190, 260), 1.2), cloth = new Svf(sr).set(range(r, 1200, 2000), 0.9);
  const hits: number[] = [];
  for (let t = 0.02, k = 0, m = 3 + Math.floor(r() * 3); k < m; k++, t += range(r, 0.08, 0.12)) hits.push(t);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let e = 0;
    for (let k = 0; k < hits.length; k++) { const u = t - hits[k]; if (u > 0) e += Math.pow(0.7, k) * smoothstep(u / 0.006) * Math.exp(-u / 0.035); }
    const w = N() * e;
    body.run(w); cloth.run(w);
    x[i] = body.bpNorm * 0.6 + cloth.bpNorm * 0.35;
    if (due(i)) yield;
  }
  return yield* finish(x, sr, 0.42, 0.002, 0.15);
}

// ---------------------------------------------------------------------------------------------------------
// UI foley: washi and wood, crisp and warm (all under 6 kHz)
// ---------------------------------------------------------------------------------------------------------

/** A panel opening: a sheet of washi unrolled, a rising band with a few fibre ticks. */
export function* unroll(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("unroll", 0.15, sr), x = new Float32Array(n);
  const bp = new Svf(sr), f0 = range(r, 600, 800), f1 = range(r, 2000, 2600);
  for (let i = 0; i < n; i++) {
    const q = i / n;
    if ((i & 15) === 0) bp.set(f0 * Math.pow(f1 / f0, q), 1.2);
    bp.run(N() * smoothstep(q / 0.25) * Math.pow(1 - q, 1.5));
    x[i] = bp.bpNorm * 0.5;
    if (due(i)) yield;
  }
  for (let k = 0, m = 3 + Math.floor(r() * 4); k < m; k++) {
    const i0 = Math.floor(range(r, 0.02, 0.12) * sr), f = new Svf(sr).set(logRange(r, 1800, 4200), 2), a = range(r, 0.15, 0.35);
    for (let i = 0, mm = Math.ceil(0.004 * sr); i < mm && i0 + i < n; i++) { f.run(N() * Math.exp(-i / (0.0006 * sr)) * (i < 3 ? (i + 1) / 4 : 1)); x[i0 + i] += f.bpNorm * a; }
  }
  yield* lowpass(x, sr, 6000, 0.6);
  return yield* finish(x, sr, 0.35, 0.003, 0.03);
}

/** A panel closing: a small wooden latch dropping home, a knock on two resonances. */
export function* latch(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("latch", 0.085, sr), x = new Float32Array(n);
  const a = new Svf(sr).set(range(r, 850, 1050), 8), b = new Svf(sr).set(range(r, 1900, 2300), 7);
  for (let i = 0; i < n; i++) {
    const ex = N() * (i < 4 ? (i + 1) / 5 : Math.exp(-i / (0.0012 * sr)));
    a.run(ex); b.run(ex);
    x[i] = a.bp * 1.6 + b.bp * 0.7;
    if (due(i)) yield;
  }
  yield* lowpass(x, sr, 6000, 0.6);
  return yield* finish(x, sr, 0.4, 0.0005, 0.03);
}

/** A ledger page turned: a quick swish of paper and its edge settling. */
export function* flick(seed: number, sr: number): Generator<void, Clip> {
  const r = makeRng(seed), N = noiseOf(r, sr);
  const n = sized("flick", 0.11, sr), x = new Float32Array(n);
  const bp = new Svf(sr), f0 = range(r, 1400, 1800), f1 = range(r, 3200, 3800);
  for (let i = 0; i < n; i++) {
    const q = i / n;
    if ((i & 15) === 0) bp.set(f0 * Math.pow(f1 / f0, smoothstep(q)), 0.9);
    bp.run(N() * Math.sin(Math.PI * Math.min(1, q / 0.85)));
    x[i] = bp.bpNorm * 0.3;
    if (due(i)) yield;
  }
  const i0 = Math.floor(n * range(r, 0.7, 0.8)), f = new Svf(sr).set(logRange(r, 2500, 3600), 2);
  for (let i = 0, m = Math.ceil(0.004 * sr); i < m && i0 + i < n; i++) { f.run(N() * Math.exp(-i / (0.0008 * sr))); x[i0 + i] += f.bpNorm * 0.25; }
  yield* lowpass(x, sr, 6000, 0.6);
  return yield* finish(x, sr, 0.3, 0.004, 0.02);
}

/** The 23 purified kinds. */
export const PURIFIED_SYNTHS: Readonly<Record<PurifiedClipKind, Synth>> = {
  shore, lap, reef, crackle, press, halyard, bell, gull, plover, drip, thunder, rumble, cicada, rustle, mallet,
  nightjar, tolling, conch, swish, flap, unroll, latch, flick,
};
