/**
 * The sculpted acoustic beds (Phase 1B): the ground (ji) the harbour's figures are drawn on.
 *
 *   Bed A — Ōnami sea: a MONO brown core (LP 180 Hz, Butterworth) breathing on a 1.5 s surge / 4.5 s undertow
 *           swell, stereo-decorrelated foam (two reads of one pink loop half a cycle apart, HP 2 kHz → LP 4.5 kHz),
 *           surge-gated, and the far Shoals (LP 450 Hz) placed where they lie.
 *   Bed B — Matsukaze pine wind: a sub-gust (LP 140 Hz), the needle band (BP 1600 Hz, swept ±18 % by two
 *           co-prime slow drifts, frozen under reduced motion) and a quiet scale-locked formant (D6 fair → A6 storm).
 *   Bed C — rain on stone and water, driven ONLY by rain × precipGate: a fine hiss (BP 4.2 kHz, under the
 *           12 kHz rain loop's 6 kHz Nyquist) capped −12 dB inside the bed,
 *           a baked droplet loop, the land patter.
 *   Bed D — Taki waterfalls: two decorrelated reads into a falling sheet (BP 900 Hz, placed, behind a distance
 *           lowpass) and a plunge (LP 220 Hz, centred, carrying the storm); built only while a fall is in earshot.
 *   Wreck Cove breath (D3) and the Burn's breath; the stale-data foghorn (D2 + A2) and the Pharos beam breath
 *   (D3 A3 D4 A4, pure 3-limit) into the cue destination.
 *
 * The NoisePool's loops arrive as a BedNoiseSet. Each voice uses a few native nodes. The level model
 * (bedLevels + estimateBedLufs) uses the same gains and filters as the graph.
 */

import { FOAM_STEREO_OFFSET_SEC } from "../engine/noise-pool";
import { NOISE_RMS, Svf, TAU, makeRng, minnaertBubble } from "../synth/kit";

export interface BedNoiseSet {
  readonly seaBrown: AudioBuffer;
  readonly windLowBrown: AudioBuffer;
  readonly foamPink: AudioBuffer;
  readonly windPink: AudioBuffer;
  readonly rainPink: AudioBuffer;
}

export interface BedInputs {
  seaAmp: number; seaCaps: number; seaAvailable: boolean;
  shore: number; shorePan: number; reef: number; reefPan: number;
  reserve: number; cove: number; covePan: number;
  windNow: number; windPan: number; gust: number;
  rain: number; snow: number; precipGate: number; land: number;
  waterfall: number; waterfallPan: number;
  garden?: number;
  burn: number; burnPan: number; burnRate: number;
  fire: number; firePan: number;
  fog: number; night: number; storm: number; zoom: number;
  reduced: boolean; lean: boolean;
  formantHz?: number; // scale-locked Matsukaze formant (default D6 1174.66 Hz fair / A6 1760 Hz storm)
}

export interface BedDestinations { ambience: AudioNode; cue: AudioNode }

// ---------------------------------------------------------------------------------------------------------
// pitch: the harbour's key, pure 3-limit on D
// ---------------------------------------------------------------------------------------------------------

export const D4 = 293.66;
export const D2 = D4 / 4;              // 73.415
export const A2 = D2 * 1.5;            // 110.12 (exact 3:2)
export const D3 = D4 / 2;              // 146.83
export const A3 = D4 * 0.75;           // 220.245
export const A4 = D4 * 1.5;            // 440.49
export const D6 = D4 * 4;              // 1174.64
export const A6 = 1760;
/** The Pharos breath: D3 A3 D4 A4, two thirds of its energy in the upper octave (which small speakers carry). */
export const BEAM_BREATH: ReadonlyArray<readonly [number, number]> = [[D3, 0.2], [A3, 0.15], [D4, 0.4], [A4, 0.24]];
export const BEAM_BREATH_SEC = 5.9;
export const BEAM_BREATH_PEAK = 0.063;

// ---------------------------------------------------------------------------------------------------------
// filters (shared by the graph and the level model). Web Audio semantics: lowpass/highpass Q is in dB.
// ---------------------------------------------------------------------------------------------------------

type FType = "lowpass" | "highpass" | "bandpass";
type Filt = readonly [FType, number, number];
const BUTTER_DB = -3.01;
const F = {
  seaCore: ["lowpass", 180, BUTTER_DB],
  foamHp: ["highpass", 2000, BUTTER_DB],
  foamLp: ["lowpass", 4500, BUTTER_DB],
  shoals: ["lowpass", 450, BUTTER_DB],
  subGust: ["lowpass", 140, BUTTER_DB],
  needle: ["bandpass", 1600, 1.2],
  formant: ["bandpass", D6, 8],
  // the rain loop is baked at 12 kHz (Nyquist 6 kHz): the hiss band sits well inside it
  rainHiss: ["bandpass", 4200, 0.9],
  land: ["lowpass", 2200, BUTTER_DB],
  takiSheet: ["bandpass", 900, 0.7],
  takiPlunge: ["lowpass", 220, BUTTER_DB],
  cove: ["bandpass", D3, 4],
  burn: ["bandpass", 125, 1.4],
  horn: ["lowpass", 480, BUTTER_DB],
} as const satisfies Record<string, Filt>;

