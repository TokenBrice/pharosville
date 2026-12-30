/**
 * The sculpted acoustic beds (sheltered veranda): the ground (ji) the harbour's figures are drawn on.
 *
 *   Bed A — Ōnami sea: a MONO brown core (LP 180 Hz, Butterworth) breathing on a slowly drifting
 *           swell, stereo-decorrelated foam (two reads of one pink loop half a cycle apart, HP 900 Hz → LP 1650 Hz),
 *           and the far Shoals (LP 450 Hz) placed where they lie.
 *   Bed B — Matsukaze pine wind: a sub-gust (LP 140 Hz), the needle band (BP 1050 Hz, swept ±18 % by two
 *           co-prime slow drifts, frozen under reduced motion) and a quiet scale-locked formant (D6 fair → A6 storm).
 *   Bed C — rain on stone and water, driven ONLY by rain × precipGate: a fine hiss (BP 2.1 kHz, under the
 *           12 kHz rain loop's 6 kHz Nyquist) capped −18 dB inside the bed,
 *           a baked droplet loop, the land patter.
 *   Bed D — Taki waterfalls: two decorrelated reads into a falling sheet (BP 1000 Hz, placed, behind a distance
 *           lowpass) and a plunge (LP 220 Hz, centred, carrying the storm); built only while a fall is in earshot.
 *   Wreck Cove breath (D3) and the Burn's breath; the stale-data foghorn (D2 + A2) and the Pharos beam breath
 *   (D3 A3 D4 A4, pure 3-limit) into the cue destination.
 *
 * The NoisePool's loops arrive as a BedNoiseSet. Each voice uses a few native nodes. The level model
 * (bedLevels + estimateBedLufs) uses the same gains and filters as the graph.
 */

import { clamp01, dbToGain } from "../engine/mix";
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
  /** Reserve Anchorage pan (the shroud rustle and slack mooring creak sit there). */
  reservePan?: number;
  /** nearness 0..1 of the nearest outer port monument, its pan, and its tint 0 ashlar stone … 1 timber */
  monument?: number; monumentPan?: number; monumentTint?: number;
  /** the second fall's pan (each Taki read follows its own fall) and the first fall's share 0..1 of their nearness */
  waterfallPan2?: number; waterfallBalance?: number;
  /** on deck 0..1 (follow mode), the followed hull's class pitch (Hz) and her way 0..1 */
  deck?: number; deckHz?: number; deckSpeed?: number;
  /** reduced motion's motionless Pharos: a steady pure fifth (D4 + A4) 0..1 near a lit lamp, else 0 */
  psiFifth?: number; psiPan?: number;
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
  foamHp: ["highpass", 900, BUTTER_DB],
  foamLp: ["lowpass", 1650, BUTTER_DB],
  shoals: ["lowpass", 450, BUTTER_DB],
  subGust: ["lowpass", 140, BUTTER_DB],
  needle: ["bandpass", 1050, 1.1],
  formant: ["bandpass", D6, 8],
  // the rain loop is baked at 12 kHz (Nyquist 6 kHz): the hiss band sits well inside it
  rainHiss: ["bandpass", 2100, 0.9],
  land: ["lowpass", 1300, BUTTER_DB],
  takiSheet: ["bandpass", 1000, 1],
  takiPlunge: ["lowpass", 220, BUTTER_DB],
  cove: ["bandpass", D3, 4],
  shroud: ["bandpass", 2600, 1.2],
  creak: ["bandpass", D4, 14],
  deckWash: ["bandpass", 650, 0.8],
  burn: ["bandpass", 125, 1.4],
  horn: ["lowpass", 480, BUTTER_DB],
} as const satisfies Record<string, Filt>;

// ---------------------------------------------------------------------------------------------------------
// the level model
// ---------------------------------------------------------------------------------------------------------

const db = dbToGain;
/** Unlike the engine's clamp, an infinite input rests at 0 too. */
const c01 = (x: number) => (Number.isFinite(x) ? clamp01(x) : 0);
/** Loudness grows fast through the first stresses and saturates toward danger (warning ≈ danger). */
const sat = (x: number) => 1 - (1 - x) * (1 - x);
const cpan = (x: number, w = 1) => Math.max(-w, Math.min(w, Number.isFinite(x) ? x : 0));
/** The garden shelters the listener from ocean surf by up to 9 dB. */
export const gardenSurfGain = (garden = 0) => db(-9 * c01(garden));

