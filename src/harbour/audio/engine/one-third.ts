/** A rising glass-bronze recovery bloom shared by music and ambience. Live synthesis, zero PCM. */

import { armOneShot, sine, type SynthVoice } from "../synth/voice";
import type { VoiceLane } from "./mix";
import type { VoicePool } from "./voices";

/** The One Third: the just major third over D4's fifth harmonic, 5 · D4 = 1468.3 Hz (F♯6). Recovery only. */
export const ONE_THIRD_HZ = 5 * 293.66;
export const ONE_THIRD_BEAT_HZ = 0.7;
export const ONE_THIRD_BLOOM_HZ: readonly number[] = [293.66, 440.0, 659.26, 739.99, 880.0];
export const ONE_THIRD_SEC = 7.6;
export const ONE_THIRD_GAIN_SCALE = 0.14;

export interface OneThirdOptions {
  readonly gain?: number;
  /** Every bloom partial at the centre (reduced motion, auditions): no pan spread drifting across the image. */
  readonly centred?: boolean;
}

/** Into `pool`'s `lane` (when there is a pool): a refused voice is stopped at once; its own release still runs. */
export function admitLive(pool: VoicePool | undefined, v: SynthVoice, lane: VoiceLane, priority: number, at: number): SynthVoice | null {
  if (!pool) return v;
  const own = v.source.onended;
  const pooled = pool.admit({ lane, priority, startedAt: at, expectedEnd: v.stopAt, gainNode: v.gain, nodes: v.nodes, source: v.source, stop: (t) => v.stop(t) });
  if (!pooled) { v.stop(); return null; }
  const poolEnded = v.source.onended;
  v.source.onended = function (this: AudioScheduledSourceNode, ev: Event) { own?.call(this, ev); poolEnded?.call(this, ev); };
  return v;
}

/** The One Third at `at` into `destination` (null when silent or mistimed). */
export function triggerOneThird(ac: BaseAudioContext, at: number, destination: AudioNode, opts: OneThirdOptions = {}): SynthVoice | null {
  const level = ONE_THIRD_GAIN_SCALE * Math.max(0, Number.isFinite(opts.gain) ? (opts.gain as number) : 1);
  if (!(level > 0) || !Number.isFinite(at)) return null;
  const start = Math.max(at, ac.currentTime), end = start + ONE_THIRD_SEC, stopAt = end + 0.005;
  const offsets = [0, 0.36, 0.76, 1.18, 1.60];
  const pans = [-0.28, -0.12, 0, 0.16, 0.30];
  const out = ac.createGain();
  out.gain.value = 0; // a voice retracted before its onset must not open at the node's default 1
  out.gain.setValueAtTime(level, start);
  out.gain.setValueAtTime(level, end - 0.15);
  out.gain.linearRampToValueAtTime(0, end);
  out.connect(destination);
  const sources: OscillatorNode[] = [];
  const nodes: AudioNode[] = [out];
  ONE_THIRD_BLOOM_HZ.forEach((f, i) => {
    const t = start + offsets[i];
    const a = sine(ac, f), b = sine(ac, f + 0.6 + 0.05 * i), c = sine(ac, 2 * f);
    const over = ac.createGain(), env = ac.createGain();
    over.gain.value = 10 ** (-22 / 20);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.5, t + 0.022);
    env.gain.setTargetAtTime(0, t + 0.022, 6.0 / 6.908);
    a.connect(env); b.connect(env); c.connect(over).connect(env);
    if (typeof ac.createStereoPanner === "function") {
      const pan = ac.createStereoPanner();
      pan.pan.value = opts.centred ? 0 : pans[i]!;
      env.connect(pan).connect(out);
      nodes.push(pan);
    } else env.connect(out);
    sources.push(a, b, c);
    nodes.push(a, b, c, over, env);
    // The voice pool tracks the first source. Keep all sources alive through the final release.
    for (const s of [a, b, c]) { s.start(t); s.stop(stopAt); }
  });
  return armOneShot(ac, sources, nodes, out, stopAt);
}