// ---------------------------------------------------------------------------------------------------------
// the level model
// ---------------------------------------------------------------------------------------------------------

const db = (x: number) => 10 ** (x / 20);
const c01 = (x: number) => (x <= 0 || !Number.isFinite(x) ? 0 : x >= 1 ? 1 : x);
/** Loudness grows fast through the first stresses and saturates toward danger (warning ≈ danger). */
const sat = (x: number) => 1 - (1 - x) * (1 - x);
const cpan = (x: number, w = 1) => Math.max(-w, Math.min(w, Number.isFinite(x) ? x : 0));
/** The garden shelters the listener from ocean surf by up to 9 dB. */
export const gardenSurfGain = (garden = 0) => db(-9 * c01(garden));

/** Bed reference amplitudes (unity output). Calibrated with estimateBedLufs against BED_SCENES. */
const A = {
  sea: 0.47, hush: 0.3, foam: 0.17, shoals: 0.55,
  sub: 0.394, needle: 0.0626,
  rainC: 0.088, taki: 0.15, cove: 0.5, burn: 0.45,
};
/** Mean-square of the swell gains over a cycle (sea core between FLOOR and 1; foam surge-gated). */
const SWELL_FLOOR = 0.62, FOAM_FLOOR = 0.18, SWELL_MS = 0.7, FOAM_MS = 0.42, HUSH_SWELL = 0.8;
/** The Bed C fine hiss never exceeds −12 dB of the bed's reference. */
export const RAIN_HISS_CAP_DB = -12;
/** The formant sits 18 dB under the needle band. */
export const FORMANT_UNDER_DB = -18;

export interface BedLevels {
  seaCore: number; foam: number; shoals: number;
  subGust: number; needle: number; formant: number;
  rainHiss: number; droplets: number; landPatter: number;
  taki: number; takiPlunge: number; coveBreath: number; burnBreath: number;
  formantHz: number; foamLpHz: number; takiLpHz: number;
}

/** The scale-locked formant for these inputs: D6 in fair weather, A6 in storms (or the caller's lock). */
export function formantTarget(i: BedInputs): number {
  if (i.formantHz !== undefined && i.formantHz > 0 && Number.isFinite(i.formantHz)) return i.formantHz;
  return c01(i.storm) >= 0.5 ? A6 : D6;
}

/** Every voice's target gain (linear) and the moving filter targets, from the inputs. Pure. */
export function bedLevels(i: BedInputs): BedLevels {
  const seaAmp = c01(i.seaAmp), wind = c01(i.windNow), storm = c01(i.storm);
  const sea = i.seaAvailable;
  const surf = gardenSurfGain(i.garden);
  const renderedRain = sat(c01(i.rain) * c01(i.precipGate));
  const needle = A.needle * Math.sqrt(wind) * (1 - 0.3 * c01(i.snow));
  const fall = c01(i.waterfall);
  const taki = fall < 0.01 || i.lean ? 0 : A.taki * fall * db(-3 * c01(i.night));
  return {
    // the storm grows the warm undertow and the sub-gust (never the bright static)
    seaCore: sea ? surf * A.sea * (0.34 + 0.66 * sat(seaAmp)) * (1 + 0.8 * sat(storm)) : A.hush,
    foam: sea ? surf * A.foam * (0.45 + 0.55 * sat(c01(i.seaCaps))) * (0.4 + 0.6 * c01(i.shore)) * db(-6 * c01(i.reserve)) * db(-4 * c01(i.cove)) : 0,
    shoals: sea ? surf * A.shoals * c01(i.reef) * (0.5 + 0.5 * seaAmp) * (1 - 0.3 * c01(i.zoom)) : 0,
    subGust: A.sub * (wind > 0 ? 0.05 + 0.95 * sat(wind) : 0) * (0.6 + 0.4 * sat(c01(i.gust))) * (1 + 0.5 * sat(storm)),
    needle,
    formant: i.lean ? 0 : A.needle * db(FORMANT_UNDER_DB) * wind * wind,
    rainHiss: A.rainC * db(RAIN_HISS_CAP_DB) * renderedRain,
    droplets: A.rainC * 0.45 * renderedRain,
    landPatter: A.rainC * 0.9 * renderedRain * (0.25 + 0.75 * c01(i.land)),
    // the sheet (placed); the plunge (centred, < 250 Hz) carries the storm's +3 dB
    taki: taki,
    takiPlunge: taki * db(3 * storm),
    coveBreath: A.cove * c01(i.cove),
    burnBreath: i.burnRate === 0 ? 0 : A.burn * c01(i.burn) * c01(i.burnRate),
    formantHz: formantTarget(i),
    foamLpHz: F.foamLp[1] * (1 - 0.35 * c01(i.fog)),
    takiLpHz: 900 + 1600 * fall,
  };
}