/** Bed reference amplitudes (unity output). Calibrated with estimateBedLufs against BED_SCENES. */
const A = {
  sea: 0.72, hush: 0.3, foam: 0.05, shoals: 0.55,
  sub: 0.4, needle: 0.046,
  rainC: 0.088, taki: 0.08, cove: 0.5, burn: 0.45,
  shroud: 0.028, creak: 0.12, stone: 0.022, wash: 0.03, hull: 0.1, fifth: 0.004,
};
/** A slack mooring's creak sways with a slow swell: its mean square (the level model's), its period (s). */
const CREAK_MS = 0.5, CREAK_SWAY_SEC = 7.3;
/** The monument's stone ring (A5) and timber body (D5): its tint glides between them. */
export const STONE_HZ = D4 * 3, TIMBER_HZ = D4 * 2;
export const stoneHz = (tint = 0) => STONE_HZ * (TIMBER_HZ / STONE_HZ) ** c01(tint);
/** The followed hull's creak sits an octave over her class pitch (always above 250 Hz). */
export const deckCreakHz = (hz = D3 * 1.5) => 2 * (Number.isFinite(hz) && hz > 0 ? hz : D3 * 1.5);
/** Nominal mean-square gains around which the core and foam drift. */
const SWELL_MS = 0.7, FOAM_MS = 0.42, HUSH_SWELL = 0.8;
/** The Bed C fine hiss never exceeds −18 dB of the bed's reference. */
export const RAIN_HISS_CAP_DB = -18;
/** The formant sits 18 dB under the needle band. */
export const FORMANT_UNDER_DB = -18;

