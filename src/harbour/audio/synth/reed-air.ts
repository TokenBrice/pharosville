/**
 * Reed air (Phase 2A-B): a live five-pipe *shō*-inspired harmonic pad. 0 bytes PCM, 0 ms startup.
 *
 * - Each pipe is one oscillator on a sine-forward soft-pipe PeriodicWave (REED_SOFT_WEIGHTS: the 2nd harmonic
 *   −13 dB, the 3rd −24 dB, the rest a whisper, an 850 Hz Butterworth lowpass folded into the coefficients):
 *   a silky halo, never a buzzing harmonium.
 * - Each pipe's weight tilts down above 200 Hz (REED_PIPE_WEIGHT × min(1, (200 / f)^0.7)), so upper colour
 *   pipes (G4, B4, C5) nest beneath D3–A3 instead of poking out as one static tone.
 * - Five slots, panned [−0.22, −0.11, 0, +0.11, +0.22]; a pipe under 250 Hz sits at 0.
 * - Each slot breathes on its own coprime period [23.7, 29.3, 37.1, 43.9, 53.1] s (±BREATH_DEPTH ≈ ±4 dB),
 *   written as ramps by `update(now, horizon)`: no LFO nodes.
 * - pipeSum → HPF 110 Hz (BW) → melodyPocket (peaking 520 Hz, Q 0.7, 0 / −6 dB) → seatLp (600–920 Hz by
 *   darkness) → melodyDuck (0 / −3.5 dB broadband) → masterGain → destination. While a melody sings the air
 *   steps back (τ 0.45 s) and returns slowly (τ 1.8 s).
 * - REED_AIR_GAIN_SCALE keeps the air an atmospheric whisper, well under the melody it surrounds.
 *
 * `setTarget`: shared frequencies hold without re-attacking; moving pipes crossfade over `transitionSec`
 * (default 3 s), staggered 0.6–1.0 s apart; `active: false` releases the master to 0.0001 and then 0 over 3.5 s
 * and stops every pipe (a truly silent valley); waking blooms from silence over 2.0 s starting 0.25 s later.
 * `setKentoDetuneCents` detunes exactly one upper colour pipe (never the lowest, never a D or A pipe).
 *
 * Every pipe's amplitude and every slot's pan are written as plain linear ramps whose shape the air remembers,
 * so a ramp can be cut at any future time exactly: with `cancelAndHoldAtTime` where the browser has it, and
 * elsewhere (Firefox) by re-writing the cut ramp's value at that time analytically (never by pinning the
 * param's current value at a later time). A pipe retired before it has even started is simply stopped there.
 */

import { BUTTERWORTH_Q_DB, createHighpass, createLowpass, createPeaking } from "../engine/filters";
import { streamRng } from "../engine/rng";
import { place } from "../engine/spatial";
import { clamp01 } from "./kit";
import { SILK_D3_HZ, contextCache, holdParam, retarget } from "./silk-pluck";

/** One-line loudness trim for Phase 2A-C: masterGain = target.gain × this. */
export const REED_AIR_GAIN_SCALE = 0.068;
export const REED_PIPE_PANS: readonly number[] = [-0.22, -0.11, 0, 0.11, 0.22];
export const REED_BREATH_PERIODS: readonly number[] = [23.7, 29.3, 37.1, 43.9, 53.1];
export const REED_BREATH_DEPTH = 0.42;
export const REED_PIPE_WEIGHT = 0.45;
/** Above this pitch each pipe's weight tilts down as (REED_TILT_HZ / f)^REED_TILT_EXP. */
export const REED_TILT_HZ = 200;
export const REED_TILT_EXP = 0.7;
export const REED_HPF_HZ = 110;
export const REED_POCKET_HZ = 520;
export const REED_POCKET_Q = 0.7;
export const REED_POCKET_DUCK_DB = -6;
/** Broadband step-back while a melody phrase sings (dB), and its down / up time constants (s). */
export const REED_MELODY_DUCK_DB = -3.5;
export const REED_DUCK_DOWN_TAU = 0.45;
export const REED_DUCK_UP_TAU = 1.8;
export const REED_SEAT_BRIGHT_HZ = 920;
export const REED_SEAT_DARK_HZ = 600;
/** Soft-pipe harmonic weights (k = 1..8) before the lowpass: sine-forward, steep roll-off. */
export const REED_SOFT_WEIGHTS: readonly number[] = [1, 0.22, 0.065, 0.018, 0.005, 0.0015, 0, 0];
export const REED_WAVE_LP_HZ = 850;
export const REED_RELEASE_SEC = 3.5;
export const REED_WAKE_DELAY_SEC = 0.25;
export const REED_BLOOM_SEC = 2;
export const REED_TRANSITION_SEC = 3;
export const REED_LOW_MONO_HZ = 250;
const FLOOR = 0.0001;
const BREATH_STEP_SEC = 1;
const MAX_HORIZON_SEC = 30;
const SAME_CENTS = 1;