/** |H|² of a Web Audio biquad (RBJ cookbook as the spec defines it) at `f`, context rate `sr`. */
export function biquadPower(type: FType, f0: number, q: number, f: number, sr = 48000): number {
  const w0 = (TAU * Math.min(f0, sr * 0.49)) / sr, cw = Math.cos(w0), sw = Math.sin(w0);
  const alpha = type === "bandpass" ? sw / (2 * q) : sw / (2 * db(q));
  let b0: number, b1: number, b2: number;
  if (type === "lowpass") { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; }
  else if (type === "highpass") { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; }
  else { b0 = alpha; b1 = 0; b2 = -alpha; }
  return z2(b0, b1, b2, 1 + alpha, -2 * cw, 1 - alpha, (TAU * f) / sr);
}
function z2(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number, w: number): number {
  const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2), dr = a0 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
  return (nr * nr + ni * ni) / (dr * dr + di * di);
}
/** BS.1770 K-weighting |H|² at `f` (its 48 kHz coefficients). */
export function kWeight(f: number): number {
  const w = (TAU * f) / 48000;
  return z2(1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585, w)
    * z2(1, -2, 1, 1, -1.99004745483398, 0.99007225036621, w);
}

type Color = "brown" | "pink";
/** PSD shape of the baked loops (bakeNoiseLoop): brown leaks at 6 Hz, DC-blocked at 4 Hz; pink is 1/f. */
const psd = (c: Color, f: number) => (c === "pink" ? 1 / Math.max(f, 9) : (1 / (f * f + 36)) * ((f * f) / (f * f + 16)));
const GRID: readonly number[] = Array.from({ length: 480 }, (_, k) => 10 * Math.pow(2000, k / 479));   // 10 Hz … 20 kHz
const DLN = Math.log(2000) / 479;
const totalPower = (c: Color) => GRID.reduce((s, f) => s + psd(c, f) * f * DLN, 0);
const TOTAL = { brown: totalPower("brown"), pink: totalPower("pink") };

/** K-weighted mean-square of a NOISE_RMS loop of colour `c` through `filters` (unity gain). */
export function voicePower(c: Color, filters: readonly Filt[]): number {
  let s = 0;
  for (const f of GRID) {
    let h = psd(c, f) * kWeight(f);
    for (const [t, f0, q] of filters) h *= biquadPower(t, f0, q, f);
    s += h * f * DLN;
  }
  return (NOISE_RMS * NOISE_RMS * s) / TOTAL[c];
}

/** The droplet loop (Bed C): baked once, 5.3 s at 16 kHz mono (339 KB), RMS NOISE_RMS, its body near 2.2 kHz (K: +3.5 dB). */
export const DROPLET_SEC = 5.3, DROPLET_RATE = 16000;
const DROPLET_K = 10 ** (3.5 / 10);

export type BedVoice = keyof Omit<BedLevels, "formantHz" | "foamLpHz" | "takiLpHz">;
/** The voices above ~1.5 kHz (the "static" a storm must not grow into). */
export const BRIGHT_VOICES: readonly BedVoice[] = ["foam", "needle", "formant", "rainHiss", "droplets"];

/**
 * Model K-weighted mean-square of each voice at unity output (both channels summed), every voice mono into an
 * equal-power panner (mono loops; a stereo loop is trimmed to the same power where it is played).
 */
export function bedPowers(i: BedInputs): Record<BedVoice, number> {
  const l = bedLevels(i);
  return {
    seaCore: l.seaCore ** 2 * (i.seaAvailable ? SWELL_MS : HUSH_SWELL ** 2) * voicePower("brown", [F.seaCore]),
    foam: l.foam ** 2 * FOAM_MS * voicePower("pink", [F.foamHp, ["lowpass", l.foamLpHz, BUTTER_DB]]),
    shoals: l.shoals ** 2 * voicePower("brown", [F.shoals]),
    subGust: l.subGust ** 2 * voicePower("brown", [F.subGust]),
    needle: l.needle ** 2 * voicePower("pink", [F.needle]),
    formant: l.formant ** 2 * voicePower("pink", [["bandpass", l.formantHz, 8]]),
    rainHiss: l.rainHiss ** 2 * voicePower("pink", [F.rainHiss]),
    droplets: l.droplets ** 2 * NOISE_RMS ** 2 * DROPLET_K,
    landPatter: l.landPatter ** 2 * voicePower("pink", [F.land]),
    // Both independent reads contribute full power to each branch.
    taki: l.taki ** 2 * 2 * voicePower("pink", [F.takiSheet, ["lowpass", l.takiLpHz, BUTTER_DB]]),
    takiPlunge: l.takiPlunge ** 2 * 2 * voicePower("pink", [F.takiPlunge]),
    coveBreath: l.coveBreath ** 2 * voicePower("brown", [F.cove]),
    burnBreath: l.burnBreath ** 2 * voicePower("brown", [F.burn]),
  };
}

