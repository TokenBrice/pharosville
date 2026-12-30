/**
 * Five live shō-inspired pipes (0 B PCM). Low pipes stay centred. Each upper pipe shares one cached
 * PeriodicWave between two detuned, independently panned oscillators. Only moving pipes crossfade.
 * Slot breathing and the two slow filter sweeps use scheduled ramps. Only the high-passed chorus uses LFOs.
 * Kentō shifts one colour pipe relative to the lowest note, preserving the unison spacing.
 */

import { BUTTERWORTH_Q_DB, createBandpass, createHighpass, createLowpass, createPeaking } from "../engine/filters";
import { streamRng } from "../engine/rng";
import { place } from "../engine/spatial";
import { sharedPinkBuffer } from "./baren";
import { clamp01 } from "./kit";
import { SILK_D3_HZ, contextCache, holdParam, retarget } from "./silk-pluck";

/** Master gain = target.gain × this. */
export const REED_AIR_GAIN_SCALE = 0.25;
export const REED_PIPE_PANS: readonly number[] = [-0.78, -0.52, 0, 0.52, 0.78];
export const REED_BREATH_PERIODS: readonly number[] = [23.7, 29.3, 37.1, 43.9, 53.1];
export const REED_BREATH_DEPTH = 0.22;
export const REED_PIPE_WEIGHT = 0.42;
/** Above this pitch each pipe's weight tilts down as (REED_TILT_HZ / f)^REED_TILT_EXP. */
export const REED_TILT_HZ = 220;
export const REED_TILT_EXP = 0.55;
export const REED_HPF_HZ = 90;
export const REED_POCKET_HZ = 520;
export const REED_POCKET_Q = 0.8;
export const REED_POCKET_DUCK_DB = -2;
/** The melody only dips the pocket. Keep the broadband trim at unity. */
export const REED_MELODY_DUCK_DB = 0;
export const REED_DUCK_DOWN_TAU = 0.45;
export const REED_DUCK_UP_TAU = 1.8;
export const REED_SEAT_BRIGHT_HZ = 1350;
export const REED_SEAT_DARK_HZ = 780;
/** Soft-pipe harmonic weights (k = 1..8) before the lowpass: sine-forward, steep roll-off. */
export const REED_SOFT_WEIGHTS: readonly number[] = [1, 0.34, 0.14, 0.055, 0.022, 0.008, 0.003, 0.001];
export const REED_WAVE_LP_HZ = 1400;
export const REED_RELEASE_SEC = 3;
export const REED_WAKE_DELAY_SEC = 0.05;
export const REED_BLOOM_SEC = 1.6;
export const REED_TRANSITION_SEC = 2.8;
export const REED_LOW_MONO_HZ = 165;
export const REED_UNISON_CENTS = 4.2;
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
  /** 0 bright (1350 Hz) .. 1 dark (780 Hz), before modulation. */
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

interface Pipe {
  readonly voices: { osc: OscillatorNode; pan: StereoPannerNode; offset: number }[];
  readonly amp: GainNode;
  readonly freq: number;
  readonly start: number;
  stopAt: number;
  detune: number;
  ampRamp: Ramp;
}
interface Slot {
  readonly index: number;
  readonly breath: GainNode;
  readonly phase: number;
  pipe: Pipe | null;
  breathUntil: number;
}

function disconnect(nodes: AudioNode[]) {
  for (const n of nodes) { try { n.disconnect(); } catch { /* already gone */ } }
}

/** Split and reassemble without downmixing either side. */
function stereoPath(ac: BaseAudioContext, input: AudioNode, left: AudioNode, right: AudioNode, output: AudioNode): AudioNode[] {
  const split = ac.createChannelSplitter(2), merge = ac.createChannelMerger(2);
  input.connect(split);
  split.connect(left, 0);
  split.connect(right, 1);
  left.connect(merge, 0, 0);
  right.connect(merge, 0, 1);
  merge.connect(output);
  return [split, left, right, merge];
}

