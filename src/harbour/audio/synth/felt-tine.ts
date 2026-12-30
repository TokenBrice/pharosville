/** Felt piano, D3–D6. Two beating strings share one wave and a short, filtered pink hammer strike. */
import { createBandpass, createHighpass, createLowpass } from "../engine/filters";
import { sharedPinkBuffer } from "./baren";
import { clamp01 } from "./kit";
import { armOneShot, placedPanner, velocityGain, type SynthVoice } from "./silk-pluck";

export const FELT_TINE_GAIN_SCALE = 0.165;
export const FELT_TINE_PAN_MIN = -0.45;
export const FELT_TINE_PAN_MAX = 0.5;
export const FELT_TINE_MAX_SEC = 6;
export const FELT_TINE_FADE_SEC = 0.05;

export const feltTineT60 = (f: number): number => 3.5 * Math.pow(f / 262, -0.5);
/** Hammer intensity, tapering above the middle register. */
export const feltTineIndex = (f: number, vel: number): number => (0.6 + 1.4 * clamp01(vel)) * Math.min(1, 600 / f);
export const feltTineSeatHz = (f: number): number => Math.min(2600, 6.5 * f);
export const feltTineHpfHz = (f: number): number => Math.max(40, 0.4 * f);

const WAVES = new WeakMap<BaseAudioContext, PeriodicWave>();
function feltWave(ac: BaseAudioContext): PeriodicWave {
  let wave = WAVES.get(ac);
  if (!wave) {
    // PeriodicWave bins are harmonic. Weight them at a stiff string's stretched
    // partial frequencies, so the felt damps the upper modes a little faster.
    const im = new Float32Array(11);
    for (let k = 1; k < im.length; k++) im[k] = (k * Math.sqrt(1 + 0.002 * (k * k - 1))) ** -1.7;
    wave = ac.createPeriodicWave(new Float32Array(im.length), im, { disableNormalization: true });
    WAVES.set(ac, wave);
  }
  return wave;
}

export interface FeltTineOptions {
  /** Centre of the keyboard, before register tilt and bass fold. */
  readonly pan?: number;
  readonly orn?: "s" | "h" | "p" | "r";
  readonly destination: AudioNode;
}

export function triggerFeltTine(
  ac: BaseAudioContext, at: number, freqHz: number, dur: number, vel: number, opts: FeltTineOptions,
): SynthVoice | null {
  if (!(freqHz > 0) || !Number.isFinite(freqHz) || !Number.isFinite(at)) return null;
  const harmonic = opts.orn === "h", f = harmonic ? 2 * freqHz : freqHz, v = clamp01(vel);
  // The closing seat also attenuates the fundamental in the upper octave.
  const trim = Math.min(1.4, Math.max(1, (freqHz / 520) ** 0.4));
  const level = velocityGain(v) * FELT_TINE_GAIN_SCALE * trim * (harmonic ? 0.5 : 1);
  if (!(level > 0)) return null;
  const start = Math.max(at, ac.currentTime), attack = start + 0.044 - 0.01 * v;
  const safeDur = Number.isFinite(dur) ? dur : 0.05;
  const end = start + Math.min(Math.max(0.05, safeDur) + 2.5, FELT_TINE_MAX_SEC), stopAt = end + 0.005;
  const env = ac.createGain();
  env.gain.setValueAtTime(0, start);
  env.gain.linearRampToValueAtTime(1, attack);
  env.gain.setTargetAtTime(0.42, attack, 0.4);
  env.gain.setTargetAtTime(0, attack + 1.2, feltTineT60(f) / 6.908);
  const hp = createHighpass(ac, feltTineHpfHz(f));
  const open = feltTineSeatHz(f) * (harmonic ? 0.7 : 1);
  const lp = createLowpass(ac, open);
  lp.frequency.setValueAtTime(open, start);
  lp.frequency.exponentialRampToValueAtTime(Math.min(850, 2.8 * f), start + 0.32 + 0.23 * v);
  const out = ac.createGain();
  out.gain.value = 0;
  out.gain.setValueAtTime(level, start);
  out.gain.setValueAtTime(level, end - FELT_TINE_FADE_SEC);
  out.gain.linearRampToValueAtTime(0, end);
  const centre = opts.pan ?? 0;
  const pan = (Number.isFinite(centre) ? centre : 0) + 0.22 * Math.log2(f / 392);
  const pn = placedPanner(ac, Math.max(FELT_TINE_PAN_MIN, Math.min(FELT_TINE_PAN_MAX, pan)), f);
  env.connect(hp).connect(lp).connect(out).connect(pn).connect(opts.destination);

  const sources: AudioScheduledSourceNode[] = [], ends = [stopAt, stopAt, start + 0.02];
  const nodes: AudioNode[] = [env, hp, lp, out, pn];
  for (const cents of [-1.8, 1.8]) {
    const osc = ac.createOscillator();
    if (typeof ac.createPeriodicWave === "function" && typeof osc.setPeriodicWave === "function") osc.setPeriodicWave(feltWave(ac));
    osc.frequency.value = f;
    osc.detune.setValueAtTime(cents - (opts.orn === "s" ? 15 : 0), start);
    if (opts.orn === "s") osc.detune.linearRampToValueAtTime(cents, start + 0.09);
    osc.connect(env);
    osc.start(start);
    osc.stop(stopAt);
    sources.push(osc);
  }

  if (typeof ac.createBuffer === "function" && typeof ac.createBufferSource === "function") {
    const buf = sharedPinkBuffer(ac), noise = ac.createBufferSource();
    noise.buffer = buf;
    noise.loop = true;
    const thock = createLowpass(ac, 450), brush = createBandpass(ac, 1400, 1.2);
    const tip = ac.createGain(), puff = ac.createGain();
    tip.gain.value = 0.25;
    puff.gain.setValueAtTime(0, start);
    puff.gain.linearRampToValueAtTime(0.16 * feltTineIndex(f, v), start + 0.008);
    puff.gain.linearRampToValueAtTime(0, start + 0.02);
    noise.connect(thock).connect(puff);
    noise.connect(brush).connect(tip).connect(puff);
    puff.connect(hp);
    noise.start(start, buf.duration > 0 ? start % buf.duration : 0);
    noise.stop(start + 0.02);
    sources.push(noise);
    nodes.push(thock, brush, tip, puff);
  }
  return armOneShot(ac, sources, [...sources, ...nodes], out, stopAt, ends);
}