/** Model integrated loudness (LUFS) of the beds alone at unity output. */
export function estimateBedLufs(i: BedInputs): number {
  const p = Object.values(bedPowers(i)).reduce((s, v) => s + v, 0);
  return -0.691 + 10 * Math.log10(Math.max(p, 1e-20));
}

/**
 * Representative heart scenes (the level model's calibration points), on the real heart snapshot: the strand
 * at hand (shore 1), the falls in earshot (0.65), the Shoals far (0.17), the Burn idling (0.14) and the Pharos
 * fire faint (0.09). The DEWS bands move the weather (wind, gusts, rain, storm) over the SAME ordinary sea
 * (seaAmp 0.25): the sea state is its own axis (ROUGH_SEA_SCENE), never folded into the stress ladder.
 */
const SCENE_BASE: BedInputs = {
  seaAmp: 0.25, seaCaps: 0.1, seaAvailable: true, shore: 1, shorePan: 0, reef: 0.17, reefPan: 0.4,
  reserve: 0, cove: 0, covePan: 0, windNow: 0.2, windPan: 0, gust: 0.2,
  rain: 0, snow: 0, precipGate: 1, land: 0.4, waterfall: 0.65, waterfallPan: 0,
  burn: 0.14, burnPan: 0, burnRate: 0.5, fire: 0.09, firePan: 0,
  fog: 0, night: 0, storm: 0, zoom: 0.5, reduced: false, lean: false,
};
export type HeartScene = "calm" | "watch" | "alert" | "warning" | "danger";
export const BED_SCENES: Readonly<Record<HeartScene, BedInputs>> = {
  calm: SCENE_BASE,
  watch: { ...SCENE_BASE, windNow: 0.35, gust: 0.3, storm: 0.1 },
  alert: { ...SCENE_BASE, windNow: 0.55, gust: 0.45, rain: 0.3, storm: 0.35 },
  warning: { ...SCENE_BASE, windNow: 0.75, gust: 0.6, rain: 0.6, storm: 0.65 },
  danger: { ...SCENE_BASE, windNow: 0.95, gust: 0.8, rain: 0.85, storm: 0.95 },
};
export const BED_LUFS_TARGET: Readonly<Record<HeartScene, number>> = { calm: -33, watch: -31, alert: -28.5, warning: -26, danger: -26 };
/** The sea-state axis: a rough sea (big swell, whitecaps) under calm weather. */
export const ROUGH_SEA_SCENE: BedInputs = { ...SCENE_BASE, seaAmp: 1, seaCaps: 0.85 };
/** A rough sea is heard over a calm one, but stays well under a storm (it never reads as an alarm). */
export const ROUGH_SEA_LUFS_TARGET = -30.5;
/** Stale data: the truth rule silences the sea to a flat hush; the foghorn sounds over this floor. */
export const STALE_SCENE: BedInputs = { ...SCENE_BASE, seaAvailable: false, windNow: 0.15, reef: 0 };

// ---------------------------------------------------------------------------------------------------------
// the foghorn: D2 + A2, a soft reed through LP 480 Hz, +5.5 LU over the stale floor
// ---------------------------------------------------------------------------------------------------------

/** Soft-reed harmonic amplitudes (sine series, unnormalised): 1/k^1.6, ten partials. */
const REED: readonly number[] = Array.from({ length: 10 }, (_, k) => 1 / Math.pow(k + 1, 1.6));
const HORN_VOICES: ReadonlyArray<readonly [number, number]> = [[D2, 0.6], [A2, 0.45]];
export const HORN_SEC = 2.6, HORN_ATTACK = 0.35, HORN_RELEASE = 1.4;
export const FOGHORN_LU_OVER_FLOOR = 5.5;
/** K-weighted power of the horn's held tone at unity gain. */
export function hornPower(): number {
  let p = 0;
  for (const [f0, a] of HORN_VOICES) REED.forEach((h, k) => {
    const f = f0 * (k + 1);
    p += ((a * h) ** 2 / 2) * biquadPower(...F.horn, f) * kWeight(f);
  });
  return p;
}
/** The horn's gain: its held tone sits FOGHORN_LU_OVER_FLOOR above the stale-data bed floor. */
export const HORN_LEVEL = Math.sqrt(10 ** ((estimateBedLufs(STALE_SCENE) + FOGHORN_LU_OVER_FLOOR + 0.691) / 10) / hornPower());

// ---------------------------------------------------------------------------------------------------------
// the droplet loop (Bed C): no per-drop nodes
// ---------------------------------------------------------------------------------------------------------