export interface BedLevels {
  seaCore: number; foam: number; shoals: number;
  subGust: number; needle: number; formant: number;
  rainHiss: number; droplets: number; landPatter: number;
  taki: number; takiPlunge: number; coveBreath: number; burnBreath: number;
  shroud: number; creak: number; stone: number; deckWash: number; deckCreak: number; psiFifth: number;
  formantHz: number; foamLpHz: number; takiLpHz: number; stoneHz: number; deckHz: number;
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
  const surf = gardenSurfGain(i.garden), night = c01(i.night);
  const low = db(-4 * night), high = db(-6 * night);
  const renderedRain = sat(c01(i.rain) * c01(i.precipGate));
  const needle = high * A.needle * Math.sqrt(wind) * (1 - 0.3 * c01(i.snow));
  const caps = 0.4 + 0.5 * sat(c01(i.seaCaps)) + 0.1 * seaAmp;
  const fall = c01(i.waterfall);
  const taki = fall < 0.01 || i.lean ? 0 : A.taki * fall * db(-5 * night);
  return {
    // the storm grows the warm undertow and the sub-gust (never the bright static)
    seaCore: sea ? low * surf * A.sea * (0.45 + 0.55 * sat(seaAmp)) * (1 + 0.85 * sat(storm)) : A.hush,
    foam: sea ? high * surf * A.foam * caps * (0.4 + 0.6 * c01(i.shore)) * db(-6 * c01(i.reserve)) * db(-4 * c01(i.cove)) : 0,
    shoals: sea ? low * surf * A.shoals * c01(i.reef) * (0.5 + 0.5 * seaAmp) * (1 - 0.3 * c01(i.zoom)) : 0,
    subGust: low * A.sub * (wind > 0 ? 0.05 + 0.95 * sat(wind) : 0) * (0.6 + 0.4 * sat(c01(i.gust))) * (1 + 0.5 * sat(storm)),
    needle,
    formant: i.lean ? 0 : high * A.needle * db(FORMANT_UNDER_DB) * wind * wind,
    rainHiss: A.rainC * db(RAIN_HISS_CAP_DB) * renderedRain,
    droplets: A.rainC * 0.14 * renderedRain,
    landPatter: A.rainC * 0.9 * renderedRain * (0.25 + 0.75 * c01(i.land)),
    // the sheet (placed); the plunge (centred, < 250 Hz) carries the storm's +3 dB
    taki,
    takiPlunge: taki * db(-9 + 3 * storm),
    coveBreath: A.cove * c01(i.cove),
    burnBreath: i.burnRate === 0 ? 0 : A.burn * c01(i.burn) * c01(i.burnRate),
    // decorative presences (0 B PCM): the Reserve's linen shrouds and slack moorings, the outer monuments' stone or
    // timber in the wind, and the followed hull's wash and creak; all hushed, none data-coupled
    shroud: i.lean ? 0 : high * A.shroud * c01(i.reserve ?? 0) * (0.35 + 0.65 * Math.sqrt(wind)),
    creak: low * A.creak * c01(i.reserve ?? 0) * (1 - 0.6 * storm),
    stone: i.lean ? 0 : high * A.stone * c01(i.monument ?? 0) * (0.3 + 0.7 * wind),
    deckWash: A.wash * c01(i.deck ?? 0) * (i.reduced ? 0.35 : 0.35 + 0.65 * c01(i.deckSpeed ?? 0)),
    deckCreak: low * A.hull * c01(i.deck ?? 0),
    psiFifth: A.fifth * c01(i.psiFifth ?? 0),
    formantHz: formantTarget(i),
    foamLpHz: F.foamLp[1] * (1 - 0.35 * c01(i.fog)),
    takiLpHz: 850 + 700 * fall,
    stoneHz: stoneHz(i.monumentTint ?? 0),
    deckHz: deckCreakHz(i.deckHz),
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
/** NoisePool spectra: a 5 Hz leaky integrator and pink noise, including the sub-10 Hz power before filtering. */
const psd = (c: Color, f: number) => (c === "pink" ? 1 / Math.max(f, 2) : 1 / (f * f + 25));
const GRID: readonly number[] = Array.from({ length: 480 }, (_, k) => 0.5 * Math.pow(16000, k / 479));   // 0.5 Hz … 8 kHz
const DLN = Math.log(16000) / 479;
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

/** The droplet loop (Bed C): baked once, 5.3 s at 16 kHz mono (339 KB), RMS NOISE_RMS, its body near 1 kHz (K: +1.15 dB). */
export const DROPLET_SEC = 5.3, DROPLET_RATE = 16000;
const DROPLET_K = 10 ** (1.15 / 10);

export type BedVoice = keyof Omit<BedLevels, "formantHz" | "foamLpHz" | "takiLpHz" | "stoneHz" | "deckHz">;
/** The textured layers whose upper tails can turn a storm into static. */
export const BRIGHT_VOICES: readonly BedVoice[] = ["foam", "needle", "formant", "rainHiss", "droplets"];

/**
 * Model K-weighted mean-square of each voice at unity output (both channels summed), every voice mono into an
 * equal-power panner (mono loops; a stereo loop is trimmed to the same power where it is played).
 */
export function bedPowers(i: BedInputs): Record<BedVoice, number> {
  const l = bedLevels(i);
  return {
    seaCore: l.seaCore ** 2 * (i.seaAvailable ? SWELL_MS : HUSH_SWELL ** 2) * voicePower("brown", [F.seaCore]),
    foam: l.foam ** 2 * 2 * FOAM_MS * voicePower("pink", [F.foamHp, ["lowpass", l.foamLpHz, BUTTER_DB]]),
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
    shroud: l.shroud ** 2 * voicePower("pink", [F.shroud]),
    creak: l.creak ** 2 * CREAK_MS * voicePower("pink", [F.creak]),
    stone: l.stone ** 2 * voicePower("pink", [["bandpass", l.stoneHz, 5]]),
    deckWash: l.deckWash ** 2 * voicePower("pink", [F.deckWash]),
    deckCreak: l.deckCreak ** 2 * CREAK_MS * voicePower("pink", [["bandpass", l.deckHz, 16]]),
    psiFifth: (l.psiFifth ** 2 / 2) * (kWeight(D4) + (0.7 ** 2) * kWeight(A4)),
  };
}

/** Model integrated loudness (LUFS) of the beds alone at unity output. */
export function estimateBedLufs(i: BedInputs): number {
  const p = Object.values(bedPowers(i)).reduce((s, v) => s + v, 0);
  return -0.691 + 10 * Math.log10(Math.max(p, 1e-20));
}

/**
 * Representative heart scenes (the level model's calibration points), on the real heart snapshot: the strand
 * at hand (shore 1), the garden across the water (0.487), the falls in earshot (0.65), the Shoals far (0.17),
 * the Burn idling (0.14) and the Pharos fire faint (0.09). The DEWS bands move the weather (wind, gusts, rain, storm) over the SAME ordinary sea
 * (seaAmp 0.25): the sea state is its own axis (ROUGH_SEA_SCENE), never folded into the stress ladder.
 */
const SCENE_BASE: BedInputs = {
  seaAmp: 0.25, seaCaps: 0.1, seaAvailable: true, shore: 1, shorePan: 0, reef: 0.17, reefPan: 0.4,
  reserve: 0, cove: 0, covePan: 0, windNow: 0.2, windPan: 0, gust: 0.2,
  rain: 0, snow: 0, precipGate: 1, land: 0.4, waterfall: 0.65, waterfallPan: 0, garden: 0.487,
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
export const BED_LUFS_TARGET: Readonly<Record<HeartScene, number>> = { calm: -39, watch: -37, alert: -34, warning: -31.9, danger: -31 };
/** The sea-state axis: a rough sea (big swell, whitecaps) under calm weather. */
export const ROUGH_SEA_SCENE: BedInputs = { ...SCENE_BASE, seaAmp: 1, seaCaps: 0.85 };
/** A rough sea is heard over a calm one, but stays well under a storm (it never reads as an alarm). */
export const ROUGH_SEA_LUFS_TARGET = -36.5;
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


/** Poisson drops with a soft attack and an occasional bubble, enveloped before wrapping round the loop. */
export function bakeDroplets(seed: number, sr = DROPLET_RATE, seconds = DROPLET_SEC): Float32Array {
  const n = Math.round(seconds * sr), x = new Float32Array(n), r = makeRng(seed ^ 0x5a17);
  const nz = () => r() + r() - 1;
  const tmp = new Float32Array(Math.ceil(0.065 * sr));
  for (let t = r() * 0.05; t < seconds; t += -Math.log(1 - r() * 0.9999) / 21) {
    const len = Math.ceil((0.02 + 0.045 * r()) * sr), attack = (0.008 + 0.007 * r()) * sr;
    const f = new Svf(sr).set(550 * Math.pow(3, r()), 1.4), a = 0.5 + 0.5 * r();
    for (let i = 0; i < len; i++) { f.run(nz()); tmp[i] = f.bp; }
    if (r() < 0.05) minnaertBubble(3260 / (650 + 850 * r()), 0.035, 0.018, sr, tmp, 0, 0.08);
    const i0 = Math.floor(t * sr), soft = new Svf(sr).set(1750, Math.SQRT1_2);
    for (let i = 0; i < len; i++) {
      const u = i < attack ? i / attack : (len - i) / (len - attack);
      soft.run(tmp[i]);
      x[(i0 + i) % n] += soft.lp * a * Math.sin(0.25 * TAU * u) ** 2;
    }
  }
  let ss = 0;
  for (let i = 0; i < n; i++) ss += x[i] * x[i];
  const k = NOISE_RMS / Math.sqrt(ss / n || 1);
  for (let i = 0; i < n; i++) {
    const v = x[i] * k, excess = Math.abs(v) - 0.85;
    x[i] = excess > 0 ? Math.sign(v) * (0.85 + 0.12 * Math.tanh(excess / 0.12)) : v;
  }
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
/** A stop() can be moved but not withdrawn: a read kept playing is given this long. */
const TAKI_FOREVER_SEC = 1e8;
const NEEDLE_SWEEP = 0.18, SWEEP_A = 0.055, SWEEP_B = 0.097;
const FORMANT_GLIDE = 4;
/** The widest pan a voice whose body lies under 250 Hz may take (the low end stays centred). */
export const LOW_PAN = 0.15;

export class AudioBeds {
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioBufferSourceNode[] = [];
  private readonly oscs: OscillatorNode[] = [];
  private readonly g: Record<BedVoice, GainNode>;
  private readonly seaSwell: GainNode; private readonly foamSwell: GainNode;
  private readonly foamLp: BiquadFilterNode; private readonly needle: BiquadFilterNode; private readonly formant: BiquadFilterNode;
  private readonly foamPan: [StereoPannerNode, StereoPannerNode];
  private readonly pans: Record<"shoals" | "needle" | "cove" | "burn" | "reserve" | "stone" | "psi", StereoPannerNode>;
  private readonly stone: BiquadFilterNode; private readonly hull: BiquadFilterNode;
  private readonly takiLp: BiquadFilterNode;
  private readonly takiReads: ReadonlyArray<{
    buf: AudioBuffer; rate: number; off: number; input: GainNode; pan: AudioParam; spread: number; trim: number;
  }>;
  private formantFrom = D6;
  private formantStart = 0;
  private taki: AudioBufferSourceNode[] = [];
  /** Falls out of earshot, still fading: each frees its buffer on its end, on a quick return, or on teardown. */
  private readonly retiringTaki = new Set<AudioBufferSourceNode>();
  private takiStopAt = -Infinity;
  private readonly horns = new Set<{ env: GainNode; srcs: AudioScheduledSourceNode[] }>();
  /** The last target sent to each param (`aim`). */
  private readonly aims = new Map<AudioParam, number>();
  private readonly rnd: () => number;
  private readonly swellPhase: number;
  private air: AudioBuffer | null;
  private breaths: Array<{ gate: GainNode; sources: AudioScheduledSourceNode[] }> = [];
  private readonly live = new Set<AudioNode>();
  readonly state: BedState;

  constructor(private readonly ac: BaseAudioContext, noise: BedNoiseSet, private readonly dest: BedDestinations, seed: number) {
    this.rnd = makeRng(seed >>> 0, 7);
    this.swellPhase = TAU * this.rnd();
    this.air = noise.windPink;
    const at = ac.currentTime;
    const gain = (v = 0) => { const n = ac.createGain(); n.gain.value = v; return this.keep(n); };
    const filt = ([type, f, q]: Filt) => { const n = ac.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return this.keep(n); };
    const pan = (v = 0) => { const n = ac.createStereoPanner(); n.pan.value = v; this.keep(n); n.connect(dest.ambience); return n; };
    const centre = pan(0);

    this.g = {
      seaCore: gain(), foam: gain(), shoals: gain(), subGust: gain(), needle: gain(), formant: gain(),
      rainHiss: gain(), droplets: gain(), landPatter: gain(), taki: gain(), takiPlunge: gain(), coveBreath: gain(), burnBreath: gain(),
      shroud: gain(), creak: gain(), stone: gain(), deckWash: gain(), deckCreak: gain(), psiFifth: gain(),
    };
    this.pans = { shoals: pan(), needle: pan(), cove: pan(), burn: pan(), reserve: pan(), stone: pan(), psi: pan() };

    // ---- Bed A: the mono sea body on its swell
    this.seaSwell = gain(Math.sqrt(SWELL_MS));
    const core = mono(filt(F.seaCore));
    this.loop(noise.seaBrown, 1, 0, at, true).connect(core).connect(this.seaSwell).connect(this.g.seaCore).connect(centre);
    // foam: two reads of one pink loop, panned either side of the shore
    this.foamPan = [ac.createStereoPanner(), ac.createStereoPanner()];
    const foamSum = gain(1), foamHp = filt(F.foamHp);
    this.foamLp = filt(F.foamLp);
    this.foamSwell = gain(Math.sqrt(FOAM_MS));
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
    // decorative presences on the same pink wind: the Reserve, the monuments, the followed hull (on deck, centred)
    pink.connect(filt(F.shroud)).connect(this.g.shroud).connect(this.pans.reserve);
    pink.connect(filt(F.creak)).connect(this.g.creak).connect(this.pans.reserve);
    this.stone = filt(["bandpass", STONE_HZ, 5]);
    pink.connect(this.stone).connect(this.g.stone).connect(this.pans.stone);
    pink.connect(filt(F.deckWash)).connect(this.g.deckWash).connect(centre);
    this.hull = filt(["bandpass", deckCreakHz(), 16]);
    pink.connect(this.hull).connect(this.g.deckCreak).connect(centre);
    // the motionless Pharos (reduced motion): a steady pure fifth D4 + A4, no swell, no sweep
    for (const [f, a] of [[D4, 1], [A4, 0.7]] as const) {
      const o = this.keep(ac.createOscillator()), og = gain(a);
      o.frequency.value = f;
      o.connect(og).connect(this.g.psiFifth);
      o.start(at);
      this.oscs.push(o);
    }
    this.g.psiFifth.connect(this.pans.psi);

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
    for (const side of [-1, 1]) {
      const p = this.keep(ac.createStereoPanner());
      p.pan.value = side * 0.55;
      this.loop(drops, side < 0 ? 0.97 : 1.03, side < 0 ? 0 : 0.37 * DROPLET_SEC, at, false).connect(p).connect(this.g.droplets);
    }
    this.g.droplets.connect(gain(Math.SQRT1_2)).connect(dest.ambience);

    // ---- Bed D: Taki (its sources are built only while a fall is in earshot)
    this.takiLp = filt(["lowpass", 850, BUTTER_DB]);
    const sheet = filt(F.takiSheet), plunge = mono(filt(F.takiPlunge));
    const fallRead = (buf: AudioBuffer, rate: number, off: number, spread: number) => {
      const trim = buf.numberOfChannels > 1 ? Math.SQRT2 : 1;
      const input = mono(gain(trim));
      const panner = this.keep(ac.createStereoPanner());
      input.connect(panner).connect(sheet);
      input.connect(plunge); // only the low plunge sums to mono
      return { buf, rate, off, input, pan: panner.pan, spread, trim };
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

  /** Send a target only when it moved: an unchanged setTargetAtTime every tick only grows the event list. */
  private aim(p: AudioParam, v: number, at: number, tau = SMOOTH): void {
    const was = this.aims.get(p);
    if (was !== undefined && (was === v || (v !== 0 && Math.abs(v - was) <= 1e-4 * Math.abs(was)))) return;
    this.aims.set(p, v);
    p.setTargetAtTime(v, at, tau);
  }

  /** Drive every bed from the inputs; call on the ambience tick (~120 ms). */
  update(i: BedInputs, at = this.ac.currentTime): void {
    if (this.state.disposed) return;
    const l = bedLevels(i);
    this.state.levels = l;
    // the moorings and the followed hull creak with a slow sway (held at its mean under reduced motion)
    const sway = Math.sqrt(i.reduced ? CREAK_MS : 0.1 + 0.8 * Math.sin(Math.PI * ((at / CREAK_SWAY_SEC + this.swellPhase) % 1)) ** 2);
    for (const k of Object.keys(this.g) as Array<keyof typeof this.g>) {
      this.aim(this.g[k].gain, k === "creak" || k === "deckCreak" ? l[k] * sway : l[k], at);
    }

    // placement (the sub-250 Hz bodies — the Shoals, the Cove, the Burn — stay near the centre)
    this.aim(this.pans.shoals.pan, cpan(i.reefPan, LOW_PAN), at);
    this.aim(this.pans.needle.pan, cpan(i.windPan, 0.5), at);
    this.aim(this.pans.cove.pan, cpan(i.covePan, LOW_PAN), at);
    this.aim(this.pans.burn.pan, cpan(i.burnPan, LOW_PAN), at);
    // each Taki read follows its own fall when two are placed (else both spread about the nearest), sharing power
    const fallPan = cpan(i.waterfallPan), two = i.waterfallPan2 !== undefined && Number.isFinite(i.waterfallPan2);
    const share = two ? c01(i.waterfallBalance ?? 0.5) : 0.5;
    for (const [k, { pan, spread, input, trim }] of this.takiReads.entries()) {
      this.aim(pan, two ? cpan(k ? i.waterfallPan2! : fallPan, 0.9) : cpan(fallPan + spread, 0.9), at);
      this.aim(input.gain, trim * Math.sqrt(2 * (k ? 1 - share : share)), at);
    }
    this.aim(this.pans.reserve.pan, cpan(i.reservePan ?? 0, 0.7), at);
    this.aim(this.pans.stone.pan, cpan(i.monumentPan ?? 0, 0.8), at);
    this.aim(this.pans.psi.pan, cpan(i.psiPan ?? 0, 0.4), at);
    this.aim(this.stone.frequency, l.stoneHz, at);
    this.aim(this.hull.frequency, l.deckHz, at);
    const sp = cpan(i.shorePan, 0.6);
    this.aim(this.foamPan[0].pan, cpan(sp - 0.35), at);
    this.aim(this.foamPan[1].pan, cpan(sp + 0.35), at);
    this.aim(this.foamLp.frequency, l.foamLpHz, at, 1);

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

    this.swell(i.seaAvailable, i.reduced, at);
    this.fall(l.taki > 0, l.takiLpHz, at);
  }

  /** Follow the audio clock directly, so a stall never queues a backlog of waves. */
  private swell(sea: boolean, reduced: boolean, at: number): void {
    let drift = 1;
    if (sea && !reduced) {
      const t = TAU * at, phase = this.swellPhase;
      drift = db(0.7 * Math.sin(t / 17.3 + phase) + 0.5 * Math.sin(t / 29.7 + 2 * phase)
        + 0.3 * Math.sin(t / 47.9 + 3 * phase));
      this.state.swellsScheduled++;
    }
    this.aim(this.seaSwell.gain, sea ? Math.sqrt(SWELL_MS) * drift : HUSH_SWELL, at);
    this.aim(this.foamSwell.gain, sea ? Math.sqrt(FOAM_MS) * drift : 0, at);
  }

  /** Bed D's sources exist only while a fall is heard: built on approach, released after the fade. */
  private fall(on: boolean, lpHz: number, at: number): void {
    this.aim(this.takiLp.frequency, lpHz, at);
    if (on && !this.taki.length) {
      const again = [...this.retiringTaki];
      if (at < this.takiStopAt - 0.05) {
        // back within the fade: the same two reads play on (a second pair would sum with them, +3 dB)
        try {
          for (const s of again) { s.onended = null; s.stop(at + TAKI_FOREVER_SEC); }
          this.taki = again;
          this.retiringTaki.clear();
        } catch { /* A read already ended. Replace the pair below. */ }
      }
      if (!this.taki.length) {
        for (const s of again) this.freeTaki(s);
        for (const { buf, rate, off, input } of this.takiReads) {
          const s = this.ac.createBufferSource();
          s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
          s.connect(input);
          s.start(at, buf.duration > 0 ? off % buf.duration : 0);
          this.taki.push(s);
        }
      }
      this.state.takiRunning = true;
    } else if (!on && this.taki.length) {
      this.takiStopAt = at + 4 * SMOOTH;
      for (const s of this.taki) {
        this.retiringTaki.add(s);
        s.onended = () => this.freeTaki(s);
        try { s.stop(this.takiStopAt); } catch { /* already stopped */ }
      }
      this.taki = [];
      this.state.takiRunning = false;
    }
  }

  private freeTaki(s: AudioBufferSourceNode): void {
    s.onended = null;
    try { s.stop(); } catch { /* already stopped */ }
    s.disconnect();
    s.buffer = null;
    this.retiringTaki.delete(s);
  }

  /**
   * The stale-data foghorn: a warm D2 + A2 soft-reed pair (exact 3:2) through LP 480 Hz, a 2.6 s tone with a
   * 0.35 s attack and a 1.4 s release, its held tone FOGHORN_LU_OVER_FLOOR over the stale bed floor.
   */
  triggerFoghorn(at: number, pan: number, level = 1, dest: AudioNode = this.dest.cue, maxSec?: number): AudioScheduledSourceNode[] {
    if (this.state.disposed) return [];
    const ac = this.ac, start = Math.max(at, ac.currentTime), peak = HORN_LEVEL * Math.max(0, Math.min(1, level));
    const total = maxSec !== undefined ? Math.max(0.4, maxSec) : HORN_SEC + HORN_RELEASE;
    const rel = maxSec !== undefined ? Math.min(HORN_RELEASE, total * 0.4) : HORN_RELEASE;
    const hold = Math.max(HORN_ATTACK + 0.05, total - rel), end = start + total;
    const lp = ac.createBiquadFilter(); lp.type = F.horn[0]; lp.frequency.value = F.horn[1]; lp.Q.value = F.horn[2];
    const env = ac.createGain();
    env.gain.value = 0;
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(peak, start + Math.min(HORN_ATTACK, hold * 0.5));
    env.gain.setValueAtTime(peak, start + hold);
    // exponential to the last 50 ms, then a straight line to silence (a ramp to `end` alone would replace the decay)
    env.gain.setTargetAtTime(0, start + hold, rel / 5);
    const actualRel = end - (start + hold);
    if (actualRel > 0.05) {
      env.gain.setValueAtTime(peak * Math.exp((-5 * (actualRel - 0.05)) / rel), end - 0.05);
      env.gain.linearRampToValueAtTime(0, end);
    }
    const p = ac.createStereoPanner(); p.pan.value = cpan(pan, LOW_PAN); // D2 + A2: under 250 Hz, near the centre
    lp.connect(env).connect(p).connect(dest);
    const wave = ac.createPeriodicWave(new Float32Array(REED.length + 1), Float32Array.from([0, ...REED]), { disableNormalization: true });
    const parts: AudioNode[] = [lp, env, p], srcs: AudioScheduledSourceNode[] = [];
    const horn = { env, srcs };
    this.horns.add(horn);
    let open = HORN_VOICES.length;
    for (const [f, a] of HORN_VOICES) {
      const o = ac.createOscillator(); o.setPeriodicWave(wave); o.frequency.value = f;
      const og = ac.createGain(); og.gain.value = a;
      o.connect(og).connect(lp);
      parts.push(o, og); srcs.push(o);
      o.onended = () => { if (--open === 0) { this.horns.delete(horn); for (const n of parts) { n.disconnect(); this.live.delete(n); } } };
      o.start(start); o.stop(end + (maxSec !== undefined ? 0 : 0.05));
    }
    for (const n of parts) this.live.add(n);
    return srcs;
  }

  /** Silence every foghorn, sounding or still ahead, over 30 ms. */
  cancelFoghorn(): void {
    const now = this.ac.currentTime;
    for (const { env, srcs } of this.horns) {
      const level = env.gain.value;
      env.gain.cancelScheduledValues(now);
      env.gain.setValueAtTime(level, now);
      env.gain.linearRampToValueAtTime(0, now + 0.03);
      for (const s of srcs) { try { s.stop(now + 0.03); } catch { /* already stopped */ } }
    }
    this.horns.clear();
  }

  /**
   * One breath of the Pharos as the beam passes: D3 A3 D4 A4 in pure 3:2 fifths, a raised-cosine swell within
   * 0.8 of the sweep period (at most BEAM_BREATH_SEC), one at a time. Into the cue destination, dry.
   */
  triggerBeamBreath(peak: number, pan: number, periodSec: number, at: number, dest: AudioNode = this.dest.cue, preview = false): AudioScheduledSourceNode[] {
    if (this.state.disposed || !(peak > 1e-4)) return [];
    const ac = this.ac, start = Math.max(at, ac.currentTime);
    if (!preview && start < this.state.breathEnd) return [];
    const len = Math.min(BEAM_BREATH_SEC, 0.8 * (Number.isFinite(periodSec) ? periodSec : 12));
    if (len < 0.2) return [];
    const end = start + len;
    if (!preview) this.state.breathEnd = end;
    const top = Math.min(BEAM_BREATH_PEAK, peak), centre = preview ? 0 : cpan(pan, 0.6);
    const gate = ac.createGain();
    gate.connect(dest);
    const parts: AudioNode[] = [gate], sources: AudioScheduledSourceNode[] = [];
    const breathe = (input: AudioNode, level: number, rise: number, bearing: number) => {
      const curve = new Float32Array(64);
      for (let k = 1; k < curve.length - 1; k++) {
        const x = k / (curve.length - 1);
        const u = x < rise ? x / rise : (1 - x) / (1 - rise);
        curve[k] = top * level * Math.sin(0.25 * TAU * u) ** 2;
      }
      const env = ac.createGain(), p = ac.createStereoPanner();
      env.gain.value = 0;
      env.gain.setValueCurveAtTime(curve, start, len);
      p.pan.value = bearing;
      input.connect(env).connect(p).connect(gate);
      parts.push(env, p);
    };
    for (const [k, [f, a]] of BEAM_BREATH.entries()) {
      const o = ac.createOscillator();
      o.frequency.value = f * (0.9995 + this.rnd() * 0.001);
      breathe(o, a, 0.27 + k * 0.055, preview ? 0 : f < 250 ? cpan(centre, LOW_PAN) : centre + (k === 2 ? -0.35 : 0.35));
      sources.push(o);
    }
    let airSource: AudioBufferSourceNode | null = null;
    if (this.air && this.air.duration > 0) {
      const air = ac.createBufferSource(), bp = ac.createBiquadFilter();
      air.buffer = this.air;
      air.loop = true;
      bp.type = "bandpass"; bp.frequency.value = 1040; bp.Q.value = 0.87; // ~600–1800 Hz
      air.connect(bp);
      breathe(bp, db(-24), 0.49, centre);
      parts.push(bp);
      sources.push(air);
      airSource = air;
    }
    const breath = preview ? null : { gate, sources };
    if (breath) this.breaths.push(breath);
    parts.push(...sources);
    for (const n of parts) this.live.add(n);
    let open = sources.length;
    for (const s of sources) {
      s.onended = () => {
        if (--open) return;
        if (breath) this.breaths = this.breaths.filter((b) => b !== breath);
        for (const n of parts) { n.disconnect(); this.live.delete(n); }
      };
      if (s === airSource && this.air) airSource.start(start, this.rnd() * this.air.duration);
      else s.start(start);
      s.stop(end);
    }
    return sources;
  }

  /** Release every breath (even a scheduled one) without touching its own envelope. */
  cancelBeam(): void {
    const now = this.ac.currentTime;
    for (const { gate, sources } of this.breaths) {
      gate.gain.cancelScheduledValues(now);
      gate.gain.setValueAtTime(1, now);
      gate.gain.linearRampToValueAtTime(0, now + 0.03);
      for (const s of sources) { try { s.stop(now + 0.03); } catch { /* already stopped */ } }
    }
    this.breaths = [];
    this.state.breathEnd = Math.min(this.state.breathEnd, now + 0.03);
  }

  /** Stop and disconnect everything, once. */
  dispose(): void {
    if (this.state.disposed) return;
    this.state.disposed = true;
    this.air = null;
    this.cancelBeam();
    this.cancelFoghorn();
    for (const s of [...this.retiringTaki]) this.freeTaki(s);
    this.aims.clear();
    for (const o of this.oscs) { try { o.stop(); } catch { /* already stopped */ } }
    this.oscs.length = 0;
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