/** Pure: soft-pipe harmonic amplitudes at fundamental `f0` (index k − 1 = harmonic k). */
export function reedHarmonics(f0: number): Float32Array {
  const a = new Float32Array(8);
  for (let k = 1; k <= 8; k++) {
    const lp = 1 / Math.sqrt(1 + Math.pow((k * f0) / REED_WAVE_LP_HZ, 4));
    a[k - 1] = 0.5 * REED_SOFT_WEIGHTS[k - 1] * lp;
  }
  return a;
}

/** Pure: a pipe's amplitude at `f` Hz: REED_PIPE_WEIGHT, tilted down above REED_TILT_HZ. */
export const reedPipeWeight = (f: number): number =>
  REED_PIPE_WEIGHT * Math.min(1, Math.pow(REED_TILT_HZ / f, REED_TILT_EXP));

const WAVES = new WeakMap<BaseAudioContext, Map<number, PeriodicWave>>();
const waveKey = (f: number): number => Math.round(48 * Math.log2(f / 440));
function reedWave(ac: BaseAudioContext, f0: number): PeriodicWave {
  const cache = contextCache(WAVES, ac), key = waveKey(f0);
  let w = cache.get(key);
  if (!w) {
    const h = reedHarmonics(440 * Math.pow(2, key / 48)), re = new Float32Array(9), im = new Float32Array(9);
    im.set(h, 1);
    w = ac.createPeriodicWave(re, im, { disableNormalization: true });
    cache.set(key, w);
  }
  return w;
}

/** Pitch class relative to D (0 = D, 7 = A), nearest semitone. */
export const pitchClassFromD = (f: number): number => ((Math.round(12 * Math.log2(f / SILK_D3_HZ)) % 12) + 12) % 12;
/** The pan a pipe of `f` Hz takes in slot `slot`. */
export const reedPipePan = (slot: number, f: number): number =>
  f < REED_LOW_MONO_HZ ? 0 : place({ pan: REED_PIPE_PANS[slot] ?? 0, distanceNorm: 0, f0Hz: f }).pan;
export const reedSeatHz = (darkness: number): number =>
  REED_SEAT_BRIGHT_HZ + (REED_SEAT_DARK_HZ - REED_SEAT_BRIGHT_HZ) * clamp01(darkness);

export interface ReedAirTarget {
  readonly active: boolean;
  readonly freqsHz: readonly number[];
  /** Linear level 0..1 (× REED_AIR_GAIN_SCALE). */
  readonly gain: number;
  /** 0 bright (seat 920 Hz) .. 1 dark (600 Hz). */
  readonly darkness: number;
  readonly transitionSec?: number;
}

export interface ReedPipeState { readonly slot: number; readonly freqHz: number; readonly detuneCents: number }

export interface ReedAir {
  readonly output: GainNode;
  setTarget(target: ReedAirTarget, at: number): void;
  setMelodyActive(active: boolean, at: number): void;
  setKentoDetuneCents(cents: number, at: number): void;
  /** Write breathing ramps out to `now + horizon` (call every few seconds). */
  update(now: number, horizon: number): void;
  pause(): void;
  resume(): void;
  dispose(): void;
  /** Introspection: sounding pipes (not the ones fading out). */
  pipes(): ReedPipeState[];
  readonly awake: boolean;
  readonly melodyActive: boolean;
}

/** A linear ramp from v0 at t0 to v1 at t1 (a step when t1 ≤ t0): enough to know a param's value at any time. */
export interface Ramp { readonly t0: number; readonly t1: number; readonly v0: number; readonly v1: number }
export const rampAt = (r: Ramp, t: number): number =>
  t <= r.t0 ? r.v0 : t >= r.t1 ? r.v1 : r.v0 + ((r.v1 - r.v0) * (t - r.t0)) / (r.t1 - r.t0);