/** Poisson drops (soft 4–12 ms filtered noise) and faint Minnaert pings, wrapped seamlessly round the loop. */
export function bakeDroplets(seed: number, sr = DROPLET_RATE, seconds = DROPLET_SEC): Float32Array {
  const n = Math.round(seconds * sr), x = new Float32Array(n), r = makeRng(seed ^ 0x5a17);
  const nz = () => r() + r() - 1;
  const tmp = new Float32Array(Math.ceil(0.08 * sr));
  for (let t = r() * 0.02; t < seconds; t += -Math.log(1 - r() * 0.9999) / 70) {
    tmp.fill(0);
    const len = Math.ceil((0.004 + 0.008 * r()) * sr), f = new Svf(sr).set(1000 * Math.pow(4, r()), 1.4), a = 0.3 + 0.7 * Math.pow(r(), 2);
    for (let i = 0; i < len; i++) { const s = Math.sin((Math.PI * i) / len); f.run(nz() * s * s); tmp[i] = f.bp * a; }
    if (r() < 0.08) minnaertBubble(3260 / (1000 + 1500 * r()), 0.1, 0.012, sr, tmp, Math.floor(0.002 * sr), 0.15 * a);
    const i0 = Math.floor(t * sr);
    for (let i = 0; i < tmp.length; i++) x[(i0 + i) % n] += tmp[i];
  }
  let ss = 0;
  for (let i = 0; i < n; i++) ss += x[i] * x[i];
  const k = NOISE_RMS / Math.sqrt(ss / n || 1);
  for (let i = 0; i < n; i++) x[i] = Math.max(-0.94, Math.min(0.94, x[i] * k));
  return x;
}

// ---------------------------------------------------------------------------------------------------------
// the graph
// ---------------------------------------------------------------------------------------------------------

/** The beds' current automation targets (diagnostics, tests): what the graph was last asked to do. */
export interface BedState {
  levels: BedLevels;
  needleHz: number;
  formantHz: number;
  takiRunning: boolean;
  swellsScheduled: number;
  breathEnd: number;
  disposed: boolean;
}

const SMOOTH = 0.6;
const NEEDLE_SWEEP = 0.18, SWEEP_A = 0.055, SWEEP_B = 0.097;
const FORMANT_GLIDE = 4;
/** The widest pan a voice whose body lies under 250 Hz may take (the low end stays centred). */
export const LOW_PAN = 0.15;

export class AudioBeds {
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioBufferSourceNode[] = [];
  private readonly g: Record<BedVoice, GainNode>;
  private readonly seaSwell: GainNode; private readonly foamSwell: GainNode;
  private readonly foamLp: BiquadFilterNode; private readonly needle: BiquadFilterNode; private readonly formant: BiquadFilterNode;
  private readonly foamPan: [StereoPannerNode, StereoPannerNode];
  private readonly pans: Record<"shoals" | "needle" | "cove" | "burn", StereoPannerNode>;
  private readonly takiLp: BiquadFilterNode;
  private readonly takiReads: ReadonlyArray<{
    buf: AudioBuffer; rate: number; off: number; input: GainNode; pan: AudioParam; spread: number;
  }>;
  private formantFrom = D6;
  private formantStart = 0;
  private taki: AudioBufferSourceNode[] = [];
  private readonly rnd: () => number;
  private nextSwell = 0;
  private swellFlat = false;
  private breaths: Array<{ gate: GainNode; end: number }> = [];
  private readonly live = new Set<AudioNode>();
  readonly state: BedState;

