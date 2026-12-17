/**
 * Honest-Q biquad helpers.
 *
 * W3C Web Audio (BiquadFilterNode, "Filters characteristics"): for `lowpass` and `highpass` the `Q` attribute
 * is in **dB**, used as `alpha = sin(w0) / (2 * 10^(Q/20))`. The node's default `Q = 1` therefore means a
 * linear Q of 10^(1/20) = 1.122 — a +1 dB resonant bump, not a flat filter. A maximally flat (Butterworth)
 * 2nd-order section needs linear Q = 1/sqrt(2), i.e. `Q = 20·log10(1/sqrt(2)) = -3.0103 dB`, which puts the
 * cutoff exactly at -3.01 dB with no peak.
 *
 * `bandpass`, `notch`, `allpass` and `peaking` use a **linear** Q (`alpha = sin(w0) / (2Q)`), and the shelves
 * ignore Q entirely (slope S = 1). Every helper below states which convention it uses.
 */

/** Butterworth Q for Web Audio lowpass/highpass, in dB: 20·log10(1/√2). */
export const BUTTERWORTH_Q_DB = -3.010299956639812;
/** Butterworth Q as a linear factor (for peaking/bandpass maths and offline models). */
export const BUTTERWORTH_Q = Math.SQRT1_2;

const setNow = (param: AudioParam, value: number) => { param.value = value; };

function make(ac: BaseAudioContext, type: BiquadFilterType, hz: number, q: number, gainDb = 0): BiquadFilterNode {
  const f = ac.createBiquadFilter();
  f.type = type;
  setNow(f.frequency, hz);
  setNow(f.Q, q);
  setNow(f.gain, gainDb);
  return f;
}

/** 2nd-order lowpass; `qDb` is the Web Audio dB Q (default: Butterworth, flat). */
export const createLowpass = (ac: BaseAudioContext, hz: number, qDb = BUTTERWORTH_Q_DB) => make(ac, "lowpass", hz, qDb);
/** 2nd-order highpass; `qDb` is the Web Audio dB Q (default: Butterworth, flat). */
export const createHighpass = (ac: BaseAudioContext, hz: number, qDb = BUTTERWORTH_Q_DB) => make(ac, "highpass", hz, qDb);
/** Constant 0 dB peak bandpass; `q` is LINEAR. */
export const createBandpass = (ac: BaseAudioContext, hz: number, q = 1) => make(ac, "bandpass", hz, q);
/** Peaking EQ; `q` is LINEAR bandwidth Q. */
export const createPeaking = (ac: BaseAudioContext, hz: number, q: number, gainDb: number) => make(ac, "peaking", hz, q, gainDb);
/** Low shelf (S = 1; Q unused). */
export const createLowShelf = (ac: BaseAudioContext, hz: number, gainDb: number) => make(ac, "lowshelf", hz, 0, gainDb);
/** High shelf (S = 1; Q unused). */
export const createHighShelf = (ac: BaseAudioContext, hz: number, gainDb: number) => make(ac, "highshelf", hz, 0, gainDb);

/**
 * Offline model of a Web Audio lowpass/highpass magnitude (spec formulas, `Q` in dB), in dB at `f`.
 * Used by tests and the mix report to check the graph's EQ without a browser.
 */
export function passMagnitudeDb(type: "lowpass" | "highpass", f: number, fc: number, qDb: number, sampleRate: number): number {
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const alpha = Math.sin(w0) / (2 * 10 ** (qDb / 20));
  const cw = Math.cos(w0);
  const b1 = type === "lowpass" ? 1 - cw : -(1 + cw);
  const b0 = type === "lowpass" ? (1 - cw) / 2 : (1 + cw) / 2;
  const b2 = b0;
  const a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
  const w = (2 * Math.PI * f) / sampleRate;
  const re = (b: [number, number, number]) => b[0] + b[1] * Math.cos(w) + b[2] * Math.cos(2 * w);
  const im = (b: [number, number, number]) => -(b[1] * Math.sin(w) + b[2] * Math.sin(2 * w));
  const nb: [number, number, number] = [b0, b1, b2];
  const da: [number, number, number] = [a0, a1, a2];
  const num = Math.hypot(re(nb), im(nb));
  const den = Math.hypot(re(da), im(da));
  return 20 * Math.log10(num / den);
}