function createChorus(ac: BaseAudioContext, input: GainNode, master: GainNode) {
  const dry = ac.createGain(), wet = ac.createGain();
  dry.gain.value = 0.85;
  wet.gain.value = 0.38;
  input.connect(dry).connect(master);
  const hp = createHighpass(ac, 280);
  input.connect(hp);
  const channels = [[0.015, 0.17, 0.0022], [0.023, 0.23, 0.0024]].map(([time, hz, amount]) => {
    const delay = ac.createDelay(0.05), depth = ac.createGain();
    delay.delayTime.value = time;
    depth.gain.value = amount;
    depth.connect(delay.delayTime);
    return { delay, depth, hz };
  });
  const path = stereoPath(ac, hp, channels[0].delay, channels[1].delay, wet);
  wet.connect(master);
  const lfos = new Set<OscillatorNode>();
  let stopping = false;
  const stop = () => {
    for (const osc of lfos) {
      osc.onended = null;
      try { osc.stop(); } catch { /* already stopped */ }
      try { osc.disconnect(); } catch { /* already gone */ }
    }
    lfos.clear();
    stopping = false;
  };
  return {
    start() {
      if (stopping) stop();
      if (lfos.size) return;
      for (const { depth, hz } of channels) {
        const osc = ac.createOscillator();
        osc.frequency.value = hz;
        osc.connect(depth);
        osc.onended = () => { osc.disconnect(); lfos.delete(osc); };
        osc.start(ac.currentTime);
        lfos.add(osc);
      }
    },
    pause(at: number) {
      // Keep the modulation running through the master fade to avoid a step in delay time.
      for (const osc of lfos) { try { osc.stop(at); } catch { /* already stopped */ } }
      stopping = true;
    },
    dispose() {
      stop();
      disconnect([dry, wet, hp, ...path, ...channels.map((c) => c.depth)]);
    },
  };
}

/** Retain the scheduled segments so a new darkness target can cut a sweep between two updates. */
function createSeat(ac: BaseAudioContext, period: number) {
  const filter = createLowpass(ac, REED_SEAT_BRIGHT_HZ);
  const ramps: Ramp[] = [];
  let base = REED_SEAT_BRIGHT_HZ;
  const sweep = (v0: number, t0: number, t1: number) => {
    const hz = base * (1 + 0.22 * Math.sin(2 * Math.PI * t1 / period));
    const v1 = Math.max(300, Math.min(ac.sampleRate * 0.45, hz));
    filter.frequency.linearRampToValueAtTime(v1, t1);
    ramps.push({ t0, t1, v0, v1 });
  };
  return {
    filter,
    target(hz: number, t: number, sec: number) {
      const r = ramps.find((r) => r.t1 >= t) ?? ramps.at(-1);
      const from = r ? rampAt(r, t) : base;
      if (r) holdRamp(filter.frequency, r, t);
      else filter.frequency.setValueAtTime(from, t);
      ramps.length = 0;
      base = hz;
      sweep(from, t, t + sec);
    },
    update(now: number, until: number) {
      while (ramps.length > 1 && ramps[0].t1 <= now) ramps.shift();
      let last = ramps.at(-1);
      if (!last) return;
      if (last.t1 < now) filter.frequency.setValueAtTime(last.v1, now);
      for (let t = Math.max(now, last.t1); t + BREATH_STEP_SEC <= until; t += BREATH_STEP_SEC) {
        sweep(last.v1, t, t + BREATH_STEP_SEC);
        last = ramps[ramps.length - 1];
      }
    },
  };
}