  constructor(private readonly ac: BaseAudioContext, noise: BedNoiseSet, private readonly dest: BedDestinations, seed: number) {
    this.rnd = makeRng(seed >>> 0, 7);
    const at = ac.currentTime;
    const gain = (v = 0) => { const n = ac.createGain(); n.gain.value = v; return this.keep(n); };
    const filt = ([type, f, q]: Filt) => { const n = ac.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return this.keep(n); };
    const pan = (v = 0) => { const n = ac.createStereoPanner(); n.pan.value = v; this.keep(n); n.connect(dest.ambience); return n; };
    const centre = pan(0);

    this.g = {
      seaCore: gain(), foam: gain(), shoals: gain(), subGust: gain(), needle: gain(), formant: gain(),
      rainHiss: gain(), droplets: gain(), landPatter: gain(), taki: gain(), takiPlunge: gain(), coveBreath: gain(), burnBreath: gain(),
    };
    this.pans = { shoals: pan(), needle: pan(), cove: pan(), burn: pan() };

    // ---- Bed A: the mono sea body on its swell
    this.seaSwell = gain(SWELL_FLOOR);
    const core = mono(filt(F.seaCore));
    this.loop(noise.seaBrown, 1, 0, at, true).connect(core).connect(this.seaSwell).connect(this.g.seaCore).connect(centre);
    // foam: two reads of one pink loop, panned either side of the shore
    this.foamPan = [ac.createStereoPanner(), ac.createStereoPanner()];
    const foamSum = gain(1), foamHp = filt(F.foamHp);
    this.foamLp = filt(F.foamLp);
    this.foamSwell = gain(FOAM_FLOOR);
    for (const [k, p] of this.foamPan.entries()) {
      this.keep(p);
      this.loop(noise.foamPink, 1, k * FOAM_STEREO_OFFSET_SEC, at, false).connect(p).connect(foamSum);
    }
    foamSum.connect(foamHp).connect(this.foamLp).connect(this.foamSwell).connect(this.g.foam).connect(dest.ambience);
    // the far Shoals: the sea loop read slower, elsewhere, darker
    this.loop(noise.seaBrown, 0.91, 3.1, at, true).connect(mono(filt(F.shoals))).connect(this.g.shoals).connect(this.pans.shoals);
    // (the Shoals' body is under 250 Hz: its pan stays narrow, cpan(·, 0.15), see update())

    // ---- Bed B: Matsukaze
    const low = this.loop(noise.windLowBrown, 1, 0, at, true);
    low.connect(mono(filt(F.subGust))).connect(this.g.subGust).connect(centre);
    this.needle = filt(F.needle);
    this.formant = filt(F.formant);
    const pink = this.loop(noise.windPink, 1, 0, at, true);
    pink.connect(this.needle).connect(this.g.needle).connect(this.pans.needle);
    pink.connect(this.formant).connect(this.g.formant).connect(this.pans.needle);

    // ---- Wreck Cove and the Burn: breaths of the low wind loop
    low.connect(mono(filt(F.cove))).connect(this.g.coveBreath).connect(this.pans.cove);
    low.connect(mono(filt(F.burn))).connect(this.g.burnBreath).connect(this.pans.burn);

    // ---- Bed C: rain (hiss, droplets, land), one rain loop and the baked drops
    const rain = this.loop(noise.rainPink, 1, 0, at, true);
    rain.connect(filt(F.rainHiss)).connect(this.g.rainHiss).connect(centre);
    rain.connect(filt(F.land)).connect(this.g.landPatter).connect(centre);
    const pcm = bakeDroplets(seed >>> 0);
    const drops = ac.createBuffer(1, pcm.length, DROPLET_RATE);
    drops.copyToChannel(pcm as Float32Array<ArrayBuffer>, 0);
    this.loop(drops, 1, 0, at, false).connect(this.g.droplets).connect(centre);

    // ---- Bed D: Taki (its sources are built only while a fall is in earshot)
    this.takiLp = filt(["lowpass", 900, BUTTER_DB]);
    const sheet = filt(F.takiSheet), plunge = mono(filt(F.takiPlunge));
    const fallRead = (buf: AudioBuffer, rate: number, off: number, spread: number) => {
      const input = mono(gain(buf.numberOfChannels > 1 ? Math.SQRT2 : 1));
      const panner = this.keep(ac.createStereoPanner());
      input.connect(panner).connect(sheet);
      input.connect(plunge); // only the low plunge sums to mono
      return { buf, rate, off, input, pan: panner.pan, spread };
    };
    this.takiReads = [fallRead(noise.rainPink, 0.93, 0, -0.55), fallRead(noise.foamPink, 1.07, 2.7, 0.55)];
    sheet.connect(this.takiLp).connect(this.g.taki).connect(dest.ambience);
    plunge.connect(this.g.takiPlunge).connect(centre);
    this.state = { levels: bedLevels(STALE_SCENE), needleHz: F.needle[1], formantHz: D6, takiRunning: false, swellsScheduled: 0, breathEnd: 0, disposed: false };
  }

  private keep<T extends AudioNode>(n: T): T { this.nodes.push(n); return n; }

  /** A looping read of `buf`, trimmed so a stereo loop carries a mono loop's power. */
  private loop(buf: AudioBuffer, rate: number, offset: number, at: number, monoBody: boolean): AudioNode {
    const s = this.ac.createBufferSource();
    s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
    const trim = this.ac.createGain();
    const ch = buf.numberOfChannels || 1;
    // a stereo loop summed to mono loses half its (uncorrelated) power; played wide it carries double
    trim.gain.value = ch > 1 ? (monoBody ? Math.SQRT2 : Math.SQRT1_2) : 1;
    s.connect(trim);
    this.keep(trim);
    this.sources.push(s);
    s.start(at, buf.duration > 0 ? offset % buf.duration : 0);
    return trim;
  }

