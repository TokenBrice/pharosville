/**
 * Phase 3's recovery One Third (F♯6, reserved), 0 B PCM: a live 1468.3 / 1469.0 Hz pair (0.7 Hz beat) and a
 * −24 dB 2936.6 Hz overtone, 18 ms attack, 6.5 s decay. Shared by the music (struck-bronze re-exports it) and the
 * ambience's cue bus. It imports nothing from `synth/` so the ambience never pulls a voice bank in with it.
 */

import { ONE_THIRD_HZ } from "../music/music-clock";
import type { SynthVoice } from "../synth/silk-pluck";
import type { VoiceLane } from "./mix";
import type { VoicePool } from "./voices";

export { ONE_THIRD_HZ };
export const ONE_THIRD_BEAT_HZ = 0.7;
export const ONE_THIRD_SEC = 6.5;
export const ONE_THIRD_GAIN_SCALE = 0.14;

export interface OneThirdOptions { readonly gain?: number }

/**
 * Arm a live one-shot (the silk pluck's `armOneShot` contract, without importing its module): once every source
 * has ended every node is disconnected; `stop(at)` fades `out` over 30 ms and stops the sources.
 */
export function armLive(
  ac: BaseAudioContext, sources: readonly AudioScheduledSourceNode[], nodes: AudioNode[], out: GainNode, stopAt: number,
): SynthVoice {
  let open = sources.length, done = false;
  const release = () => { if (!done) { done = true; for (const n of nodes) { try { n.disconnect(); } catch { /* gone */ } } } };
  for (const s of sources) s.onended = () => { if (--open <= 0) release(); };
  const voice: SynthVoice = {
    stopAt, nodes, gain: out, source: sources[0]!,
    stop(at?: number) {
      const t = Math.max(at ?? ac.currentTime, ac.currentTime);
      if (done || t >= voice.stopAt) return;
      try {
        const p = out.gain as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
        if (typeof p.cancelAndHoldAtTime === "function") p.cancelAndHoldAtTime(t);
        else { p.cancelScheduledValues(t); p.setValueAtTime(p.value, t); }
        p.linearRampToValueAtTime(0, t + 0.03);
      } catch { /* ignore */ }
      const end = t + 0.035;
      for (const s of sources) { try { s.stop(end); } catch { /* not started */ } }
      voice.stopAt = end;
    },
  };
  return voice;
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

const osc = (ac: BaseAudioContext, hz: number) => { const o = ac.createOscillator(); o.frequency.value = hz; return o; };

/** The One Third at `at` into `destination` (null when silent or mistimed). */
export function triggerOneThird(ac: BaseAudioContext, at: number, destination: AudioNode, opts: OneThirdOptions = {}): SynthVoice | null {
  const level = ONE_THIRD_GAIN_SCALE * Math.max(0, Number.isFinite(opts.gain) ? (opts.gain as number) : 1);
  if (!(level > 0) || !Number.isFinite(at)) return null;
  const start = Math.max(at, ac.currentTime), end = start + ONE_THIRD_SEC, stopAt = end + 0.005;
  const a = osc(ac, ONE_THIRD_HZ), b = osc(ac, ONE_THIRD_HZ + ONE_THIRD_BEAT_HZ), c = osc(ac, 2 * ONE_THIRD_HZ);
  const over = ac.createGain(), env = ac.createGain(), out = ac.createGain();
  over.gain.value = 10 ** (-24 / 20);
  env.gain.setValueAtTime(0, start);
  env.gain.linearRampToValueAtTime(0.5, start + 0.018);
  env.gain.setTargetAtTime(0, start + 0.018, ONE_THIRD_SEC / 6.908);
  out.gain.setValueAtTime(level, start);
  out.gain.setValueAtTime(level, Math.max(start, end - 0.15));
  out.gain.linearRampToValueAtTime(0, end);
  a.connect(env); b.connect(env); c.connect(over).connect(env);
  env.connect(out).connect(destination);
  for (const s of [a, b, c]) { s.start(start); s.stop(stopAt); }
  return armLive(ac, [a, b, c], [a, b, c, over, env, out], out, stopAt);
}