export function createReedAir(ac: BaseAudioContext, destination: AudioNode, seed = 1): ReedAir {
  const rnd = streamRng(seed, "reed-air");
  const sum = ac.createGain();
  const hpf = createHighpass(ac, REED_HPF_HZ, BUTTERWORTH_Q_DB);
  const pocket = createPeaking(ac, REED_POCKET_HZ, REED_POCKET_Q, 0);
  const duck = ac.createGain(), master = ac.createGain();
  master.gain.value = 0;
  sum.connect(hpf).connect(pocket);
  const stereo = typeof ac.createChannelSplitter === "function" && typeof ac.createChannelMerger === "function";
  const seats = (stereo ? [19.3, 27.7] : [19.3]).map((period) => createSeat(ac, period));
  const seatNodes = stereo ? stereoPath(ac, pocket, seats[0].filter, seats[1].filter, duck) : [seats[0].filter];
  if (!stereo) pocket.connect(seats[0].filter).connect(duck);
  const chorus = stereo && typeof ac.createDelay === "function" ? createChorus(ac, duck, master) : null;
  if (!chorus) duck.connect(master);
  // Subtle continuous shō-pipe breath noise (0 B extra PCM, reuses the seamless shared pink loop).
  let breathSrc: AudioBufferSourceNode | null = null;
  const retiringBreath = new Map<AudioBufferSourceNode, number>();
  const breathNodes: AudioNode[] = [];
  const breathFilter = typeof ac.createBuffer === "function" && typeof ac.createBufferSource === "function"
    ? createBandpass(ac, 950, 0.55) : null;
  const breathGain = breathFilter ? ac.createGain() : null;
  if (breathFilter && breathGain) {
    breathGain.gain.value = 0.1;
    breathFilter.connect(breathGain).connect(master);
    breathNodes.push(breathFilter, breathGain);
  }
  const freeBreath = (s: AudioBufferSourceNode) => {
    s.onended = null;
    if (breathSrc === s) breathSrc = null;
    retiringBreath.delete(s);
    try { s.disconnect(); } catch { /* already gone */ }
    try { s.buffer = null; } catch { /* already gone */ }
  };
  const stopBreath = (at?: number) => {
    if (at === undefined) {
      for (const s of [...(breathSrc ? [breathSrc] : []), ...retiringBreath.keys()]) {
        try { s.stop(); } catch { /* already stopped */ }
        freeBreath(s);
      }
      return;
    }
    if (breathSrc) {
      retiringBreath.set(breathSrc, Infinity);
      breathSrc = null;
    }
    for (const [s, stopAt] of retiringBreath) {
      if (at >= stopAt) continue;
      retiringBreath.set(s, at);
      s.onended = () => freeBreath(s);
      try { s.stop(at); } catch { /* already stopped */ }
    }
  };
  const startBreath = (at: number) => {
    if (!breathFilter || breathSrc) return;
    const buf = sharedPinkBuffer(ac);
    const s = ac.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.connect(breathFilter);
    s.onended = () => freeBreath(s);
    s.start(at, buf.duration > 0 ? at % buf.duration : 0);
    breathSrc = s;
  };
  master.connect(destination);
  const slots: Slot[] = REED_PIPE_PANS.map((_, index) => {
    const breath = ac.createGain();
    breath.connect(sum);
    return { index, breath, pipe: null, breathUntil: -Infinity, phase: rnd() * Math.PI * 2 };
  });
  const retiring = new Set<Pipe>();
  let awake = false, paused = false, disposed = false, melody = false, kento = 0;
  let last: ReedAirTarget | null = null;

  const breathAt = (s: Slot, t: number) => 1 + REED_BREATH_DEPTH * Math.sin((2 * Math.PI * t) / REED_BREATH_PERIODS[s.index] + s.phase);

  const freePipe = (pipe: Pipe) => {
    for (const { osc, pan } of pipe.voices) {
      osc.onended = null;
      disconnect([osc, pan]);
    }
    disconnect([pipe.amp]);
    retiring.delete(pipe);
  };
  const startPipe = (slot: Slot, f: number, at: number, fadeSec: number): Pipe => {
    const amp = ac.createGain(), wave = reedWave(ac, f), centre = reedPipePan(slot.index, f);
    const pair = f >= REED_LOW_MONO_HZ;
    // Both panners feed the same envelope. A retiring pipe keeps its own stereo position through the fade.
    const voices = (pair ? [-1, 1] : [0]).map((side) => {
      const osc = ac.createOscillator(), pan = ac.createStereoPanner();
      const offset = side * REED_UNISON_CENTS;
      osc.setPeriodicWave(wave);
      osc.frequency.value = f;
      osc.detune.value = offset;
      pan.pan.value = Math.max(-0.88, Math.min(0.88, centre + side * 0.14));
      osc.connect(pan).connect(amp);
      return { osc, pan, offset };
    });
    const w = reedPipeWeight(f) * (pair ? Math.SQRT1_2 : 1);
    if (fadeSec > 0) { amp.gain.setValueAtTime(0, at); amp.gain.linearRampToValueAtTime(w, at + fadeSec); }
    else amp.gain.setValueAtTime(w, at);
    amp.connect(slot.breath);
    const pipe: Pipe = {
      voices, amp, freq: f, start: at, stopAt: Infinity, detune: 0,
      ampRamp: { t0: at, t1: at + fadeSec, v0: fadeSec > 0 ? 0 : w, v1: w },
    };
    let open = voices.length;
    for (const { osc } of voices) {
      osc.onended = () => { if (--open === 0) freePipe(pipe); };
      osc.start(at);
    }
    return pipe;
  };
  const stopPipe = (pipe: Pipe, at: number) => {
    // Calling stop again replaces the previous stop time, even for a cancelled future start.
    if (at >= pipe.stopAt) return;
    pipe.stopAt = at;
    retiring.add(pipe);
    for (const { osc } of pipe.voices) {
      try { osc.stop(at); } catch { /* already stopped */ }
    }
  };
  const retirePipe = (pipe: Pipe, at: number, fadeSec: number) => {
    if (at <= pipe.start) { stopPipe(pipe, at); return; }
    holdRamp(pipe.amp.gain, pipe.ampRamp, at);
    const from = rampAt(pipe.ampRamp, at);
    pipe.amp.gain.linearRampToValueAtTime(0, at + fadeSec);
    pipe.ampRamp = { t0: at, t1: at + fadeSec, v0: from, v1: 0 };
    stopPipe(pipe, at + fadeSec + 0.05);
  };

  /** Prefer a colour above the lowest note, falling back to the top note of a bare fifth or octave. */
  const colourSlot = (): Slot | null => {
    const live = slots.filter((s): s is Slot & { pipe: Pipe } => !!s.pipe).sort((a, b) => a.pipe.freq - b.pipe.freq);
    if (live.length < 2) return null;
    for (let i = live.length - 1; i >= 1; i--) {
      const pc = Math.round(12 * Math.log2(live[i].pipe.freq / live[0].pipe.freq)) % 12;
      if (pc !== 0 && pc !== 7) return live[i];
    }
    return live[live.length - 1];
  };
  const applyKento = (at: number) => {
    const colour = colourSlot();
    for (const s of slots) {
      if (!s.pipe) continue;
      const want = s === colour ? kento : 0;
      if (want === s.pipe.detune) continue;
      s.pipe.detune = want;
      for (const { osc, offset } of s.pipe.voices) retarget(osc.detune, offset + want, at, 0.6);
    }
  };

  // A single setValueCurveAtTime cannot be interrupted mid-bloom on browsers without cancelAndHoldAtTime.
  const bloom: Ramp[] = [];
  // After the bloom: a glide toward v1 (tau > 0), or a release from v0 that reaches silence at t1.
  let curve = { v0: 0, v1: 0, t0: 0, t1: 0, tau: 0 };
  const masterAt = (t: number): number => {
    const r = bloom.find((r) => r.t1 >= t) ?? bloom.at(-1);
    if (r) return rampAt(r, t);
    const { v0, v1, t0, t1, tau } = curve;
    if (t <= t0) return v0;
    if (tau > 0) return v1 + (v0 - v1) * Math.exp((t0 - t) / tau);
    return t >= t1 ? 0 : v0 > FLOOR ? v0 * (FLOOR / v0) ** ((t - t0) / (t1 - t0)) : v0 * (1 - (t - t0) / (t1 - t0));
  };
  const holdMaster = (t: number): number => {
    const r = bloom.find((r) => r.t1 >= t) ?? bloom.at(-1), held = masterAt(t);
    const p = master.gain as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
    if (r) holdRamp(p, r, t);
    else if (typeof p.cancelAndHoldAtTime === "function") p.cancelAndHoldAtTime(t);
    else {
      // the model, never `.value`: `t` may lie ahead, and the cancel drops a release's whole ramp
      p.cancelScheduledValues(t);
      if (!curve.tau && curve.v0 > FLOOR && t > curve.t0 && t < curve.t1) p.exponentialRampToValueAtTime(held, t);
      else p.setValueAtTime(held, t);
    }
    bloom.length = 0;
    return held;
  };
  const release = (t: number, sec: number) => {
    const held = holdMaster(t);
    curve = { v0: held, v1: 0, t0: t, t1: t + sec, tau: 0 };
    chorus?.pause(t + sec);
    if (held <= FLOOR) {
      master.gain.setValueAtTime(Math.max(0, held), t);
      master.gain.linearRampToValueAtTime(0, t + sec);
    } else {
      master.gain.exponentialRampToValueAtTime(FLOOR, t + sec);
      master.gain.setValueAtTime(0, t + sec);
    }
    for (const s of slots) {
      if (!s.pipe) continue;
      stopPipe(s.pipe, t + sec + 0.05);
      s.pipe = null;
    }
    stopBreath(t + sec + 0.05);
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
    const t0 = t + REED_WAKE_DELAY_SEC;
    chorus?.start();
    // silence whatever is still fading, then bloom from zero
    bloom.push({ t0: t, t1: t0, v0: holdMaster(t), v1: 0 });
    master.gain.linearRampToValueAtTime(0, t0);
    for (const p of [...retiring]) retirePipe(p, t, REED_WAKE_DELAY_SEC);
    stopBreath(t0);
    startBreath(t0);
    for (let i = 1; i <= 32; i++) {
      const prev = bloom.at(-1)!, t1 = t0 + REED_BLOOM_SEC * i / 32;
      const v1 = level * Math.sin(Math.PI * i / 64) ** 2;
      master.gain.linearRampToValueAtTime(v1, t1);
      bloom.push({ t0: prev.t1, t1, v0: prev.v1, v1 });
    }
    const at = spread(freqs.length);
    freqs.forEach((f, i) => {
      const slot = slots[at[i]];
      slot.pipe = startPipe(slot, f, t0, 0);
    });
    awake = true;
  };

  const move = (freqs: number[], level: number, T: number, t: number) => {
    curve = { v0: holdMaster(t), v1: level, t0: t, t1: Infinity, tau: T / 3 };
    master.gain.setTargetAtTime(level, t, T / 3);
    const todo: number[] = [];
    const held = new Set<Slot>();
    for (const f of freqs) {
      const s = slots.find((x) => x.pipe && !held.has(x) && Math.abs(1200 * Math.log2(f / x.pipe.freq)) < SAME_CENTS);
      if (s) held.add(s); else todo.push(f);
    }
    const free = slots.filter((s) => !held.has(s));
    let k = 0, offset = 0;
    const nextStagger = () => { const o = k++ === 0 ? 0 : (offset += 0.18 + 0.2 * rnd()); return o; };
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
      const t = Math.max(at < Infinity ? at : 0, ac.currentTime);
      const freqs = sanitize(target.freqsHz), level = Math.max(0, target.gain) * REED_AIR_GAIN_SCALE;
      if (!target.active || !(level > 0 && level < Infinity) || freqs.length === 0) {
        if (awake) release(t, REED_RELEASE_SEC);
        return;
      }
      const T = Math.max(0.1, target.transitionSec! < Infinity ? target.transitionSec! : REED_TRANSITION_SEC);
      for (const seat of seats) seat.target(reedSeatHz(target.darkness), t, T / 3);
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
      if (awake && !paused) for (const seat of seats) seat.update(now, until);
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
      for (const p of retiring) stopPipe(p, ac.currentTime + 0.25);
      stopBreath(ac.currentTime + 0.25);
      // a release still ringing is faded too: its pipes stop in 0.25 s, long before its own ramp would end
      if (awake || retiring.size || retiringBreath.size) release(ac.currentTime, 0.2);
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
        stopPipe(p, ac.currentTime);
        freePipe(p);
      }
      chorus?.dispose();
      stopBreath();
      disconnect([sum, hpf, pocket, ...seatNodes, ...breathNodes, duck, master, ...slots.map((s) => s.breath)]);
      awake = false;
    },
    pipes: () => slots.filter((s) => s.pipe).map((s) => ({ slot: s.index, freqHz: (s.pipe as Pipe).freq, detuneCents: (s.pipe as Pipe).detune })),
  };
  return self;
}