  /** Drive every bed from the inputs; call on the ambience tick (~120 ms). */
  update(i: BedInputs, at = this.ac.currentTime): void {
    if (this.state.disposed) return;
    const l = bedLevels(i);
    this.state.levels = l;
    for (const k of Object.keys(this.g) as Array<keyof typeof this.g>) this.g[k].gain.setTargetAtTime(l[k], at, SMOOTH);

    // placement (the sub-250 Hz bodies — the Shoals, the Cove, the Burn — stay near the centre)
    this.pans.shoals.pan.setTargetAtTime(cpan(i.reefPan, LOW_PAN), at, SMOOTH);
    this.pans.needle.pan.setTargetAtTime(cpan(i.windPan, 0.5), at, SMOOTH);
    this.pans.cove.pan.setTargetAtTime(cpan(i.covePan, LOW_PAN), at, SMOOTH);
    this.pans.burn.pan.setTargetAtTime(cpan(i.burnPan, LOW_PAN), at, SMOOTH);
    const fallPan = cpan(i.waterfallPan);
    for (const { pan, spread } of this.takiReads) pan.setTargetAtTime(cpan(fallPan + spread, 0.9), at, SMOOTH);
    const sp = cpan(i.shorePan, 0.6);
    this.foamPan[0].pan.setTargetAtTime(cpan(sp - 0.35), at, SMOOTH);
    this.foamPan[1].pan.setTargetAtTime(cpan(sp + 0.35), at, SMOOTH);
    this.foamLp.frequency.setTargetAtTime(l.foamLpHz, at, 1);

    // the needle band's slow co-prime sweep (frozen at its centre under reduced motion)
    const centre = F.needle[1];
    const hz = i.reduced ? centre
      : centre * (1 + NEEDLE_SWEEP * (0.6 * Math.sin(TAU * SWEEP_A * at) + 0.4 * Math.sin(TAU * SWEEP_B * at + 1.1)));
    this.needle.frequency.setTargetAtTime(hz, at, 0.3);
    this.state.needleHz = hz;
    // the formant glides to its scale-locked target over 4 s (frozen under reduced motion)
    if (!i.reduced && Math.abs(l.formantHz - this.state.formantHz) > 0.01) {
      const f = this.formant.frequency;
      const progress = c01((at - this.formantStart) / FORMANT_GLIDE);
      this.formantFrom += (this.state.formantHz - this.formantFrom) * progress;
      this.formantStart = at;
      f.cancelScheduledValues(at);
      f.setValueAtTime(this.formantFrom, at);
      f.linearRampToValueAtTime(l.formantHz, at + FORMANT_GLIDE);
      this.state.formantHz = l.formantHz;
    }

    this.swell(i.seaAvailable, at);
    this.fall(l.taki > 0, l.takiLpHz, at);
  }

  /** The sea's breathing: a 1.5 s surge, a 4.5 s undertow, scheduled ~8 s ahead; flat hush with no sea data. */
  private swell(sea: boolean, at: number): void {
    const core = this.seaSwell.gain, foam = this.foamSwell.gain;
    if (!sea) {
      if (!this.swellFlat) {
        for (const [p, v] of [[core, HUSH_SWELL], [foam, 0]] as const) { p.cancelScheduledValues(at); p.setTargetAtTime(v, at, 1); }
        this.swellFlat = true;
      }
      return;
    }
    if (this.swellFlat) { for (const p of [core, foam]) p.cancelScheduledValues(at); this.swellFlat = false; }
    this.nextSwell = Math.max(this.nextSwell, at);
    while (this.nextSwell < at + 8) {
      const t0 = this.nextSwell, k = 0.9 + 0.2 * this.rnd();
      core.setTargetAtTime(1, t0, 0.45 * k);
      core.setTargetAtTime(SWELL_FLOOR, t0 + 1.5 * k, 1.5 * k);
      foam.setTargetAtTime(1, t0 + 0.6 * k, 0.25 * k);
      foam.setTargetAtTime(FOAM_FLOOR, t0 + 1.7 * k, 0.9 * k);
      this.nextSwell = t0 + 6 * k;
      this.state.swellsScheduled++;
    }
  }

  /** Bed D's sources exist only while a fall is heard: built on approach, released after the fade. */
  private fall(on: boolean, lpHz: number, at: number): void {
    this.takiLp.frequency.setTargetAtTime(lpHz, at, SMOOTH);
    if (on && !this.taki.length) {
      for (const { buf, rate, off, input } of this.takiReads) {
        const s = this.ac.createBufferSource();
        s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
        s.connect(input);
        s.start(at, buf.duration > 0 ? off % buf.duration : 0);
        this.taki.push(s);
      }
      this.state.takiRunning = true;
    } else if (!on && this.taki.length) {
      for (const s of this.taki) {
        s.onended = () => s.disconnect();
        try { s.stop(at + 4 * SMOOTH); } catch { /* already stopped */ }
      }
      this.taki = [];
      this.state.takiRunning = false;
    }
  }

  /**
   * The stale-data foghorn: a warm D2 + A2 soft-reed pair (exact 3:2) through LP 480 Hz, a 2.6 s tone with a
   * 0.35 s attack and a 1.4 s release, its held tone FOGHORN_LU_OVER_FLOOR over the stale bed floor.
   */
  triggerFoghorn(at: number, pan: number, level = 1): void {
    if (this.state.disposed) return;
    const ac = this.ac, start = Math.max(at, ac.currentTime), peak = HORN_LEVEL * Math.max(0, Math.min(1, level));
    const end = start + HORN_SEC + HORN_RELEASE;
    const lp = ac.createBiquadFilter(); lp.type = F.horn[0]; lp.frequency.value = F.horn[1]; lp.Q.value = F.horn[2];
    const env = ac.createGain();
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(peak, start + HORN_ATTACK);
    env.gain.setValueAtTime(peak, start + HORN_SEC);
    env.gain.setTargetAtTime(0, start + HORN_SEC, HORN_RELEASE / 5);
    env.gain.linearRampToValueAtTime(0, end);
    const p = ac.createStereoPanner(); p.pan.value = cpan(pan, LOW_PAN); // D2 + A2: under 250 Hz, near the centre
    lp.connect(env).connect(p).connect(this.dest.cue);
    const wave = ac.createPeriodicWave(new Float32Array(REED.length + 1), Float32Array.from([0, ...REED]), { disableNormalization: true });
    const parts: AudioNode[] = [lp, env, p];
    let open = HORN_VOICES.length;
    for (const [f, a] of HORN_VOICES) {
      const o = ac.createOscillator(); o.setPeriodicWave(wave); o.frequency.value = f;
      const og = ac.createGain(); og.gain.value = a;
      o.connect(og).connect(lp);
      parts.push(o, og);
      o.onended = () => { if (--open === 0) for (const n of parts) { n.disconnect(); this.live.delete(n); } };
      o.start(start); o.stop(end + 0.05);
    }
    for (const n of parts) this.live.add(n);
  }