/**
 * Cut a param's scheduled ramp `r` at `t`, holding its value there: cancelAndHoldAtTime where supported; else
 * cancel from `t` and re-write the ramp up to `t` analytically (a linear ramp cut short is the same line).
 */
export function holdRamp(p: AudioParam, r: Ramp, t: number): void {
  const q = p as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (typeof q.cancelAndHoldAtTime === "function") { q.cancelAndHoldAtTime(t); return; }
  p.cancelScheduledValues(t);
  // past the ramp's start, its line up to t (any event at or after t is gone); before it, the value it started from
  if (t > r.t0) p.linearRampToValueAtTime(rampAt(r, t), t);
  else p.setValueAtTime(rampAt(r, t), t);
}

interface Pipe { readonly osc: OscillatorNode; readonly amp: GainNode; readonly freq: number; readonly start: number; detune: number; ampRamp: Ramp }
interface Slot {
  readonly index: number; readonly breath: GainNode; readonly pan: StereoPannerNode; pipe: Pipe | null; breathUntil: number; readonly phase: number;
  panRamp: Ramp;
}

export function createReedAir(ac: BaseAudioContext, destination: AudioNode, seed = 1): ReedAir {
  const rnd = streamRng(seed, "reed-air");
  const sum = ac.createGain();
  const hpf = createHighpass(ac, REED_HPF_HZ, BUTTERWORTH_Q_DB);
  const pocket = createPeaking(ac, REED_POCKET_HZ, REED_POCKET_Q, 0);
  const seat = createLowpass(ac, REED_SEAT_BRIGHT_HZ, BUTTERWORTH_Q_DB);
  const duck = ac.createGain();
  duck.gain.value = 1;
  const master = ac.createGain();
  master.gain.value = 0;
  sum.connect(hpf).connect(pocket).connect(seat).connect(duck).connect(master).connect(destination);
  const slots: Slot[] = REED_PIPE_PANS.map((p, index) => {
    const breath = ac.createGain(), pan = ac.createStereoPanner();
    breath.gain.value = 1;
    pan.pan.value = p;
    breath.connect(pan).connect(sum);
    return { index, breath, pan, pipe: null, breathUntil: -Infinity, phase: rnd() * Math.PI * 2, panRamp: { t0: 0, t1: 0, v0: p, v1: p } };
  });
  const retiring = new Set<Pipe>();
  let awake = false, paused = false, disposed = false, melody = false, kento = 0;
  let last: ReedAirTarget | null = null;

  const breathAt = (s: Slot, t: number) => 1 + REED_BREATH_DEPTH * Math.sin((2 * Math.PI * t) / REED_BREATH_PERIODS[s.index] + s.phase);

  const startPipe = (slot: Slot, f: number, at: number, fadeSec: number): Pipe => {
    const osc = ac.createOscillator(), amp = ac.createGain();
    osc.setPeriodicWave(reedWave(ac, f));
    osc.frequency.value = f;
    const w = reedPipeWeight(f);
    if (fadeSec > 0) { amp.gain.setValueAtTime(0, at); amp.gain.linearRampToValueAtTime(w, at + fadeSec); }
    else amp.gain.setValueAtTime(w, at);
    osc.connect(amp).connect(slot.breath);
    const pipe: Pipe = {
      osc, amp, freq: f, start: at, detune: 0,
      ampRamp: fadeSec > 0 ? { t0: at, t1: at + fadeSec, v0: 0, v1: w } : { t0: at, t1: at, v0: w, v1: w },
    };
    osc.onended = () => { try { osc.disconnect(); } catch { /* gone */ } try { amp.disconnect(); } catch { /* gone */ } retiring.delete(pipe); };
    osc.start(at);
    return pipe;
  };
  const retirePipe = (pipe: Pipe, at: number, fadeSec: number) => {
    retiring.add(pipe);
    // never begun: stop it where it would have started, and leave its envelope alone (it never sounds)
    if (at <= pipe.start) {
      try { pipe.osc.stop(at); } catch { /* already stopped */ }
      return;
    }
    try {
      holdRamp(pipe.amp.gain, pipe.ampRamp, at);
      const from = rampAt(pipe.ampRamp, at);
      pipe.amp.gain.linearRampToValueAtTime(0, at + fadeSec);
      pipe.ampRamp = { t0: at, t1: at + fadeSec, v0: from, v1: 0 };
      pipe.osc.stop(at + fadeSec + 0.05);
    } catch { /* already stopped */ }
  };
  const glidePan = (slot: Slot, f: number, at: number, sec: number) => {
    const to = reedPipePan(slot.index, f), from = rampAt(slot.panRamp, at), end = at + Math.max(0.01, sec);
    holdRamp(slot.pan.pan, slot.panRamp, at);
    slot.pan.pan.linearRampToValueAtTime(to, end);
    slot.panRamp = { t0: at, t1: end, v0: from, v1: to };
  };

  /** The one upper colour pipe Kentō may detune: the highest non-lowest pipe that is neither D nor A. */
  const colourSlot = (): Slot | null => {
    const live = slots.filter((s) => s.pipe).sort((a, b) => (a.pipe as Pipe).freq - (b.pipe as Pipe).freq);
    if (live.length < 2) return null;
    for (let i = live.length - 1; i >= 1; i--) {
      const pc = pitchClassFromD((live[i].pipe as Pipe).freq);
      if (pc !== 0 && pc !== 7) return live[i];
    }
    return null;
  };
  const applyKento = (at: number) => {
    const colour = colourSlot();
    for (const s of slots) {
      if (!s.pipe) continue;
      const want = s === colour ? kento : 0;
      if (want === s.pipe.detune) continue;
      s.pipe.detune = want;
      s.pipe.osc.detune.setTargetAtTime(want, at, 0.6);
    }
  };

  const release = (t: number, sec: number) => {
    holdParam(master.gain, t);
    master.gain.exponentialRampToValueAtTime(FLOOR, t + sec);
    master.gain.setValueAtTime(0, t + sec);
    for (const s of slots) {
      if (!s.pipe) continue;
      try { s.pipe.osc.stop(t + sec + 0.05); } catch { /* not started */ }
      retiring.add(s.pipe);
      s.pipe = null;
    }
    awake = false;
  };

  const sanitize = (freqs: readonly number[]): number[] => {
    const out: number[] = [];
    for (const f of [...freqs].filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b)) {
      if (!out.some((g) => Math.abs(1200 * Math.log2(f / g)) < SAME_CENTS)) out.push(f);
    }
    return out.slice(0, REED_PIPE_PANS.length);
  };
  /** Spread n pipes across the five slots (low pipes left of centre). */
  const spread = (n: number): number[] =>
    n <= 1 ? [2] : Array.from({ length: n }, (_, i) => Math.round((i * (REED_PIPE_PANS.length - 1)) / (n - 1)));

  const wake = (freqs: number[], level: number, t: number) => {
    // silence whatever is still fading, then bloom from zero
    holdParam(master.gain, t);
    master.gain.linearRampToValueAtTime(0, t + REED_WAKE_DELAY_SEC);
    for (const p of [...retiring]) retirePipe(p, t, REED_WAKE_DELAY_SEC);
    const t0 = t + REED_WAKE_DELAY_SEC, curve = new Float32Array(64);
    for (let i = 0; i < curve.length; i++) curve[i] = level * Math.sin((Math.PI / 2) * (i / (curve.length - 1))) ** 2;
    master.gain.setValueCurveAtTime(curve, t0 + 1e-4, REED_BLOOM_SEC);
    const at = spread(freqs.length);
    freqs.forEach((f, i) => {
      const slot = slots[at[i]];
      const pan = reedPipePan(slot.index, f);
      holdRamp(slot.pan.pan, slot.panRamp, t);
      slot.pan.pan.setValueAtTime(pan, t0);
      slot.panRamp = { t0, t1: t0, v0: rampAt(slot.panRamp, t), v1: pan };
      slot.pipe = startPipe(slot, f, t0, 0);
    });
    awake = true;
  };

  const move = (freqs: number[], level: number, T: number, t: number) => {
    holdParam(master.gain, t);
    master.gain.setTargetAtTime(level, t, T / 3);
    const todo: number[] = [];
    const held = new Set<Slot>();
    for (const f of freqs) {
      const s = slots.find((x) => x.pipe && !held.has(x) && Math.abs(1200 * Math.log2(f / x.pipe.freq)) < SAME_CENTS);
      if (s) held.add(s); else todo.push(f);
    }
    const free = slots.filter((s) => !held.has(s));
    let k = 0, offset = 0;
    const nextStagger = () => { const o = k++ === 0 ? 0 : (offset += 0.6 + 0.4 * rnd()); return o; };
    // pair moving pipes by smallest interval (voice leading), then fill empty slots near their rank
    for (const f of todo) {
      const occupied = free.filter((s) => s.pipe);
      let best: Slot | null = null, bestD = Infinity;
      for (const s of occupied) { const d = Math.abs(Math.log2(f / (s.pipe as Pipe).freq)); if (d < bestD) { bestD = d; best = s; } }
      if (!best) {
        const ideal = spread(freqs.length)[freqs.indexOf(f)] ?? 2;
        for (const s of free) { const d = Math.abs(s.index - ideal); if (d < bestD) { bestD = d; best = s; } }
      }
      if (!best) continue;
      free.splice(free.indexOf(best), 1);
      const ts = t + nextStagger();
      if (best.pipe) retirePipe(best.pipe, ts, T);
      glidePan(best, f, ts, T);
      best.pipe = startPipe(best, f, ts, T);
    }
    for (const s of free) {
      if (!s.pipe) continue;
      retirePipe(s.pipe, t + nextStagger(), T);
      s.pipe = null;
    }
  };

  const self: ReedAir = {
    output: master,
    get awake() { return awake; },
    get melodyActive() { return melody; },
    setTarget(target, at) {
      if (disposed) return;
      last = target;
      if (paused) return;
      const t = Math.max(at, ac.currentTime);
      const freqs = sanitize(target.freqsHz), level = Math.max(0, target.gain) * REED_AIR_GAIN_SCALE;
      if (!target.active || !(level > 0) || freqs.length === 0) {
        if (awake) release(t, REED_RELEASE_SEC);
        return;
      }
      const T = Math.max(0.1, target.transitionSec ?? REED_TRANSITION_SEC);
      retarget(seat.frequency, reedSeatHz(target.darkness), t, T / 3);
      if (!awake) wake(freqs, level, t); else move(freqs, level, T, t);
      applyKento(t);
    },
    setMelodyActive(active, at) {
      if (disposed) return;
      melody = active;
      const t = Math.max(at, ac.currentTime);
      const tau = active ? REED_DUCK_DOWN_TAU : REED_DUCK_UP_TAU;
      retarget(pocket.gain, active ? REED_POCKET_DUCK_DB : 0, t, tau);
      retarget(duck.gain, active ? 10 ** (REED_MELODY_DUCK_DB / 20) : 1, t, tau);
    },
    setKentoDetuneCents(cents, at) {
      if (disposed) return;
      kento = Number.isFinite(cents) ? cents : 0;
      applyKento(Math.max(at, ac.currentTime));
    },
    update(now, horizon) {
      if (disposed) return;
      const until = now + Math.max(0, Math.min(MAX_HORIZON_SEC, horizon));
      for (const s of slots) {
        if (!awake || paused) { s.breathUntil = -Infinity; continue; }
        let t = s.breathUntil;
        if (t < now) { t = now; holdParam(s.breath.gain, now); }
        while (t + BREATH_STEP_SEC <= until) { t += BREATH_STEP_SEC; s.breath.gain.linearRampToValueAtTime(breathAt(s, t), t); }
        s.breathUntil = t;
      }
    },
    pause() {
      if (disposed || paused) return;
      if (awake) release(ac.currentTime, 0.2);
      paused = true;
    },
    resume() {
      if (disposed || !paused) return;
      paused = false;
      if (last) self.setTarget(last, ac.currentTime);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const s of slots) if (s.pipe) { retiring.add(s.pipe); s.pipe = null; }
      for (const p of [...retiring]) {
        try { p.osc.stop(); } catch { /* not started */ }
        try { p.osc.disconnect(); } catch { /* gone */ }
        try { p.amp.disconnect(); } catch { /* gone */ }
      }
      retiring.clear();
      for (const n of [sum, hpf, pocket, seat, duck, master, ...slots.flatMap((s) => [s.breath, s.pan])]) { try { n.disconnect(); } catch { /* gone */ } }
      awake = false;
    },
    pipes: () => slots.filter((s) => s.pipe).map((s) => ({ slot: s.index, freqHz: (s.pipe as Pipe).freq, detuneCents: (s.pipe as Pipe).detune })),
  };
  return self;
}
