/**
 * The one-shot voice contract every procedural and sampled voice returns (`SynthVoice`), with the live nodes and
 * envelopes they are built from: velocity law, placed pan, param holds, sources and the arm/retract lifecycle.
 */

import { clamp01 } from "../engine/mix";
import { place } from "../engine/spatial";

/** The lattice root D3 (D3 · 3^a · 2^b; A4 = 3/2 · D4). */
export const SILK_D3_HZ = 146.83;

/** What every one-shot procedural voice returns: enough for VoicePool to track and retract it. */
export interface SynthVoice {
  /** Context time the voice's sources are scheduled to stop (moves earlier on `stop`). */
  stopAt: number;
  /** Every node the voice created (all disconnected once its sources end). */
  readonly nodes: AudioNode[];
  /** The voice's output gain (velocity × gainScale): the node a retract fades. */
  readonly gain: GainNode;
  /** The primary source (VoicePool's `source`). */
  readonly source: AudioScheduledSourceNode;
  /** Retract: a 30 ms fade to zero from `at` (default now), then stop every source. */
  stop(at?: number): void;
}

/** Velocity law shared by every voice: gain = clamp01(vel)^1.6. */
export const velocityGain = (vel: number): number => Math.pow(clamp01(Number.isFinite(vel) ? vel : 0), 1.6);

export const VOICE_STOP_FADE_SEC = 0.03;

/** A pan for a voice at fundamental `f0Hz`, folded toward centre below 250 Hz by `place()`. */
export function placedPanner(ac: BaseAudioContext, pan: number, f0Hz: number): StereoPannerNode {
  const pn = ac.createStereoPanner();
  pn.pan.value = place({ pan, distanceNorm: 0, f0Hz }).pan;
  return pn;
}

/**
 * Hold an AudioParam's trajectory at `t` (cancelAndHoldAtTime where supported; elsewhere cancel and pin the
 * param's current value, which is exact when `t` is now).
 */
export function holdParam(p: AudioParam, t: number): void {
  const q = p as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (typeof q.cancelAndHoldAtTime === "function") q.cancelAndHoldAtTime(t);
  else {
    const level = p.value; // read first: the cancel reverts it to the anchor before the ramp
    p.cancelScheduledValues(t);
    p.setValueAtTime(level, t);
  }
}

/** Glide a param that only ever receives setTargetAtTime events: no reliance on its current `value`. */
export function retarget(p: AudioParam, value: number, t: number, tau: number): void {
  p.cancelScheduledValues(t);
  p.setTargetAtTime(value, t, tau);
}

/**
 * Arm a one-shot: once EVERY source has ended, every node is disconnected (idempotent). Sources must already be
 * started and scheduled to stop at `stopAt`, or at their own earlier `ends[i]` (a retract never extends one).
 */
export function armOneShot(
  ac: BaseAudioContext, sources: readonly AudioScheduledSourceNode[], nodes: AudioNode[], out: GainNode, stopAt: number,
  ends?: readonly number[],
): SynthVoice {
  let open = sources.length, done = false;
  const release = () => {
    if (done) return;
    done = true;
    for (const n of nodes) { try { n.disconnect(); } catch { /* already gone */ } }
  };
  for (const s of sources) s.onended = () => { if (--open <= 0) release(); };
  const voice: SynthVoice = {
    stopAt,
    nodes,
    gain: out,
    source: sources[0],
    stop(at?: number) {
      const t = Math.max(at || 0, ac.currentTime);
      if (done || t >= voice.stopAt) return;
      try {
        holdParam(out.gain, t);
        out.gain.linearRampToValueAtTime(0, t + VOICE_STOP_FADE_SEC);
      } catch { /* ignore */ }
      const end = Math.min(voice.stopAt, t + VOICE_STOP_FADE_SEC + 0.005);
      sources.forEach((s, i) => { try { s.stop(Math.min(end, ends?.[i] ?? end)); } catch { /* not started */ } });
      voice.stopAt = end;
    },
  };
  return voice;
}

/** Per-context cache (PeriodicWaves, shared buffers). */
export function contextCache<V>(store: WeakMap<BaseAudioContext, Map<number, V>>, ac: BaseAudioContext): Map<number, V> {
  let m = store.get(ac);
  if (!m) { m = new Map(); store.set(ac, m); }
  return m;
}

/** Quarter-semitone cache key, and the pitch it stands for. */
export const waveKey = (f: number): number => Math.round(48 * Math.log2(f / 440));
export const waveKeyHz = (key: number): number => 440 * Math.pow(2, key / 48);

/** The unnormalised PeriodicWave with harmonics 1..n at `amps()`, built once per context and `key`. */
export function harmonicWave(
  store: WeakMap<BaseAudioContext, Map<number, PeriodicWave>>, ac: BaseAudioContext, key: number, amps: () => ArrayLike<number>,
): PeriodicWave {
  const cache = contextCache(store, ac);
  let w = cache.get(key);
  if (!w) {
    const h = amps(), im = new Float32Array(h.length + 1);
    im.set(h, 1);
    w = ac.createPeriodicWave(new Float32Array(im.length), im, { disableNormalization: true });
    cache.set(key, w);
  }
  return w;
}

/** A sine oscillator at `hz`. */
export function sine(ac: BaseAudioContext, hz: number): OscillatorNode {
  const o = ac.createOscillator();
  o.frequency.value = hz;
  return o;
}

/** An output gain holding `level` from `start`, fading linearly to exact zero over the last `fade` s before `end`. */
export function fadeGain(ac: BaseAudioContext, level: number, start: number, end: number, fade: number): GainNode {
  const g = ac.createGain();
  g.gain.value = 0;
  g.gain.setValueAtTime(level, start);
  g.gain.setValueAtTime(level, Math.max(start, end - fade));
  g.gain.linearRampToValueAtTime(0, end);
  return g;
}

/** 0 → `peak` over `attack`, then an exponential decay to −60 dB over `t60` from `decayAt`. */
export function decayEnv(ac: BaseAudioContext, start: number, attack: number, t60: number, peak = 1, decayAt = start + attack): GainNode {
  const g = ac.createGain();
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(peak, start + attack);
  g.gain.setTargetAtTime(0, decayAt, t60 / 6.908);
  return g;
}

/** A buffer source replaying `buf` at `rate`. */
export function bufferSource(ac: BaseAudioContext, buf: AudioBuffer, rate: number): AudioBufferSourceNode {
  const s = ac.createBufferSource();
  s.buffer = buf;
  s.playbackRate.value = rate;
  return s;
}