  /**
   * One breath of the Pharos as the beam passes: D3 A3 D4 A4 in pure 3:2 fifths, a raised-cosine swell within
   * 0.8 of the sweep period (at most BEAM_BREATH_SEC), one at a time. Into the cue destination, dry.
   */
  triggerBeamBreath(peak: number, pan: number, periodSec: number, at: number): void {
    if (this.state.disposed || !(peak > 1e-4)) return;
    const ac = this.ac, start = Math.max(at, ac.currentTime);
    if (start < this.state.breathEnd) return;
    const len = Math.max(0.2, Math.min(BEAM_BREATH_SEC, 0.8 * (Number.isFinite(periodSec) ? periodSec : 12)));
    this.state.breathEnd = start + len;
    const curve = new Float32Array(64), top = Math.min(BEAM_BREATH_PEAK, peak), rise = 0.32;
    for (let k = 0; k < curve.length; k++) {
      const x = k / (curve.length - 1);
      curve[k] = top * (x < rise ? Math.sin((Math.PI / 2) * (x / rise)) ** 2 : Math.cos((Math.PI / 2) * ((x - rise) / (1 - rise))) ** 2);
    }
    const env = ac.createGain(); env.gain.value = 0;
    env.gain.setValueCurveAtTime(curve, start, len);
    const gate = ac.createGain(); gate.gain.value = 1;
    const p = ac.createStereoPanner(); p.pan.value = cpan(pan, 0.6);
    env.connect(p).connect(gate).connect(this.dest.cue);
    const parts: AudioNode[] = [env, p, gate];
    this.breaths = this.breaths.filter((b) => b.end > ac.currentTime);
    this.breaths.push({ gate, end: start + len });
    let open = BEAM_BREATH.length;
    for (const [f, a] of BEAM_BREATH) {
      const o = ac.createOscillator(); o.frequency.value = f * (0.9995 + this.rnd() * 0.001);
      const og = ac.createGain(); og.gain.value = a;
      o.connect(og).connect(env);
      parts.push(o, og);
      o.onended = () => { if (--open === 0) for (const n of parts) { n.disconnect(); this.live.delete(n); } };
      o.start(start); o.stop(start + len + 0.05);
    }
    for (const n of parts) this.live.add(n);
  }

  /** Release every breath (even a scheduled one) without touching its own envelope. */
  cancelBeam(): void {
    const now = this.ac.currentTime;
    for (const { gate } of this.breaths) {
      gate.gain.cancelScheduledValues(now);
      gate.gain.setValueAtTime(1, now);
      gate.gain.linearRampToValueAtTime(0, now + 0.03);
    }
    this.breaths = [];
    this.state.breathEnd = Math.min(this.state.breathEnd, now + 0.03);
  }

  /** Stop and disconnect everything, once. */
  dispose(): void {
    if (this.state.disposed) return;
    this.state.disposed = true;
    this.cancelBeam();
    for (const s of [...this.sources, ...this.taki]) {
      try { s.stop(); } catch { /* already stopped */ }
      s.disconnect();
      s.buffer = null;
    }
    this.sources.length = 0; this.taki = [];
    for (const n of [...this.nodes, ...this.live]) n.disconnect();
    this.nodes.length = 0; this.live.clear();
    this.state.takiRunning = false;
  }

  /** Nodes held by the beds right now (diagnostics, leak tests). */
  get nodeCount(): number { return this.nodes.length + this.sources.length + this.taki.length + this.live.size; }
}

/** A biquad forced to process mono (the sea body and every bed under 250 Hz stays centred and phase-coherent). */
function mono<T extends AudioNode>(n: T): T {
  n.channelCount = 1;
  n.channelCountMode = "explicit";
  n.channelInterpretation = "speakers";
  return n;
}

/** Build the beds on `ac`, writing into `destinations.ambience` (beds) and `destinations.cue` (horn, breath). */
export function createAudioBeds(ac: BaseAudioContext, noise: BedNoiseSet, destinations: BedDestinations, seed: number): AudioBeds {
  return new AudioBeds(ac, noise, destinations, seed);
}
