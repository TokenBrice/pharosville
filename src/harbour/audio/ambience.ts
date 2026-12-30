/**
 * The harbour's OPT-IN ambient sound (D13, refined D23), rebuilt on the Phase 1 engine (1C): off by default,
 * started only from the visitor's own toggle. Optional CC0 nature loops join the synthesised beds as they load.
 *
 *   - the ENGINE (engine/audio-core.ts): the 4-bus graph (ambience · music · world cue · ui), the shared
 *     Harbour Air, the output stage, the lookahead limiter bridge, click-free ducks and the noise pool;
 *   - the BEDS (beds/audio-beds.ts): the continuous ground — the Ōnami sea and its foam, the Matsukaze pine
 *     wind, rain on stone and water (Bed C), the falls, the Cove's and the Burn's breaths — plus the stale-data
 *     foghorn and the Pharos's breath into the cue bus;
 *   - the ONE-SHOTS (bank.ts, 23 grounded kinds): waves on the shore and laps on the piles answering a swell
 *     clock, the reef, the fire's crackle, the Mint's presses, halyard taps, the bell buoy, gulls by day
 *     (plovers in winter), eaves dripping after rain, twilight cicadas, a rare nightjar, the hour bell, thunder,
 *     passing hulls and the chart table's paper-and-wood foley.
 *
 * Every one-shot is a voice in the ENGINE's one capped VoicePool (its source's `onended` disconnects it; the
 * music shares the same pool, so VOICE_CAP holds across both), placed with place() (pan folded to the centre
 * under 250 Hz, farther = quieter and darker), and event cues pass the engine's one CueGovernor (cooldowns,
 * coalescing, resume flush). UI foley goes to the dry, never-ducked ui bus. All timing is on the
 * audio clock (ac.currentTime): nothing catches up after a stall.
 *
 * Retired with the legacy mix: the glue and 20:1 ceiling compressors, the master WaveShaper, the 0.31 s mono
 * slap-back and the eleven raw continuous noise loops (the beds and the Air replace them).
 */

import { ClipBank, clipBankBudgetFor, MUSIC_PCM_RESERVE_BYTES } from "./bank";
import {
  BEAM_BREATH, BEAM_BREATH_PEAK, BEAM_BREATH_SEC, createAudioBeds, DROPLET_RATE, DROPLET_SEC, gardenSurfGain, HORN_LEVEL, HORN_SEC,
  type AudioBeds, type BedInputs, type BedNoiseSet,
} from "./beds/audio-beds";
import { makeRng, type ClipKind } from "./dsp";
import { createHarbourAudio, type HarbourAudio, type HarbourAudioOptions } from "./engine/audio-core";
import { createLowpass } from "./engine/filters";
import type { CueGovernor, CueTier } from "./engine/governor";
import type { AudioTaps, MusicLayerInputs } from "./engine/graph";
import { createHybridLoader, type HybridNatureRole, type HybridPreload, type HybridSampleStore } from "./engine/hybrid-loader";
import type { LimiterMode } from "./engine/limiter";
import {
  AIR_RETURN_GAIN, AIR_SENDS, dbToGain, DUCK_TABLE, PCM_BUDGET_BYTES, UI_GRAIN_BYTES, VOICE_CAP, VOICE_LANES, type BalanceMode, type MusicLayerName, type OutputMode, type VoiceLane,
} from "./engine/mix";
import { NOISE_POOL_BYTES, NOISE_RMS as POOL_NOISE_RMS, type NoisePool } from "./engine/noise-pool";
import { admitLive, armLive, triggerOneThird } from "./engine/one-third";
import { createUiFoley, type PanelCue, type SelectFoley, type UiFoley } from "./engine/ui-foley";
import { place } from "./engine/spatial";
import type { Voice, VoicePool } from "./engine/voices";
import { BELL_A4, CONCH_A3, TOLL_D2 } from "./synth/clips";
import { NOISE_RMS as BED_NOISE_RMS } from "./synth/kit";

export interface AmbienceInputs {
  /** 0 = closest zoom … 1 = farthest */
  zoom: number;
  /** wind 0..1 (DEWS) */
  wind: number;
  /** Eased ocean uSea: amplitude, chop, whitecaps, bands (off-peg supply share). */
  sea: [number, number, number, number];
  /** A non-null sea reading with current stablecoin truth. Otherwise analytical surf is silent. */
  seaAvailable: boolean;
  /** stale-data fog 0..1 */
  fog: number;
  /** 0 day … 1 night */
  night: number;
  /** world hour 0..24 (the LIGHT hour: dawn, dusk and night as the sky shows them) */
  hour: number;
  /** the world's clock hour 0..24 (wall clock or the pinned ?t=): the hour bell strikes it */
  clock: number;
  /** nearness 0..1 of the beaches / rocky shore, and the pan of the nearest stretch */
  shore: number;
  shorePan: number;
  /** nearness 0..1 of the piers and moored hulls */
  harbour: number;
  /** nearness 0..1 of the Shoals reef, and its pan -1..1 */
  reef: number;
  reefPan: number;
  /** nearness 0..1 of the Pharos fire, and its pan */
  fire: number;
  firePan: number;
  /** nearness 0..1 of the Mint (0 when there is none), its pan, and its activity 0..1 */
  mint: number;
  mintPan: number;
  mintRate: number;
  /** Separate from the rate: fresh idle presses may still work; banked/missing presses never do. */
  mintAvailable: boolean;
  /** nearness 0..1 of the Burn's furnace (0 when there is none), its pan, and the burn activity 0..1 (0 = stale) */
  burn: number;
  burnPan: number;
  burnBack: number;
  burnRate: number;
  /** nearness 0..1 of Wreck Cove (the hush: no gulls, darker laps, the wind in the ribs), and its pan */
  cove: number;
  covePan: number;
  /** burn availability (true when Burn plot exists, reading finite, civic unbanked) */
  burnAvailable?: boolean;
  /** nearness 0..1 of the Shipyard's slipways (0 when there is none), and its pan */
  ship: number;
  shipPan: number;
  shipBack: number;
  /** nearness 0..1 of the waterfalls' mist pools, and the pan of the nearest */
  waterfall: number;
  waterfallPan: number;
  /** nearness 0..1 of the Stroll Garden (its lagoon), and its pan */
  garden: number;
  gardenPan: number;
  /** nearness 0..1 of the Reserve Anchorage, and its pan */
  reserve: number;
  reservePan: number;
  /** nearness 0..1 of the outer islands' port monuments, and the pan of the nearest */
  monument: number;
  monumentPan: number;
  /** precipitation gate 0..1: smoothstep of rain + snow * 0.6 */
  precipGate: number;
  /** the weather has recovered from a storm (>= Alert to <= Watch) */
  recovery: boolean;
  /** explicit truth flags: DEWS reading known, PSI lamp lit/current, peg truth current */
  dewsKnown: boolean;
  psiLit: boolean;
  pegCurrent: boolean;
  /** True when at least one live core coin has an observed peg reading (or confirmed depeg). */
  pegObserved?: boolean;
  /** True when the currently selected vessel has a confirmed active depeg under current peg readings. */
  selectedDepeg?: boolean;
  /** precipitation intensity 0..1, rain and snow (the TYPE follows the season, the INTENSITY the DEWS band) */
  rain: number;
  snow: number;
  /** the weather service's wet surfaces 0..1 (informational: the eaves follow the RENDERED rain instead) */
  wet: number;
  /** storminess 0..1 from the DEWS band: calm 0, watch .25, alert .5, warning .75, danger 1 */
  storm: number;
  /** gustiness 0..1 */
  gust: number;
  /**
   * the shared gust field at the listener (weather/gust.ts: the cat's-paws that heel the fleet and darken the
   * water), 0 in a lull … 1 in a paw, unscaled; -1 when there is no field (the gusts are then free-running)
   */
  paw: number;
  /** calendar season weights (sum ≈ 1) and the snow lying on the land 0..1 (informational) */
  spring: number;
  summer: number;
  autumn: number;
  winter: number;
  snowCover: number;
  /** nearness 0..1 of the town's roofs and quays, of the trees, and of land at all; pans -1..1 */
  town: number;
  townPan: number;
  trees: number;
  treesPan: number;
  land: number;
  /** prefers-reduced-motion: no startling cracks (thunder only as a far, softer roll) */
  reduced: boolean;
  /** low quality tier (a weaker machine): the beds skip their costlier layers */
  lean: boolean;
  /**
   * how far BEHIND the listener's look each placed source lies, 0 (ahead or beside) … 1 (straight behind):
   * a pseudo front/back cue, a darker sound from behind, without HRTF panners
   */
  shoreBack: number;
  reefBack: number;
  mintBack: number;
  townBack: number;
  /** the visitor's attention 1 … 0 after a few idle minutes (the ten-minute settle: quieter, sparser) */
  attention: number;
  /** the deeper attention tier 1 … 0 after ten to twenty idle minutes (the second −1.5 dB settle) */
  deepAttention: number;
  /**
   * TRUE staleness: the stale-data fog has risen (≥ 0.35) or the stablecoin truth itself is stale (never "not
   * loaded yet"). Optional for older literal callers; DEFAULTS: false.
   */
  stale?: boolean;
  /** the audio time of the next foreseen beam crossing, null when none is foreseen (DEFAULTS: null) */
  nextBeamAt?: number | null;
  /** a lit, current PSI lamp in a calm band (BEDROCK / STEADY), motion not reduced (DEFAULTS: false) */
  calmPsi?: boolean;
  /** nearness 0..1 of the Heptastadion's arches (1 on the Waterline rail): the genius loci's stone reflections */
  arch?: number;
  /** the nearest monument's tint, 0 ashlar stone … 1 timber (its port archetype) */
  monumentTint?: number;
  /** the second fall's pan (null/undefined: one fall placed) and the nearer fall's share 0..1 of the falls' nearness */
  waterfallPan2?: number;
  waterfallBalance?: number;
  /** follow mode's decorative listener on deck 0..1, the followed hull's class pitch (Hz) and her way 0..1 */
  deck?: number;
  deckHz?: number;
  deckSpeed?: number;
}

export const NEUTRAL_SEA: AmbienceInputs["sea"] = [0.1, 0.35, 0, 0.8];

/** Safe neutral defaults for every ambience input; feeders override only the fields they know. */
export const DEFAULTS: Readonly<AmbienceInputs> = {
  zoom: 0.5, wind: 0.35, fog: 0, night: 0, hour: 9, clock: 9, shore: 0.5, shorePan: 0, harbour: 0.5, reef: 0.2, reefPan: -0.5,
  sea: NEUTRAL_SEA, seaAvailable: false,
  fire: 0, firePan: 0, mint: 0, mintPan: 0, mintRate: 0, mintAvailable: false,
  rain: 0, snow: 0, wet: 0, storm: 0, gust: 0.3, paw: -1, spring: 0, summer: 0, autumn: 0, winter: 0, snowCover: 0,
  town: 0.3, townPan: 0, trees: 0.2, treesPan: 0, land: 0.3, reduced: false, lean: false, attention: 1, deepAttention: 1,
  shoreBack: 0, reefBack: 0, mintBack: 0, townBack: 0, ship: 0, shipPan: 0, shipBack: 0,
  burn: 0, burnPan: 0, burnBack: 0, burnRate: 0, cove: 0, covePan: 0,
  waterfall: 0, waterfallPan: 0, garden: 0, gardenPan: 0, reserve: 0, reservePan: 0, monument: 0, monumentPan: 0,
  precipGate: 0, recovery: false, dewsKnown: false, psiLit: false, pegCurrent: false,
  stale: false, nextBeamAt: null, calmPsi: false,
};

/**
 * Genius loci: the room the listener stands in, for the Air's FDN (place −1 damped warmth … +1 a cliff's kodama;
 * enclosure 0 open sea … 0.5 neutral … 1 gorge or arch). Wreck Cove's cliffs answer with a dry hush and a kodama,
 * the waterfall gorges and the Heptastadion's arches close in bright and stony, the Reserve Anchorage damps warm,
 * and open water thins the early reflections. The far view (the Atlas) returns to the neutral room. Decorative.
 */
export function geniusLoci(i: Partial<AmbienceInputs>): { place: number; enclosure: number } {
  const near = 1 - airFar(i.zoom ?? 0.5), c = (x: number | undefined) => clamp01(x ?? 0);
  const cove = c(i.cove), sea = clamp01(1 - 1.5 * Math.max(c(i.shore), c(i.harbour), c(i.land)));
  const place = near * (0.9 * cove - 0.7 * c(i.reserve) * (1 - cove));
  const enclosure = 0.5 + near * (0.45 * c(i.waterfall) + 0.45 * c(i.arch) + 0.15 * c(i.monument) - 0.25 * cove - 0.3 * sea);
  return { place: Math.max(-1, Math.min(1, place)) + 0, enclosure: clamp01(enclosure) };
}

/** Far ambience one-shots (distance over this) recede into Harbour Air by their place() send. */
export const FAR_AIR_FROM = 0.35;
/** A far one-shot's extra direct Air send: place()'s send beyond what it has at FAR_AIR_FROM. */
const NEAR_AIR_SEND = place({ pan: 0, distanceNorm: FAR_AIR_FROM }).airSend;
export const farAirSend = (airSend: number, dist: number): number => (dist > FAR_AIR_FROM ? Math.max(0, airSend - NEAR_AIR_SEND) : 0);

/** The By ear auditions: each data cue's calm two-second sample (dry on the ui bus, never a live cooldown). */
export const AUDITION_SEC = 2;
export const AUDITION_GAIN = 0.6;

/** Which whole buses a sound mode opens. */
export interface ModeGates { music?: boolean; ambience?: boolean; cue?: boolean }
export interface AmbienceOptions {
  /** Lazy CC0 samples by default live, disabled by default offline, or predecoded for a deterministic render. */
  readonly hybrid?: boolean | HybridPreload;
  /** No timers: the caller drives step() (offline rendering); the noise pool and the bank are built at once. */
  manual?: boolean;
  seed?: number;
  /** Start with JS scheduling paused (the owner also suspends the audio clock). */
  paused?: boolean;
  /** Where the graph ends (default ac.destination); null leaves it unconnected for stem probes (taps). */
  destination?: AudioNode | null;
  /** User volume step 0..10 (engine/mix.ts). */
  volumeStep?: number;
  /** The mode's bus gates from the first sample (a muted bus never opens, not even for the glide of a later set). */
  modeGates?: ModeGates;
  /** The beds can never start (the noise pool or the beds failed to build): the owner reports it and may retry. */
  onBedsFailed?: () => void;
  /** Wait for the limiter worklet with no timeout (offline renders always do). */
  waitForWorklet?: boolean;
  /** Called with the audio time of each foghorn blast. */
  onHorn?: (atSec: number) => void;
  /** Called for every one-shot the scheduler tries to play (ok = false: its clip was not ready or no voice). */
  onPlay?: (entry: { kind: string; at: number; ok: boolean; level: number }) => void;
}

/** The on-ramp (E32): the master rises dB-linearly over ONRAMP s from a floor 24 dB down once the beds start. */
export const ONRAMP = 4, ONRAMP_FLOOR = 10 ** (-24 / 20);
/** The composed arrival: the bell buoy answers the second swell if it comes this soon (s) after the start. */
const ARRIVAL = 20;
const TICK_MS = 120;
/** Scheduler lookahead (s): events are queued this far ahead of the audio clock. */
const LOOKAHEAD = 0.3;
/** The UI foley's gain: a cue's peak (≤ 0.4 in the clip) lands under −24 dBFS. */
export const CUE_GAIN = 0.12;
/** The chart table's foley: a panel opened, a panel closed, a ledger page. */
export type CueName = PanelCue;
/** The far event cues' gain (a titan's conch): under the bell buoy (dsp.test.ts). */
export const FAR_GAIN = 0.1;
/** The titan's conch sits mostly in the Air: 80 % of its amplitude at masterSum is wet (power ≈ 0.94). */
export const CONCH_WET = 0.8;
/**
 * The direct Air send that makes a cue's wet amplitude at masterSum equal `wet` (dry share 1 − wet): the dry
 * share already reaches the Air through the cue bus's own send (AIR_SENDS.cue × AIR_RETURN_GAIN), the rest goes
 * straight in and comes back through AIR_RETURN_GAIN.
 */
export const cueWetSend = (wet: number): number => Math.max(0, (wet - (1 - wet) * AIR_SENDS.cue * AIR_RETURN_GAIN) / AIR_RETURN_GAIN);
/** The passing hulls' gain (bow wash and a sail's flog): under a near lap (dsp.test.ts). */
export const PASS_GAIN = 0.15;
/** The foghorn's gain: the beds' calibrated horn, its held tone +5.5 LU over the stale-data floor. */
export const HORN_GAIN = HORN_LEVEL;
/** Fog at or above this (or any core reading missing) sounds the stale-data foghorn, every 26–32 s. */
export const HORN_FOG = 0.35;
/** The Pharos's breath (E33): D3 A3 D4 A4 in pure 3:2 fifths [Hz, amplitude]; its longest envelope; its ceiling. */
export const BREATH: ReadonlyArray<readonly [number, number]> = BEAM_BREATH;
export const BREATH_SEC = BEAM_BREATH_SEC;
export const BREATH_PEAK = BEAM_BREATH_PEAK;
/** Thunder this near (km) cracks, and ducks the music −6 dB and the ambience −4 dB 60 ms before it lands. */
export const NEAR_THUNDER_KM = 6;
/** softenSudden: thunder and bells step down this far (dB). */
export const SOFTEN_DB = -9;
/** The beds are calibrated against NOISE_RMS 0.18; the pool's loops are 0.2: this trim restores their level. */
export const BED_TRIM = BED_NOISE_RMS / POOL_NOISE_RMS;
/**
 * The music's level into its bus: unity. (The legacy master's 0.63 is retired: Ink & Air sets its own level with
 * the Music's DEFAULT_MASTER_GAIN, calibrated against the ambience over 180–240 s.)
 */
export const MUSIC_TRIM = 1;
/** The ambience's output trim (+1.3 dB) for the −39 LUFS calm scene. */
export const AMBIENCE_TRIM_DB = 1.3;
export const AMBIENCE_TRIM = dbToGain(AMBIENCE_TRIM_DB);
/**
 * The lane shares of the engine's one voice pool: the engine's own VOICE_LANES (music 8, world 5, ui 2,
 * ceremonial 5). Ceremonial cues may borrow idle music and world capacity; the world may borrow idle music seats.
 */
export const HARBOUR_VOICE_LANES: Readonly<Record<VoiceLane, number>> = VOICE_LANES;
/** The ambience's own voice lanes: pausing or trimming it never touches the music's voices. */
export const AMBIENCE_LANES: readonly VoiceLane[] = ["world", "ceremonial", "ui"];
/** The droplet loop's PCM (the beds bake it once). */
export const DROPLET_BYTES = Math.round(DROPLET_SEC * DROPLET_RATE) * 4;
/** A manifest that would not load is asked for again after 30, 60 and 120 s, then not until the next play session. */
const MANIFEST_RETRIES = 3, MANIFEST_BACKOFF_SEC = 30;
const DROPLET_KEY = Symbol("droplets");
const NATURE_IDS = { birds: "garden-birds", crickets: "night-crickets", brook: "garden-brook" };
interface HybridBed {
  id: string;
  buf: AudioBuffer;
  sources: AudioBufferSourceNode[];
  gain: GainNode;
  nodes: AudioNode[];
  /** Lets go of the store's PCM once both reads have stopped. */
  free: (() => void) | null | undefined;
  evictId?: string | undefined;
}
/** The one-shots' fade when the sound is switched off or hidden, before they are released outright. */
const PAUSE_RETRACT_SEC = 0.03;
/** The Cove's bell plays the tolling clip at its own pitch (D2, in key). */
export const COVE_BELL_RATE = 1;
/** The governor's foghorn cooldown, just under the horn's own 26–32 s period. */
const HORN_COOLDOWN = 25;

/**
 * Zoom → Air geography (Phase 3): the ambience's Air send holds AIR_SENDS.ambience (0.12) at the Waterline
 * (zoom ≤ 0.25) and rises to 0.34 at the Atlas (zoom 1), so the far view sits in more air; the music's send
 * never moves. Near-field laps and the falls' presence thin with it (by far², so the heart's mid zoom is kept).
 */
export const AIR_ZOOM_FROM = 0.25;
export const AMBIENCE_AIR_FAR = 0.34;
export const airFar = (zoom: number): number => clamp01((zoom - AIR_ZOOM_FROM) / (1 - AIR_ZOOM_FROM));
export const ambienceAirSendFor = (zoom: number): number => AIR_SENDS.ambience + (AMBIENCE_AIR_FAR - AIR_SENDS.ambience) * airFar(zoom);
/** How far the near field (laps, the falls) thins at the Atlas: × (1 − NEAR_THIN · far²). */
export const NEAR_THIN = 0.35;
/** Wreck Cove's hush: from cove 0.2 the cicadas and halyards fade (by 0.7 at cove 0.7); the gulls are already gone. */
export const coveHush = (cove: number): number => 1 - 0.7 * clamp01((cove - 0.2) / 0.5);
/** The anniversary's ma: its rin waits this long (s) after the cove goes quiet. */
export const ANNIVERSARY_MA_SEC = 9;
/** Live chimes' gains on the cue bus (0 B PCM fallbacks while the music is not loaded). */
export const ANNIVERSARY_GAIN = 0.05, LAMP_GAIN = 0.03, CIVIC_GAIN = 0.025;
/** The rin's partials [ratio, gain] (struck-bronze's modes, without its PCM). */
const RIN_PARTIALS: ReadonlyArray<readonly [number, number]> = [[1, 1], [2.83, 0.3], [5.42, 0.1]];
const D4 = 293.66;
/** The nearest D, G or A (3-limit over D4) to `hz`, in its own octave. */
export function dgaHz(hz: number): number {
  if (!(hz > 0) || !Number.isFinite(hz)) return D4;
  const oct = 2 ** Math.floor(Math.log2(hz / D4));
  let best = D4 * oct;
  for (const r of [1, 4 / 3, 1.5, 2]) { const c = D4 * oct * r; if (Math.abs(Math.log(c / hz)) < Math.abs(Math.log(best / hz))) best = c; }
  return best;
}

/**
 * The idle settle: after 3–4 min unwatched the whole mix eases down 1.5 dB, and after 10–20 min a further 1.5 dB;
 * it always breathes a slow ±1.5 dB (two incommensurate swells, 2.5 and ~3.9 min) so the scene never sits
 * stationary. In dB.
 */
export function settleDb(attention: number, t: number, phase = 0, deepAttention = 1): number {
  const breath = 0.6 * Math.sin((2 * Math.PI * t) / 150 + phase) + 0.4 * Math.sin((2 * Math.PI * t) / 233 + 2.1 * phase + 1);
  return settleTierDb(attention, deepAttention) + 1.5 * breath;
}

/** The settle's two idle tiers alone (dB, without the breath): 0, −1.5 or −3 (and anything between). */
export function settleTierDb(attention: number, deepAttention = 1): number {
  const a = Math.max(0, Math.min(1, Number.isFinite(attention) ? attention : 1));
  const d = Math.max(0, Math.min(1, Number.isFinite(deepAttention) ? deepAttention : 1));
  return -1.5 * (1 - a) - 1.5 * (1 - d) + 0;   // + 0: full attention is +0 dB, never −0
}

/** The settle's glide: any input blooms it back (τ 2 s), an idle tier tapers it slowly (τ 8 s), the breath 0.5 s. */
export const SETTLE_RISE_TAU_SEC = 2.0;
export const SETTLE_FALL_TAU_SEC = 8.0;
export const SETTLE_BREATH_TAU_SEC = 0.5;

/** 0 → 1 over [a, b], 1 until c, → 0 over [c, d] (hours). */
const trap = (h: number, a: number, b: number, c: number, d: number) =>
  Math.max(0, Math.min(1, (h - a) / (b - a), (d - h) / (d - c)));

/**
 * The day clock (time of day is decorative): the dawn chorus 05–07 h, the noon hush 12–14 h, and the deep
 * night 22–04 h. Each 0..1, fading over the hour at its edges. `hour` = the light hour.
 */
export function dayClock(hour: number): { chorus: number; hush: number; deep: number } {
  const h = ((hour % 24) + 24) % 24;
  return {
    chorus: trap(h, 4.6, 5.3, 7, 7.8),
    hush: trap(h, 11.3, 12.2, 13.8, 14.6),
    deep: Math.max(trap(h, 21.4, 22.4, 24.5, 25), trap(h, -1, -0.5, 3.6, 4.5)),
  };
}

/** Twilight 0..1: the dawn (04:30–07:00) and dusk (17:20–20:00) when the higurashi cicadas sing. */
export function twilight(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  return Math.max(trap(h, 4.5, 5.2, 6.2, 7), trap(h, 17.3, 18, 19.3, 20));
}

/**
 * Strikes of the harbour bell as the clock enters hour `h`: one, from 06 to 22 h, three at noon at most;
 * never a counting peal (sixteen tolls at 16 h would be a jolt), never at night.
 */
export function hourStrikes(h: number): number {
  return h >= 6 && h <= 22 ? (h === 12 ? 3 : 1) : 0;
}

/**
 * The wind's swell at the listener from the shared gust field: a lull 0.35–0.5, a full paw up to ~1.85 in a
 * DEWS blow (the field's shape decides WHEN, only the wind strength decides HOW MUCH). `flutter` 0..1.
 */
export function gustSwell(paw: number, wind: number, gust: number, flutter: number): number {
  const c = (x: number) => (x > 0 ? (x < 1 ? x : 1) : 0);
  return 0.35 + 0.15 * c(flutter) + c(paw) * (0.25 + 0.85 * c(wind) + 0.25 * c(gust));
}

/** Event-rate multiplier of the settle: 1 while watched … 0.7 (~30 % sparser) when settled. */
export const settleRate = (attention: number) => 0.7 + 0.3 * Math.max(0, Math.min(1, attention));

/** Afternoon cicada weight 0..1 by summer weight, fading in 11–13h and out 17–19h (world hour). */
export function cicadaLevel(summer: number, hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  const up = Math.max(0, Math.min(1, (h - 11) / 2)), down = Math.max(0, Math.min(1, (19 - h) / 2));
  return Math.max(0, Math.min(1, summer)) * Math.min(up, down);
}

/** Calls thin while the cicadas play: 1 = untouched … 0.35 under a full chorus. */
export function birdThinning(cicada: number): number {
  return 1 - 0.65 * Math.max(0, Math.min(1, cicada));
}

function natureLevel(role: HybridNatureRole, inputs: AmbienceInputs): number {
  const { night, storm, rain, snow, garden, summer, autumn, hour, waterfall } = inputs;
  const fair = (1 - 0.85 * storm) * (1 - 0.8 * rain);
  if (role === "birds") {
    return clamp01((0.8 - night) / 0.35) * fair * (0.25 + 0.75 * garden) * (0.4 + 0.6 * (1 - snow))
      * birdThinning(cicadaLevel(summer, hour)) * (0.6 + 0.4 * dayClock(hour).chorus);
  }
  if (role === "crickets") {
    return clamp01((night - 0.25) / 0.35) * fair * (0.3 + 0.7 * Math.min(1, summer + autumn))
      * (1 - snow) * (0.35 + 0.65 * garden);
  }
  return Math.max(waterfall, 0.5 * garden) * (1 - 0.7 * snow) * (1 - 0.5 * night) * (1 - 0.6 * storm);
}

type Bus = "ambience" | "cue" | "ui";
interface KindSpec {
  readonly bus: Bus;
  readonly lane: VoiceLane;
  readonly priority: number;
  /** linear gain on the clip's PCM (the clips are peak-normalised in synth/clips.ts) */
  readonly gain: number;
  /** fundamental, when the clip has one: below 250 Hz the pan folds to the centre */
  readonly f0?: number;
  /** softenSudden steps it down SOFTEN_DB */
  readonly sudden?: boolean;
}
/** Phase 3's rituals as the (separately loaded) music voices them; each falls back to a live chime when unset. */
export interface RitualHooks {
  /** A dead coin's anniversary at `at` (its ma already waited): a rin and its flageolet; falsy → the chime. */
  onAnniversary?: ((level: number, pan: number, at: number) => unknown) | null;
  /** The sole distant D2 bonshō at `at` (the ambience ducks for it only when a voice sounds). */
  onBonsho?: ((level: number, pan: number, at: number) => unknown) | null;
  /** A lamp's note (the music's rin). */
  onLampNote?: ((freqHz: number, pan: number, vel: number, at: number) => void) | null;
  /** A mint's or a burn's two-note ripple. */
  onCivicRipple?: ((kind: "mint" | "burn", pan: number, level: number, at: number) => void) | null;
}

/** Every kind's bus, voice lane, priority and level. Levels are Phase 1C's first calibration (1D meters them). */
const KIND: Readonly<Record<ClipKind, KindSpec>> = {
  shore: { bus: "ambience", lane: "world", priority: 1.5, gain: 0.12 },
  lap: { bus: "ambience", lane: "world", priority: 1, gain: 0.25 },
  reef: { bus: "ambience", lane: "world", priority: 1.5, gain: 0.12, f0: 120 },
  crackle: { bus: "ambience", lane: "world", priority: 1, gain: 0.22 },
  press: { bus: "ambience", lane: "world", priority: 1, gain: 0.12 },
  halyard: { bus: "ambience", lane: "world", priority: 1, gain: 0.25 },
  bell: { bus: "cue", lane: "ceremonial", priority: 3, gain: 0.11, f0: BELL_A4, sudden: true },
  gull: { bus: "ambience", lane: "world", priority: 2, gain: 0.14 },
  plover: { bus: "ambience", lane: "world", priority: 2, gain: 0.12 },
  drip: { bus: "ambience", lane: "world", priority: 1, gain: 0.16 },
  thunder: { bus: "cue", lane: "world", priority: 2.5, gain: 0.55, sudden: true },
  rumble: { bus: "cue", lane: "world", priority: 2.5, gain: 0.6, f0: 50, sudden: true },
  cicada: { bus: "ambience", lane: "world", priority: 2, gain: 0.07 },
  rustle: { bus: "ambience", lane: "world", priority: 1, gain: 0.05 },
  mallet: { bus: "ambience", lane: "world", priority: 1, gain: 0.18 },
  nightjar: { bus: "ambience", lane: "world", priority: 2, gain: 0.08 },
  tolling: { bus: "cue", lane: "ceremonial", priority: 3, gain: 0.07, f0: TOLL_D2, sudden: true },
  conch: { bus: "cue", lane: "ceremonial", priority: 3, gain: FAR_GAIN, f0: CONCH_A3 },
  swish: { bus: "ambience", lane: "world", priority: 2, gain: PASS_GAIN },
  flap: { bus: "ambience", lane: "world", priority: 2, gain: PASS_GAIN },
  unroll: { bus: "ui", lane: "ui", priority: 0, gain: CUE_GAIN },
  latch: { bus: "ui", lane: "ui", priority: 0, gain: CUE_GAIN },
  flick: { bus: "ui", lane: "ui", priority: 0, gain: CUE_GAIN },
};

/** Each By ear cue id's audition clip (null: a live synth, no clip). Ids outside DATA_CUE_CLAUSES never audition. */
export const AUDITION_CLIP: Readonly<Record<string, readonly [ClipKind, number] | null>> = {
  surf: ["shore", 0.8], shoals: ["reef", 1], wind: ["rustle", 1.6], rain: ["drip", 1], thunder: ["rumble", 0.5], "storm-weight": ["rumble", 0.5],
  "recovery-one-third": null, "stale-veil": null, foghorn: null, kento: null,
  "pharos-breath": null, "pharos-fire": ["crackle", 0.6], "pharos-cadence": null, mint: null, burn: null,
  "ship-depeg-sawari": null, "cove-death": ["tolling", 0.7], "cove-anniversary": null,
};

/** A one-shot kind's linear gain on its clip (tests, the mix report). */
export const kindGain = (kind: ClipKind): number => KIND[kind].gain;

interface PendingThunder { kind: ClipKind; at: number; level: number; pan: number; rate: number; near: boolean; motion: boolean }
/** A cold roll may trail its original deadline by at most one second. */
const THUNDER_LATENESS = 1;

/** An event cue waiting for its time (and its clip) before it meets the governor. */
interface QueuedCue {
  kind: string;
  tier: CueTier;
  at: number;
  /** the clip it needs ready first (lazy kinds), if any */
  clip?: ClipKind;
  /** how long past `at` it may wait for that clip */
  wait: number;
  /** its level, for onPlay's report of a cue that never sounded */
  level: number;
  motion?: boolean;
  /** Asked again when the cue falls due: false drops it (the truth or the setting behind it has gone). */
  valid?: () => boolean;
  run: (at: number) => void;
}

const clamp01 = (x: number) => (x > 0 ? (x < 1 ? x : 1) : 0);
const clampPan = (x: number, w = 1) => Math.max(-w, Math.min(w, Number.isFinite(x) ? x : 0));

export class Ambience {
  readonly engine: HarbourAudio;
  readonly hybrid: HybridSampleStore | null;
  private dropletsReserved = false;
  private hybridDiurnal: "birds" | "crickets" | null = null;
  private readonly hybridBeds = new Map<HybridNatureRole, HybridBed>();
  private readonly fadingBeds = new Set<HybridBed>();
  private manifestRequested = false;
  /** Failed manifest reads this play session, and when the next may go out (audio time). */
  private manifestFails = 0;
  private manifestAt = -Infinity;
  private hybridWanted = "";
  private hybridRetryAt = 0;
  /** Phase 3's ritual hooks (the controller sets them while the music is loaded). */
  onAnniversary: NonNullable<RitualHooks["onAnniversary"]> | null = null;
  onBonsho: NonNullable<RitualHooks["onBonsho"]> | null = null;
  onLampNote: NonNullable<RitualHooks["onLampNote"]> | null = null;
  onCivicRipple: NonNullable<RitualHooks["onCivicRipple"]> | null = null;
  private foleyEngine: UiFoley | null = null;
  private airSendAim: number = AIR_SENDS.ambience;
  private readonly inputs: AmbienceInputs = { ...DEFAULTS };
  private rnd: () => number;
  private readonly seed: number;
  private readonly bank: ClipBank;
  private readonly voices: VoicePool;
  private readonly governor: CueGovernor;
  private beds: AudioBeds | null = null;
  /** beds → this 0.9 trim → ambIn */
  private readonly bedTrim: GainNode;
  /** the ambience's sum (one-shots and beds) carrying the settle, then its mode gate */
  private readonly ambIn: GainNode;
  private readonly ambGate: GainNode;
  private readonly cueGate: GainNode;
  /** The cue bus's direct Air send (mirrors cueGate's mode gate); null without a live Air. */
  private readonly cueWetGate: GainNode | null;
  /** Far ambience one-shots' direct Air send (settled like ambIn), behind its own mirror of the ambience gate. */
  private readonly ambAirIn: GainNode | null;
  private readonly ambAirGate: GainNode | null;
  /** Owned audition lane: bounded to AUDITION_SEC, cancelled on pause/mute/dispose/next audition. */
  private auditioning = false;
  private auditionGate: GainNode | null = null;
  private auditionSources: AudioScheduledSourceNode[] = [];
  private auditionEnd = 0;
  /** The mode lets the cue bus sound: a muted cue never ducks what does. */
  private cueEnabled: boolean;
  private readonly onBedsFailed: (() => void) | undefined;
  private readonly musicGate: GainNode;
  private readonly musicLayerGates: Record<MusicLayerName, GainNode>;
  private music: AudioNode | null = null;
  private phraseActive: boolean | null = null;
  /** The music's formant hint (setMusicFormantHz); null when none. */
  musicFormantHz: number | null = null;
  private readonly onHorn: ((atSec: number) => void) | undefined;
  private readonly onPlay: AmbienceOptions["onPlay"];
  private readonly breathPhase: number;
  private readonly aims = new Map<AudioParam, number>();
  private attnAim = -1;
  /** The music bus's settle trim as it glides (the graph's own glide is 0.5 s: the taper is shaped here). */
  private attnLevel = -1;
  /** The breath-free settle tier (dB) last stepped, and the tier glide held until `tierUntil`. */
  private tierDb: number | null = null;
  private tierTau = SETTLE_BREATH_TAU_SEC;
  private tierUntil = -Infinity;
  private moodKey = "";
  private snowAim = -1;
  /** the eaves' wetness: a leaky integrator of the rendered rain (rise τ 8 s, decay τ 45 s) */
  private wetness = 0;
  private lastStep = -1;
  private fogged = false;
  private softenSudden = false;
  private queued: QueuedCue[] = [];
  private thunders: Array<{ at: number; end: number }> = [];
  private pendingThunder: PendingThunder[] = [];
  private pendingBeam: { peak: number; pan: number; period: number; at: number } | null = null;
  private lastHour = -1;
  private timer = 0;
  private idle: number | null = null;
  private idleCallback = false;
  private pumpEpoch = 0;
  private paused: boolean;
  private readonly manual: boolean;
  private disposed = false;
  private disposal: Promise<void> | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private finishFade: (() => void) | null = null;
  private next = {
    wave: 0, lap: 0, reef: 0, gull: 0, tap: 0, horn: 0, crackle: 0, press: 0, refresh: 0,
    drip: 0, cicada: 0, rustle: 0, ship: 0, burn: 0, nightjar: 0,
  };
  private setLeft = 0;
  private swells = 0;
  /** the audio time the beds (and the arrival) started */
  private born: number;
  private pressN = 0;
  private ship = { left: 0, beat: 0.6, at: 0 };

  constructor(readonly ac: BaseAudioContext, opts: AmbienceOptions = {}) {
    this.manual = !!opts.manual;
    this.paused = !!opts.paused;
    this.onHorn = opts.onHorn;
    this.onPlay = opts.onPlay;
    this.onBedsFailed = opts.onBedsFailed;
    const open: ModeGates = opts.modeGates ?? {}, cue = open.cue === false ? 0 : 1;
    this.cueEnabled = !!cue;
    this.seed = (opts.seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0;
    this.rnd = makeRng(this.seed);
    const bankSeed = Math.floor(this.rnd() * 2 ** 31);
    this.breathPhase = this.rnd() * Math.PI * 2;

    const engineOptions: HarbourAudioOptions = {
      seed: this.seed,
      manual: this.manual,
      noise: this.manual ? "sync" : "sliced",
      paused: this.paused && !this.manual,
      voiceLanes: HARBOUR_VOICE_LANES,
      governorCooldowns: { foghorn: HORN_COOLDOWN, audition: AUDITION_SEC + 0.25 },
      ...(opts.destination !== undefined ? { destination: opts.destination } : {}),
      ...(opts.volumeStep !== undefined ? { volumeStep: opts.volumeStep } : {}),
      ...(opts.waitForWorklet !== undefined ? { waitForWorklet: opts.waitForWorklet } : {}),
    };
    this.engine = createHarbourAudio(ac, engineOptions);
    const preload = typeof opts.hybrid === "object" ? opts.hybrid : undefined;
    this.hybrid = opts.hybrid === false || (opts.hybrid === undefined && this.manual) ? null
      : createHybridLoader(ac, this.engine, {
        ...(preload ? { manifest: preload.manifest, predecoded: preload.predecoded } : {}),
        onReady: () => this.syncHybridBeds(),
        onEvict: (id) => this.stopBedsOf(id),
      });
    if (this.paused) this.hybrid?.setPaused(true);
    const graph = this.engine.graph;
    // one pool, one governor: the engine's (the music joins the same ones, so VOICE_CAP is never split)
    this.voices = this.engine.voices;
    this.governor = this.engine.governor;
    // the bank gets what the Air (at this context's rate), the noise pool, the droplets and the music leave
    const budget = clipBankBudgetFor({ totalBytes: PCM_BUDGET_BYTES, airBytes: graph.bytes, noiseBytes: NOISE_POOL_BYTES, dropletBytes: DROPLET_BYTES });
    // Even a late switch to native Air must fit, including at 192 kHz where the usual bank floor is too large.
    const headroom = PCM_BUDGET_BYTES - Math.max(graph.bytes, graph.air?.nativeBytes ?? 0)
      - NOISE_POOL_BYTES - DROPLET_BYTES - UI_GRAIN_BYTES - MUSIC_PCM_RESERVE_BYTES;
    this.bank = new ClipBank(ac, bankSeed, {
      budgetBytes: Math.min(budget, Math.max(0, headroom)),
      ledger: this.engine,
      reclaim: () => {
        if (!this.hybrid?.evictOldest?.()) return false;
        this.hybridRetryAt = this.ac.currentTime + 15;
        return true;
      },
    });

    const gain = (v: number) => { const g = ac.createGain(); g.gain.value = v; return g; };
    const ambLevel = open.ambience === false ? 0 : AMBIENCE_TRIM;
    this.ambGate = gain(ambLevel); this.ambGate.connect(graph.input.ambience);
    this.ambIn = gain(1); this.ambIn.connect(this.ambGate);
    this.bedTrim = gain(BED_TRIM); this.bedTrim.connect(this.ambIn);
    this.cueGate = gain(cue); this.cueGate.connect(graph.input.cue);
    this.cueWetGate = graph.input.air ? gain(cue) : null;
    if (this.cueWetGate && graph.input.air) this.cueWetGate.connect(graph.input.air);
    this.ambAirGate = graph.input.air ? gain(ambLevel) : null;
    this.ambAirIn = this.ambAirGate ? gain(1) : null;
    if (this.ambAirGate && this.ambAirIn && graph.input.air) { this.ambAirIn.connect(this.ambAirGate); this.ambAirGate.connect(graph.input.air); }
    this.musicGate = gain(open.music === false ? 0 : 1); this.musicGate.connect(graph.input.music);
    const layerGate = (name: MusicLayerName) => {
      const g = gain(open.music === false ? 0 : MUSIC_TRIM);
      g.connect(graph.input.musicLayers[name]);
      return g;
    };
    this.musicLayerGates = { pad: layerGate("pad"), lead: layerGate("lead"), accomp: layerGate("accomp"), bass: layerGate("bass") };
    // nothing sounds until the beds start their on-ramp (the gate's intended level is still unity)
    graph.holdGate(ONRAMP_FLOOR, 1);

    // A gentle lap first, a gull near 4 s, then a seeded wash in calm water. All move with startBeds.
    const now = ac.currentTime, t = now + 0.3, r = this.rnd;
    this.born = now;
    this.next = {
      wave: now + 8 + 10 * r(), lap: t, reef: t + 1.5, gull: now + 3.7 + r() * 0.6, tap: t + 1.5, horn: t + 3,
      crackle: t, press: t + 0.5, refresh: t + 20, drip: t + 1, cicada: t + 2 + r() * 6, rustle: t + 2,
      ship: t + 2, burn: t, nightjar: t + 30 + r() * 60,
    };

    if (this.engine.noisePool) this.startBeds(this.engine.noisePool);
    else void this.engine.noiseReady.then((pool) => { if (pool) this.startBeds(pool); else if (!this.disposed) this.onBedsFailed?.(); });
    if (this.manual) this.bank.buildAll();
    else if (!this.paused) {
      this.pump();
      this.timer = window.setInterval(() => this.step(), TICK_MS);
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // the engine's surface (probes, the controller, Phase 1D's 10-channel stems)
  // ---------------------------------------------------------------------------------------------------------

  get taps(): AudioTaps { return this.engine.graph.taps; }
  get limiterReady(): Promise<LimiterMode> { return this.engine.limiterReady; }
  get limiterMode(): LimiterMode { return this.engine.limiterMode; }
  get noiseReady(): Promise<unknown> { return this.engine.noiseReady; }
  /** Scheduling (not disposed, not paused): cues received now can sound. */
  get active(): boolean { return !this.disposed && !this.paused; }
  /** Shared PCM ledger, including the droplet loop even if its reservation was refused. */
  get bytes(): number {
    return this.engine.bytes + (this.beds && !this.dropletsReserved ? DROPLET_BYTES : 0);
  }

  /** A music phrase is (or stops) sounding: the ambience's 561 Hz pocket deepens under it. Idempotent. */
  setPhraseActive(active: boolean, at = this.ac.currentTime): void {
    if (this.disposed || active === this.phraseActive) return;
    this.phraseActive = active;
    this.engine.graph.setPocket(active ? 1 : 0, at);
  }
  /**
   * The music's current formant (Hz): the Matsukaze pine-wind formant follows it (scale-locked), so the wind
   * sings in the music's key. null (or a bad value) returns the beds to their own D6 / A6 formant.
   */
  setMusicFormantHz(hz: number): void {
    if (this.disposed) return;
    this.musicFormantHz = Number.isFinite(hz) && hz > 0 ? hz : null;
    if (this.beds && !this.paused) this.beds.update(this.bedInputs(), this.ac.currentTime);
  }
  setVolumeStep(step: number): void {
    if (this.disposed || !Number.isFinite(step)) return;
    if (step <= 0) {
      this.stopAudition();
      this.queued = this.queued.filter((q) => q.kind !== "audition");
      this.governor.discardPending("audition");
    }
    this.engine.graph.setVolumeStep(step);
  }
  setBalance(mode: BalanceMode): void { if (!this.disposed) this.engine.graph.setBalance(mode); }
  setOutputMode(mode: OutputMode): void { if (!this.disposed) this.engine.graph.setOutputMode(mode); }
  /** Mute or open whole buses (a sound mode's choice), with a short glide. */
  setModeGates(gates: ModeGates): void {
    if (this.disposed) return;
    if (gates.cue !== undefined) this.cueEnabled = gates.cue;
    const t = this.ac.currentTime;
    const glide = (p: AudioParam, on: boolean | undefined) => {
      if (on === undefined) return;
      p.cancelScheduledValues(t);
      p.setTargetAtTime(on ? 1 : 0, t, 0.08);
    };
    glide(this.musicGate.gain, gates.music);
    if (gates.music !== undefined) {
      for (const g of Object.values(this.musicLayerGates)) {
        g.gain.cancelScheduledValues(t);
        g.gain.setTargetAtTime(gates.music ? MUSIC_TRIM : 0, t, 0.08);
      }
    }
    if (gates.ambience !== undefined) {
      for (const g of [this.ambGate, this.ambAirGate]) {
        if (!g) continue;
        g.gain.cancelScheduledValues(t);
        g.gain.setTargetAtTime(gates.ambience ? AMBIENCE_TRIM : 0, t, 0.08);
      }
    }
    glide(this.cueGate.gain, gates.cue);
    if (this.cueWetGate) glide(this.cueWetGate.gain, gates.cue);
  }
  /** Soften sudden sounds: thunder and bells step down SOFTEN_DB. */
  setSoftenSudden(on: boolean): void { this.softenSudden = on; }
  /**
   * Idle housekeeping: the engine's trim (idle Air lanes, stray voices); while the sound is off (paused or the
   * context suspended) also every one-shot still held and the bank's lazy PCM. A playing harbour keeps its lazy
   * kinds: the scene asked for them.
   */
  trim(): void {
    if (this.disposed) return;
    this.engine.trim();
    const off = this.paused || this.ac.state !== "running";
    if (!off) return;
    this.releaseVoices();
    this.bank.trim();
  }
  /** The master fade (the controller's toggle-off and toggle-on). */
  fadeOut(seconds = 0.16): void { if (!this.disposed) this.engine.graph.fadeOut(seconds); }
  fadeIn(seconds = 0.4): void { if (!this.disposed) this.engine.graph.fadeIn(seconds); }
  /** The emergency mute: the master gate at `level` at once, whatever the clock is doing (fadeIn reopens it). */
  holdGate(level: number, target?: number): void { if (!this.disposed) this.engine.graph.holdGate(level, target); }

  // ---------------------------------------------------------------------------------------------------------
  // lifecycle
  // ---------------------------------------------------------------------------------------------------------

  /** The beds start once the noise pool is ready: the on-ramp and the arrival's deadlines start with them. */
  private startBeds(pool: NoisePool | null): void {
    // never built (nor its on-ramp started) while paused: resume() starts them
    if (this.disposed || this.beds || !pool || (this.paused && !this.manual)) return;
    const b = pool.buffers;
    if (!b.seaBrown || !b.windLowBrown || !b.foamPink || !b.windPink || !b.rainPink) return;
    const set: BedNoiseSet = { seaBrown: b.seaBrown, windLowBrown: b.windLowBrown, foamPink: b.foamPink, windPink: b.windPink, rainPink: b.rainPink };
    try { this.beds = createAudioBeds(this.ac, set, { ambience: this.bedTrim, cue: this.cueGate }, this.seed); }
    catch (e) {
      if (!this.onBedsFailed) throw e;
      this.onBedsFailed();
      return;
    }
    this.dropletsReserved = this.engine.reserveExternal(DROPLET_KEY, DROPLET_BYTES);
    // A warm sample cache can fill before the sliced noise build finishes on high-rate live contexts.
    if (!this.dropletsReserved && this.hybrid) {
      for (const { id, kind } of this.hybrid.entries()) {
        if (kind === "koto" || !this.hybrid.get(id)) continue;
        this.hybrid.evict(id);
        this.dropletsReserved = this.engine.reserveExternal(DROPLET_KEY, DROPLET_BYTES);
        if (this.dropletsReserved) break;
      }
      this.syncHybridBeds();
    }
    const start = this.ac.currentTime, delay = start - this.born;
    this.born = start;
    for (const key of Object.keys(this.next) as Array<keyof typeof this.next>) this.next[key] += delay;
    this.engine.graph.rampGate(ONRAMP_FLOOR, ONRAMP, start);
    this.beds.update(this.bedInputs(), start);
    const beam = this.pendingBeam;
    this.pendingBeam = null;
    if (beam && beam.at + 0.5 * beam.period > start) this.beds.triggerBeamBreath(beam.peak, beam.pan, beam.period, beam.at);
  }

  /**
   * Pause JS work and discard pending event cues; beds and deadlines keep their audio clock. The engine's
   * sliced builds stop too, and every ambience one-shot still sounding (a bell's or a roll's tail; the world,
   * ceremonial and ui lanes, never the music's) is faded over 30 ms and then released outright: nothing resumes
   * minutes later on a frozen clock or pins a lazy clip's PCM.
   */
  pause(): void {
    if (!this.disposed) {
      this.hybrid?.setPaused(true);
      const liveFade = !this.manual && this.ac.state === "running";
      if (liveFade) {
        for (const bed of this.fadingBeds) bed.evictId = undefined;
        for (const role of [...this.hybridBeds.keys()]) this.fadeHybridBed(role);
      } else {
        for (const bed of this.hybridBeds.values()) { bed.evictId = undefined; this.disconnectHybridBed(bed); }
        this.hybridBeds.clear();
        for (const bed of [...this.fadingBeds]) { bed.evictId = undefined; this.disconnectHybridBed(bed); }
      }
      this.hybridWanted = "";
      this.manifestRequested = false;
      this.manifestFails = 0; this.manifestAt = -Infinity;
      this.engine.pause();
      // the ambience's own lanes only: the music pauses (and releases) its voices itself
      this.voices.retractLanes(AMBIENCE_LANES, PAUSE_RETRACT_SEC);
      if (this.releaseTimer === null) {
        // a suspended (or offline) clock will not run the fade: release at once; a running one after the fade
        if (this.manual || this.ac.state !== "running") this.releaseVoices();
        else this.releaseTimer = setTimeout(() => { this.releaseTimer = null; if (this.paused) this.releaseVoices(); }, (PAUSE_RETRACT_SEC + 0.03) * 1000);
      }
    }
    this.paused = true;
    this.stopAudition();
    this.cancelBeam();
    this.beds?.cancelFoghorn();
    this.pendingThunder.length = 0;
    this.queued.length = 0;
    // a frozen clock stamps these with the very moment it resumes at: flush() alone would keep them
    this.governor.discardPending();
    this.lastHour = -1;
    clearInterval(this.timer); this.timer = 0;
    this.pumpEpoch++;
    if (this.idle !== null) {
      if (this.idleCallback) cancelIdleCallback(this.idle);
      else clearTimeout(this.idle);
      this.idle = null;
    }
  }

  /** Stop and release every ambience one-shot now (the beds stay; the music's lane is the music's own). */
  private releaseVoices(): void {
    if (this.releaseTimer !== null) { clearTimeout(this.releaseTimer); this.releaseTimer = null; }
    for (const bed of [...this.fadingBeds]) { bed.evictId = undefined; this.disconnectHybridBed(bed); }
    this.voices.releaseLanes(AMBIENCE_LANES);
  }

  /** Resume once, preserving partially synthesised clips, deadlines and the beds; no backlog of cues. */
  resume(): void {
    if (this.disposed || !this.paused) return;
    this.paused = false;
    // the last pause's release would otherwise cut short the fade of the next one
    if (this.releaseTimer !== null) { clearTimeout(this.releaseTimer); this.releaseTimer = null; }
    this.engine.resume();
    // the noise pool may have finished (or finish) while paused: the beds start now, not while paused
    if (!this.beds && this.engine.noisePool) this.startBeds(this.engine.noisePool);
    this.hybrid?.setPaused(false);
    this.syncHybridBeds();
    this.governor.flush(this.ac.currentTime);
    if (this.manual) return;
    this.timer = window.setInterval(() => this.step(), TICK_MS);
    // The lookahead still covers the next tick. An extra step at frozen time would advance RNG state.
    this.pump();
  }

  /** Synthesise the bank in idle slices, retaining cancellable handles for both scheduling paths. */
  private pump = (): void => {
    if (this.disposed || this.paused || this.manual || this.idle !== null || !this.bank.pending) return;
    const epoch = this.pumpEpoch;
    const ric = globalThis.requestIdleCallback;
    const go = (budget: number) => {
      if (this.disposed || this.paused || epoch !== this.pumpEpoch) return;
      this.idle = null;
      if (this.bank.work(budget)) {
        this.idleCallback = false;
        this.idle = window.setTimeout(() => {
          if (epoch !== this.pumpEpoch) return;
          this.idle = null;
          this.pump();
        }, 0);
      }
    };
    this.idleCallback = !!ric;
    if (ric) this.idle = ric((d) => go(Math.max(2, Math.min(6, d.timeRemaining()))), { timeout: 250 });
    else this.idle = window.setTimeout(() => go(4), 16);
  };

  /** Release voices, beds, PCM and the engine once. Toggle-off fades; teardown can interrupt that fade. */
  dispose(fade = true): Promise<void> {
    if (this.disposal) {
      if (!fade) this.finishFade?.();
      return this.disposal;
    }
    this.pause();
    this.disposed = true;
    for (const bed of [...this.hybridBeds.values(), ...this.fadingBeds]) {
      bed.evictId = undefined;
      this.disconnectHybridBed(bed);
    }
    this.hybridBeds.clear();
    this.hybrid?.dispose();
    if (this.releaseTimer !== null) { clearTimeout(this.releaseTimer); this.releaseTimer = null; }
    this.bank.dispose();
    this.disposal = this.release(fade);
    return this.disposal;
  }

  private async release(fade: boolean): Promise<void> {
    if (fade && this.ac.state === "running") {
      this.engine.graph.fadeOut(0.6);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => this.finishFade?.(), 680);
        this.finishFade = () => { clearTimeout(timer); this.finishFade = null; resolve(); };
      });
    }
    this.beds?.dispose();
    this.beds = null;
    if (this.dropletsReserved) this.engine.releaseExternal(DROPLET_KEY);
    this.engine.dispose(); // its voice pool (ours) and governor with it
    for (const n of [this.bedTrim, this.ambIn, this.ambGate, this.ambAirIn, this.ambAirGate, this.cueGate, this.cueWetGate, this.musicGate, ...Object.values(this.musicLayerGates), this.music]) {
      try { n?.disconnect(); } catch { /* ignore */ }
    }
    this.aims.clear();
    this.thunders.length = 0;
    this.pendingBeam = null;
  }

  // ---------------------------------------------------------------------------------------------------------
  // inputs and the scheduler
  // ---------------------------------------------------------------------------------------------------------

  set(i: Partial<AmbienceInputs>): void {
    Object.assign(this.inputs, i);
    if (i.reduced !== undefined) this.governor.setReduced(i.reduced);
    if (this.inputs.reduced) {
      // reduced motion: no breath, and no motion-derived sweep (a passing hull) still waiting for its time
      this.cancelBeam();
      if (this.queued.some((q) => q.motion)) this.queued = this.queued.filter((q) => !q.motion);
      if (this.pendingThunder.some((e) => e.motion)) this.pendingThunder = this.pendingThunder.filter((e) => !e.motion);
    }
    this.syncHybridBeds();
  }

  private syncHybridBeds(): void {
    const store = this.hybrid;
    if (!this.active || !store?.enabled) return;
    if (!store.manifest) {
      if (!this.manifestRequested && this.manifestFails <= MANIFEST_RETRIES && this.ac.currentTime >= this.manifestAt) {
        const epoch = this.pumpEpoch;
        this.manifestRequested = true;
        void store.loadManifest().then((manifest) => {
          if (epoch !== this.pumpEpoch) return; // a pause aborted it, and has already reset the count
          this.manifestRequested = false;
          if (manifest) { this.syncHybridBeds(); return; }
          this.manifestAt = this.ac.currentTime + MANIFEST_BACKOFF_SEC * 2 ** this.manifestFails++;
        });
      }
      return;
    }

    const { night, garden, waterfall } = this.inputs, t = this.ac.currentTime;
    const next = night < 0.45 ? "birds" : night >= 0.55 ? "crickets" : this.hybridDiurnal ?? (night < 0.5 ? "birds" : "crickets");
    const other = next === "birds" ? "crickets" : "birds";
    // A download for the previous time of day may also finish after the switch.
    const otherId = NATURE_IDS[other];
    const otherFading = [...this.fadingBeds].some((b) => b.id === otherId);
    if (this.hybridDiurnal !== next || (!otherFading && store.get(otherId))) {
      if (!this.manual && this.ac.state === "running" && this.hybridBeds.has(other)) {
        // Gentle ~3 s twilight crossfade; evict once the outgoing bed finishes fading out.
        this.fadeHybridBed(other, 0.7, 3, otherId);
      } else {
        this.fadeHybridBed(other);
        store.evict(otherId);
      }
      this.hybridDiurnal = next;
    }
    const roles: HybridNatureRole[] = [next];
    if (waterfall > 0.05 || garden > 0.1) roles.push("brook");
    else this.fadeHybridBed("brook");

    const ids = roles.map((role) => NATURE_IDS[role]), wanted = ids.join(",");
    // Record the request before materialize, whose onReady can run synchronously. Back off on a refused cache fill.
    if (wanted !== this.hybridWanted || (t >= this.hybridRetryAt && ids.some((id) => !store.get(id)))) {
      this.hybridWanted = wanted;
      this.hybridRetryAt = t + 10;
      if (this.manual) store.materialize(ids);
      else void store.request(ids);
    }
    for (const role of roles) {
      const id = NATURE_IDS[role], buf = store.get(id), entry = store.entry(id);
      let bed = this.hybridBeds.get(role);
      if (bed && bed.buf !== buf) {
        this.fadeHybridBed(role);
        bed = undefined;
      }
      if (!buf || !entry) continue;
      const target = clamp01(natureLevel(role, this.inputs)) * dbToGain(entry.trimDb) * Math.SQRT1_2;
      if (!bed && target > 1e-5) bed = this.startHybridBed(role, id, buf, t);
      if (!bed) continue;
      const param = bed.gain.gain;
      if (this.aims.get(param) === target) continue;
      this.aims.set(param, target);
      param.cancelScheduledValues(t);
      param.setTargetAtTime(target, t, this.manual && t <= this.born + 0.05 ? 0.05 : 2);
    }
  }

  private startHybridBed(role: HybridNatureRole, id: string, buf: AudioBuffer, t: number): HybridBed | undefined {
    const gain = this.ac.createGain();
    gain.gain.value = 0;
    gain.connect(this.ambIn);
    const bed: HybridBed = { id, buf, sources: [], gain, nodes: [gain], free: this.hybrid?.acquire?.(id) };
    try {
      for (const right of [false, true]) {
        const src = this.ac.createBufferSource();
        bed.sources.push(src);
        bed.nodes.push(src);
        src.buffer = buf;
        src.loop = true;
        src.playbackRate.value = right ? 1.008 : 1;
        if (typeof this.ac.createStereoPanner === "function") {
          const pan = this.ac.createStereoPanner();
          bed.nodes.push(pan);
          pan.pan.value = right ? 0.55 : -0.55;
          src.connect(pan).connect(gain);
        } else src.connect(gain);
        src.start(t, right ? (0.41 * buf.duration) % buf.duration : 0);
      }
    } catch {
      this.disconnectHybridBed(bed);
      return undefined;
    }
    this.hybridBeds.set(role, bed);
    return bed;
  }

  private fadeHybridBed(role: HybridNatureRole, tau = 0.005, stopSec = PAUSE_RETRACT_SEC, evictId?: string): void {
    const bed = this.hybridBeds.get(role);
    if (!bed) return;
    this.hybridBeds.delete(role);
    bed.evictId = evictId;
    this.fadingBeds.add(bed);
    const t = this.ac.currentTime, param = bed.gain.gain;
    param.cancelScheduledValues(t);
    param.setTargetAtTime(0, t, tau);
    bed.sources[0]!.onended = () => this.disconnectHybridBed(bed);
    try { for (const src of bed.sources) src.stop(t + stopSec); }
    catch { this.disconnectHybridBed(bed); }
  }

  /** The store dropped `id` under pressure: its reads end now, so the bytes they hold really come back. */
  private stopBedsOf(id: string): void {
    const now = this.manual || this.ac.state !== "running";
    for (const [role, bed] of this.hybridBeds) {
      if (bed.id !== id) continue;
      if (!now) { this.fadeHybridBed(role); continue; }
      this.hybridBeds.delete(role);
      this.disconnectHybridBed(bed);
    }
    if (now) for (const bed of [...this.fadingBeds]) if (bed.id === id) this.disconnectHybridBed(bed);
  }

  private disconnectHybridBed(bed: HybridBed): void {
    this.fadingBeds.delete(bed);
    const evictId = bed.evictId;
    bed.evictId = undefined;
    this.aims.delete(bed.gain.gain);
    bed.gain.gain.cancelScheduledValues(this.ac.currentTime);
    bed.gain.gain.value = 0;
    for (const src of bed.sources) {
      src.onended = null;
      try { src.stop(); } catch { /* already ended or never started */ }
      try { src.buffer = null; } catch { /* already released */ }
    }
    for (const node of bed.nodes) { try { node.disconnect(); } catch { /* already disconnected */ } }
    bed.free?.();
    bed.free = null;
    if (evictId && !this.disposed && ![...this.hybridBeds.values()].some((b) => b.buf === bed.buf) && this.hybrid?.get(evictId) === bed.buf) {
      this.hybrid.evict(evictId);
    }
  }

  /** The beds' inputs: the sea state, the wind, the RENDERED weather and where things lie. */
  private bedInputs(): BedInputs {
    const I = this.inputs;
    const s = I.seaAvailable ? clamp01((I.sea[0] - 0.1) / 0.75) : 0;
    // the beds read the same-named inputs as they are (the decorative presences included); the rest is shaped here
    return {
      ...I,
      seaAmp: I.seaAvailable ? 0.25 + 0.75 * s : 0,
      seaCaps: I.seaAvailable ? clamp01(0.1 + 0.9 * clamp01(I.sea[2])) : 0,
      windNow: I.wind, windPan: clampPan(I.treesPan * 0.3), gust: I.paw >= 0 ? clamp01(0.4 * I.gust + 0.6 * clamp01(I.paw)) : I.gust,
      waterfall: I.waterfall * (1 - NEAR_THIN * airFar(I.zoom) ** 2),
      ...(this.musicFormantHz !== null ? { formantHz: this.musicFormantHz } : {}),
      // reduced motion's still Pharos: a steady pure fifth while the lamp is lit and near (the breath never sweeps)
      psiFifth: I.reduced && I.psiLit && !I.stale ? clamp01(4 * I.fire) : 0, psiPan: I.firePan,
    };
  }

  /** Steer a level only when its target moved: an idle param stays cheap. */
  private aim(p: AudioParam, v: number, tc: number): void {
    const was = this.aims.get(p);
    if (was !== undefined && Math.abs(v - was) <= Math.abs(was) * 0.01 + 1e-4) return;
    this.aims.set(p, v);
    p.setTargetAtTime(v, this.ac.currentTime, was === undefined ? 0.05 : tc);
  }

  /** Scheduler: the beds and the graph follow the inputs; events are queued a little ahead of the audio clock. */
  step(): void {
    this.syncHybridBeds();
    if (this.auditionGate && this.ac.currentTime > this.auditionEnd) this.stopAudition();
    if (this.disposed || this.paused || !this.beds) return;
    const ac = this.ac, graph = this.engine.graph, now = ac.currentTime, ahead = now + LOOKAHEAD, r = this.rnd;
    const dt = this.lastStep < 0 ? 0 : Math.max(0, Math.min(60, now - this.lastStep));
    this.lastStep = now;
    this.flushThunder();
    const I = this.inputs, { zoom, wind, fog, night, storm } = I;
    const near = clamp01(1 - zoom);
    const s = I.seaAvailable ? clamp01((I.sea[0] - 0.1) / 0.75) : 0;
    // the settle: the mix eases down and thins after a few idle minutes, then a further 1.5 dB after ten to twenty
    // minutes. Only the breath-free TIER steers the glide: any input brings it back with a ~2 s bloom (τ 2.0 s),
    // an idle tier tapers slowly (τ 8.0 s), and the ±1.5 dB breath alone moves at 0.5 s. The same settle reaches
    // the music once, through the graph's music-bus trim (the music applies no idle cut of its own).
    const att = clamp01(I.attention), thin = settleRate(att), deep = clamp01(I.deepAttention);
    const tier = settleTierDb(att, deep);
    if (this.tierDb === null) this.tierDb = tier;
    else if (Math.abs(tier - this.tierDb) > 1e-6) {
      this.tierTau = tier > this.tierDb ? SETTLE_RISE_TAU_SEC : SETTLE_FALL_TAU_SEC;
      this.tierUntil = now + 3 * this.tierTau;
      this.tierDb = tier;
    }
    const settleTau = now < this.tierUntil ? this.tierTau : SETTLE_BREATH_TAU_SEC;
    const settle = dbToGain(settleDb(att, now, this.breathPhase, deep));
    this.aim(this.ambIn.gain, settle, settleTau);
    if (this.ambAirIn) this.aim(this.ambAirIn.gain, settle, settleTau);
    this.attnLevel = this.attnLevel < 0 ? settle : this.attnLevel + (settle - this.attnLevel) * (1 - Math.exp(-dt / settleTau));
    if (Math.abs(this.attnLevel - this.attnAim) > 0.004) { this.attnAim = this.attnLevel; graph.setAttention(this.attnLevel, now); }
    // altitude: from the overview the quay's detail falls away; the far view sits in more Air (Zoom → Air)
    const alt = clamp01((zoom - 0.8) / 0.2), point = 1 - 0.5 * alt, far = airFar(zoom), nearField = 1 - NEAR_THIN * far * far;
    const airSend = ambienceAirSendFor(zoom), hush = coveHush(I.cove);
    if (Math.abs(airSend - this.airSendAim) > 0.002) { this.airSendAim = airSend; graph.setAmbienceAirSend(airSend, now); }

    // ---- the RENDERED weather (rain and snow only where the precipitation gate lets them fall)
    const gate = clamp01(I.precipGate);
    const rain = clamp01(I.rain) * gate, snow = clamp01(I.snow) * gate;
    const tau = rain > this.wetness ? 8 : 45;
    this.wetness += (rain - this.wetness) * (1 - Math.exp(-dt / tau));
    const stale = !I.dewsKnown || !I.seaAvailable || !I.psiLit ? 0.6 : 0;
    const room = geniusLoci(I);
    const mood = { night: clamp01(night), fog: clamp01(fog), rain, stale, ...room, still: I.reduced };
    const key = [mood.night, mood.fog, mood.rain, mood.stale, room.place, room.enclosure, +I.reduced].map((v) => v.toFixed(2)).join();
    if (key !== this.moodKey) { this.moodKey = key; graph.setMood(mood, now); }
    if (Math.abs(snow - this.snowAim) > 0.005) { this.snowAim = snow; graph.setSnow(snow, now); }
    this.beds.update(this.bedInputs(), now);
    graph.tick(now);
    this.voices.sweep(now);

    // ---- what the scene asks of the bank (lazy kinds are synthesised only when wanted)
    const quiet = (1 - clamp01(rain * 1.6)) * (1 - 0.9 * storm) * (1 - snow);
    const cicadas = clamp01(I.summer + 0.3 * I.spring + 0.2 * I.autumn) * twilight(I.hour) * quiet;
    const jars = clamp01((night - 0.6) / 0.3) * clamp01(I.summer + 0.5 * I.spring + 0.3 * I.autumn) * (1 - clamp01(rain * 2)) * (1 - 0.9 * storm);
    const rustle = Math.pow(wind, 1.2) * (I.autumn + 0.35 * (I.spring + I.summer) + 0.04 * I.winter) * (1 - 0.7 * this.wetness);
    const yard = I.ship * (1 - clamp01((night - 0.4) / 0.2)) * (1 - clamp01(rain * 1.5)) * (1 - 0.8 * storm);
    const gulls = night < 0.5 && I.cove < 0.3 && storm < 0.7 && rain < 0.5;
    const gullKind: ClipKind = I.winter > 0.5 ? "plover" : "gull";
    if (this.wetness > 0.05) this.need("drip");
    if (storm > 0.6) this.need("thunder", "rumble");
    if (gulls && gullKind === "plover") this.need("plover");
    if (cicadas > 0.01) this.need("cicada");
    if (rustle > 0.01) this.need("rustle");
    if (yard > 0.02) this.need("mallet");
    if (jars > 0.01) this.need("nightjar");
    if (I.clock > 5.5 && I.clock < 22.5) this.need("tolling");

    const N = this.next;
    // ---- the swell: one wave per period, in sets; the shore, the laps and the bell buoy answer it. A wave
    // whose wash is still being synthesised waits for it (E32), with its laps and bell: never spent unheard
    const nightGain = dbToGain(-3 * clamp01(night));
    const lapGain = point * nearField * nightGain;
    const surf = nightGain * gardenSurfGain(I.garden);
    const calm = s < 0.25; // the two low-swell sea states, independent of DEWS
    const waveAt = !this.swells && !calm ? this.born + 1.5 : N.wave;
    if (waveAt < ahead) {
      const at = Math.max(waveAt, now);
      if (!calm && this.setLeft <= 0 && r() < 0.18 + 0.3 * s) this.setLeft = 3;
      const big = !calm && this.setLeft > 0 ? 1.25 : 1;
      const size = (calm || this.swells ? 0.55 + 0.45 * r() : 1) * big * (0.85 + 0.3 * s) * (1 + 0.35 * s);
      const wash = size * surf;
      const deep = 1 - 0.08 * s;
      const lean = I.shorePan * 0.6 * I.shore;
      const dist = 1 - I.shore * (1 - 0.4 * zoom);
      if (!I.seaAvailable || this.play("shore", at, 0.9 * wash, lean + (r() - 0.5) * (1.2 - 0.6 * I.shore), (0.94 + r() * 0.1) * deep, dist, I.shoreBack)) {
        this.setLeft--;
        const swell = ++this.swells;
        if (I.seaAvailable && r() < 0.6 + 0.3 * s) this.play("shore", at + 0.8 + r() * 2.4, 0.3 * wash * (0.6 + 0.4 * r()), r() * 1.6 - 0.8, (0.9 + r() * 0.12) * deep, Math.min(1, dist + 0.15), I.shoreBack);
        // a cluster of laps as the swell runs through the moorings (darker by the Cove)
        const laps = 2 + Math.floor(r() * 3);
        for (let k = 0; k < laps; k++) this.play("lap", at + 0.9 + k * (0.22 + r() * 0.5), (0.5 + 0.5 * r()) * size * lapGain, r() * 1.6 - 0.8, 0.85 + r() * 0.3, clamp01(1 - I.harbour + 0.3 * I.cove));
        // the bell buoy rolls with the same swell; the arrival rings it on the second swell
        if (at - this.born < ARRIVAL ? swell === 2 : r() < 0.3 * thin) {
          const t1 = at + 1 + r(), rate1 = 0.99 + r() * 0.02;
          this.event("bell", "scenery", t1, (t) => { this.play("bell", t, 1, -0.4, rate1, 0.5); });
          if (r() < 0.35) {
            const t2 = at + 2.2 + r() * 0.6, rate2 = 0.99 + r() * 0.02;
            this.event("bell", "scenery", t2, (t) => { this.play("bell", t, 0.55, -0.4, rate2, 0.5); });
          }
        }
        N.wave = at + (6 + r() * 3.5) * (1 - 0.12 * s);
      }
    }
    // stray laps between the swells (the arrival's first sound: one waits for its clip rather than pass unheard)
    if (N.lap < ahead) {
      const at = Math.max(N.lap, now);
      if (this.play("lap", at, (0.25 + 0.4 * r()) * lapGain, r() * 1.8 - 0.9, 0.8 + r() * 0.4, clamp01(1 - I.harbour + 0.3 * I.cove))) {
        N.lap = at + (0.7 + r() * (2.6 - s * 1.2)) / thin;
      }
    }
    if (I.seaAvailable && N.reef < ahead) {
      const at = Math.max(N.reef, now);
      this.play("reef", at, surf * (0.6 + 0.4 * r()), I.reefPan * 0.8 + r() * 0.3 - 0.15, 0.9 + r() * 0.15, 1 - 0.7 * I.reef, I.reefBack);
      N.reef = at + 6.5 + r() * 5;
    } else if (!I.seaAvailable) N.reef = Math.max(N.reef, now);
    // halyard taps against the masts, livelier in the wind
    if (N.tap < ahead) {
      const at = Math.max(N.tap, now);
      this.play("halyard", at, (0.6 + 0.6 * r() * (0.5 + wind)) * point * hush, r() * 1.4 - 0.7, 0.9 + r() * 0.2, 1 - I.harbour);
      N.tap = at + (1.2 + r() * (5 - wind * 3.5)) / thin;
    }
    // gulls over the piers by day (plovers on the winter strand): at most one call a minute, never by the Cove
    if (N.gull < ahead) {
      const at = Math.max(N.gull, now);
      if (gulls) {
        const lvl = (0.5 + 0.35 * r()) * (1 - 0.5 * fog) * (1 - 0.7 * storm) * (1 - 0.5 * snow) * (1 - 0.25 * dayClock(I.hour).hush);
        const pan = r() * 1.2 - 0.6, rate = 0.92 + r() * 0.16, dist = 1 - 0.8 * I.harbour * (0.5 + 0.5 * near);
        this.event(gullKind, "scenery", at, (t) => { this.play(gullKind, t, lvl, pan, rate, dist); }, gullKind === "plover" ? { clip: "plover", wait: 2 } : {});
      }
      N.gull = at + (60 + r() * 60) / thin;
    }
    // the eaves drip while the rendered rain has left things wet (and after it has stopped)
    if (this.wetness > 0.05 && snow < 0.5) {
      if (N.drip < ahead) {
        const at = Math.max(N.drip, now);
        this.play("drip", at, (0.5 + 0.5 * r()) * Math.min(1, this.wetness * 2), I.townPan * 0.5 + r() * 1.2 - 0.6, 0.85 + r() * 0.3, 1 - I.town, I.townBack);
        N.drip = at + (0.3 + r() * 2.2) / (0.3 + this.wetness);
      }
    } else N.drip = Math.max(N.drip, now);
    // twilight cicadas, now and then, from the trees
    if (cicadas > 0.01) {
      if (N.cicada < ahead) {
        const at = Math.max(N.cicada, now), lvl = 0.8 * cicadas * hush * dbToGain(-16 * clamp01(night)), pan = I.treesPan * 0.4 + r() * 0.6 - 0.3, rate = 0.97 + r() * 0.06;
        this.event("cicada", "scenery", at, (t) => { this.play("cicada", t, lvl, pan, rate, 1 - I.trees); }, { clip: "cicada", wait: 2 });
        N.cicada = at + (18 + r() * 30) / thin;
      }
    } else N.cicada = Math.max(N.cicada, now + 2 + r() * 4);
    // a nightjar churring on a warm night, rarely
    if (jars > 0.01) {
      if (N.nightjar < ahead) {
        const at = Math.max(N.nightjar, now), lvl = 0.7 * jars, pan = I.treesPan * 0.4 + r() * 0.8 - 0.4, rate = 0.97 + r() * 0.06;
        this.event("nightjar", "scenery", at, (t) => { this.play("nightjar", t, lvl, pan, rate, 1 - 0.7 * I.trees); }, { clip: "nightjar", wait: 2 });
        N.nightjar = at + (120 + r() * 120) / thin;
      }
    } else N.nightjar = Math.max(N.nightjar, now + 30 + r() * 30);
    // a gust through the leaves
    if (rustle > 0.01) {
      if (N.rustle < ahead) {
        const at = Math.max(N.rustle, now);
        this.play("rustle", at, nightGain * (0.5 + 0.5 * r()), I.treesPan * 0.4 + r() * 1.4 - 0.7, 0.9 + r() * 0.2, 1 - I.land);
        N.rustle = at + (2 + r() * 6) / (0.5 + wind);
      }
    } else N.rustle = Math.max(N.rustle, now + 2);
    // the Pharos fire: overlapped crackle clips joined where each one's equal-power fade-out begins
    if (I.fire > 0.03) {
      if (N.crackle < ahead) {
        const at = Math.max(N.crackle, now), rate = 0.97 + r() * 0.06;
        const dur = this.play("crackle", at, I.fire * I.fire * point, I.firePan * 0.8 + r() * 0.3 - 0.15, rate, 1 - I.fire);
        if (dur) N.crackle = at + Math.max(0.3, dur - 0.35 / rate);
      }
    } else N.crackle = Math.max(N.crackle, now);
    // the Burn's furnace: the same crackle slowed to a deeper roar (its breath is a bed)
    const furnace = I.burn * clamp01(I.burnRate);
    if (furnace > 0.03) {
      if (N.burn < ahead) {
        const at = Math.max(N.burn, now);
        const dur = this.play("crackle", at, I.burn * furnace * point, I.burnPan * 0.8 + r() * 0.3 - 0.15, 0.75, 1 - I.burn, I.burnBack);
        if (dur) N.burn = at + Math.max(0.3, dur - 0.35 / 0.75);
      }
    } else N.burn = Math.max(N.burn, now);
    // the Mint: three presses in a steady rhythm that quickens with the minting
    if (I.mintAvailable && I.mint > 0.03) {
      if (N.press < ahead) {
        const at = Math.max(N.press, now);
        this.play("press", at, (0.5 + 0.2 * r()) * I.mint * point, I.mintPan * 0.8 + ((this.pressN % 3) - 1) * 0.25, 0.92 + (this.pressN % 3) * 0.07, 1 - I.mint, I.mintBack);
        this.pressN++;
        N.press = at + (this.pressN % 3 === 0 ? 1.1 : 0.62) / (0.6 + 0.8 * I.mintRate);
      }
    } else { N.press = now; this.pressN = 0; }
    // the Shipyard: runs of two to five felt-mallet strokes at a human (uneven) beat, then a pause
    if (yard > 0.02) {
      const Y = this.ship;
      if (N.ship < ahead) {
        const at = Math.max(N.ship, now);
        if (Y.left <= 0) { Y.left = 2 + Math.floor(r() * 4); Y.beat = 0.5 + r() * 0.25; Y.at = r() * 0.6 - 0.3; }
        this.play("mallet", at, 0.7 * (0.8 + 0.4 * r()) * yard * point, I.shipPan * 0.6 + Y.at, 0.95 + r() * 0.1, 1 - I.ship, I.shipBack);
        Y.left--;
        N.ship = at + (Y.left > 0 ? Y.beat * (0.82 + 0.36 * r()) : (2 + r() * 5) / thin);
      }
    } else N.ship = Math.max(N.ship, now + 1);
    // the hour bell: one soft strike as the clock enters each hour from 06 to 22 h (three at noon)
    const hf = Math.floor(((I.clock % 24) + 24) % 24);
    if (this.lastHour < 0) this.lastHour = hf;
    else if (hf !== this.lastHour) {
      this.lastHour = hf;
      for (let k = 0, m = hourStrikes(hf); k < m; k++) {
        const lvl = 1 - 0.5 * storm, pan = I.townPan * 0.6, rate = 0.995 + r() * 0.01;
        this.event("tolling", "ceremonial", now + 0.2 + k * 3.4, (t) => { this.play("tolling", t, lvl, pan, rate, 0.7); }, { clip: "tolling", wait: 2 });
      }
    }
    // the stale-data foghorn (fog, or a core reading missing): first 3–5 s in, then every 26–32 s while it lasts
    const fogged = fog >= HORN_FOG || !I.dewsKnown || !I.psiLit || !I.seaAvailable;
    if (fogged && !this.fogged) N.horn = now + 3 + 2 * r();
    this.fogged = fogged;
    if (fogged && N.horn < ahead) {
      const at = Math.max(N.horn, now), pan = clampPan(I.reefPan * 0.6, 0.6);
      this.event("foghorn", "ceremonial", at, (t) => this.horn(t, pan));
      N.horn = at + 26 + r() * 6;
    }
    // event cues whose time has come meet the governor
    this.pumpCues();
    // keep the bank renewing (no wave heard twice the same)
    if (N.refresh < now) {
      const busy = this.bank.pending;
      this.bank.refresh();
      if (this.manual) this.bank.buildAll();
      else if (!busy) this.pump();
      N.refresh = now + 20;
    }
  }

  /** Have a lazy kind ready ahead of a cue the controller knows is coming (e.g. a front's far thunder). */
  prepare(kind: ClipKind): void { if (!this.disposed) this.need(kind); }

  /** Ask the bank for lazy kinds; start synthesising if it was idle. */
  private need(...kinds: ClipKind[]): void {
    const busy = this.bank.pending;
    let added = false;
    for (const k of kinds) added = this.bank.want(k) || added;
    if (!added) return;
    if (this.manual) this.bank.buildAll();
    else if (!busy) this.pump();
  }

  // ---------------------------------------------------------------------------------------------------------
  // voices and cues
  // ---------------------------------------------------------------------------------------------------------

  private busIn(bus: Bus): AudioNode {
    if (this.auditioning && this.auditionGate) return this.auditionGate;
    return bus === "ambience" ? this.ambIn : bus === "cue" ? this.cueGate : this.engine.graph.input.ui;
  }

  /**
   * Play a bank clip as one voice: source → gain → (distance lowpass) → panner → its bus. Admitted by the voice
   * pool (which disconnects it on `onended`), placed by place(). Returns its duration (s), 0 when not played.
   * `wet` (cue bus only, 0..1) places a cue mostly in the Air: its tail splits into a dry share (1 − wet) on the
   * cue bus and a direct Air send sized so the wet amplitude reaching masterSum is `wet` (the dry share's own
   * cue-bus Air send counted in). Undefined keeps the plain cue-bus routing; without a live Air it falls back dry.
   */
  private play(kind: ClipKind, at: number, level: number, pan = 0, rate = 1, dist = 0, back = 0, wet?: number): number {
    const buf = this.bank.pick(kind, this.rnd);
    if (!buf || !(level > 0 && level < Infinity) || !(rate > 0 && rate < Infinity) || !Number.isFinite(at) || this.disposed) { this.onPlay?.({ kind, at, ok: false, level }); return 0; }
    const spec = KIND[kind], ac = this.ac, start = Math.max(at, ac.currentTime), dur = buf.duration / rate;
    const p = place({ pan, distanceNorm: dist, f0Hz: spec.f0 ?? null, back: back > 0.5, panScale: this.engine.graph.panScale });
    // a mono clip through an equal-power panner loses 3 dB at the centre: √2 puts it back (the ui bus is dry)
    let g = level * spec.gain * p.gain * (spec.bus !== "ui" && buf.numberOfChannels === 1 ? Math.SQRT2 : 1);
    if (spec.sudden && this.softenSudden) g *= dbToGain(SOFTEN_DB);
    const src = ac.createBufferSource();
    src.buffer = buf; src.playbackRate.value = rate;
    const amp = ac.createGain(); amp.gain.value = g;
    src.connect(amp);
    const nodes: AudioNode[] = [src];
    let tail: AudioNode = amp;
    if (spec.bus !== "ui") {
      if (dist > 0.02 || back > 0.5) {
        const lp = createLowpass(ac, Math.min(p.airLpfHz, ac.sampleRate * 0.49));
        tail.connect(lp); tail = lp; nodes.push(lp);
      }
      const pn = ac.createStereoPanner(); pn.pan.value = p.pan;
      tail.connect(pn); tail = pn; nodes.push(pn);
    }
    if (wet !== undefined && spec.bus === "cue" && this.cueWetGate) {
      const w = clamp01(wet);
      const dry = ac.createGain(); dry.gain.value = 1 - w;
      const send = ac.createGain(); send.gain.value = cueWetSend(w);
      tail.connect(dry); dry.connect(this.cueGate);
      tail.connect(send); send.connect(this.cueWetGate);
      nodes.push(dry, send);
    } else {
      tail.connect(this.busIn(spec.bus));
      // a far ambience one-shot recedes into Harbour Air (its place() send beyond the near field's)
      const far = spec.bus === "ambience" && !this.auditioning ? farAirSend(p.airSend, dist) : 0;
      if (far > 1e-3 && this.ambAirIn) {
        const send = ac.createGain(); send.gain.value = far;
        tail.connect(send); send.connect(this.ambAirIn);
        nodes.push(send);
      }
    }
    const voice = this.voices.admit({ lane: spec.lane, priority: spec.priority, startedAt: start, expectedEnd: start + dur, gainNode: amp, nodes, source: src });
    if (!voice) {
      for (const n of [...nodes, amp]) { try { n.disconnect(); } catch { /* ignore */ } }
      this.onPlay?.({ kind, at, ok: false, level });
      return 0;
    }
    return this.begin(voice, src, kind, at, start, dur, level);
  }

  /** Start an admitted clip. A source the browser refuses gives its seat back: nothing else would ever release it. */
  private begin(voice: Voice, src: AudioBufferSourceNode, kind: ClipKind, at: number, start: number, dur: number, level: number): number {
    try {
      src.start(start);
      if (this.auditioning && dur > AUDITION_SEC) src.stop(start + AUDITION_SEC);
    } catch {
      this.voices.release(voice);
      this.onPlay?.({ kind, at, ok: false, level });
      return 0;
    }
    if (this.auditioning) this.auditionSources.push(src);
    this.onPlay?.({ kind, at, ok: true, level });
    return dur;
  }

  /** Queue an event cue for its time; it meets the governor (cooldowns, coalescing, the voice cap) when due. */
  private event(kind: string, tier: CueTier, at: number, run: (at: number) => void, o: { clip?: ClipKind; wait?: number; motion?: boolean; level?: number; valid?: () => boolean } = {}): void {
    if (this.disposed || this.paused) return;
    this.queued.push({ kind, tier, at, run, wait: o.wait ?? 0, level: o.level ?? 1, ...(o.clip ? { clip: o.clip } : {}), ...(o.motion ? { motion: true } : {}), ...(o.valid ? { valid: o.valid } : {}) });
    this.pumpCues();
  }

  private pumpCues(): void {
    if (this.disposed || this.paused) return;
    const now = this.ac.currentTime;
    this.queued = this.queued.filter((q) => {
      if (q.at > now + 0.02) return true;
      if (q.valid && !q.valid()) return false;
      if (q.clip && !this.bank.ready(q.clip)) {
        if (now <= q.at + q.wait) return true;
        this.onPlay?.({ kind: q.clip, at: q.at, ok: false, level: q.level }); // waited its whole allowance
        return false;
      }
      // a cue that waited for its clip meets the governor NOW (its TTL counts from here, not from before the
      // clip was synthesised: a 30 s wait for the Cove's bell must not expire it on arrival)
      const at = Math.max(q.at, now);
      const ok = this.governor.submit({ kind: q.kind, tier: q.tier, at, payload: q.run, ...(q.motion ? { motionDerived: true } : {}) });
      if (!ok) this.onPlay?.({ kind: q.clip ?? q.kind, at, ok: false, level: q.level });
      return false;
    });
    for (const cue of this.governor.drain(now, Math.max(0, VOICE_CAP - this.voices.size))) {
      (cue.payload as (at: number) => void)(Math.max(cue.at, now + 0.01));
    }
  }

  /** The stale-data foghorn (the beds' D2 + A2 reed): ducks the music and the ambience −3 dB under it. */
  private horn(at: number, pan: number): void {
    if (!this.beds || this.disposed) return;
    // Compensates for the ambience bus stale-veil/EQ (−4.4 dB) so the horn lands ~+5.3 LU over the veiled floor (≤ +8 LU).
    this.beds.triggerFoghorn(at, pan, 0.6);
    if (this.cueEnabled) this.engine.graph.duck("foghorn", at, HORN_SEC);
    this.onHorn?.(at);
  }

  /**
   * Thunder for a lightning flash `km` away: it arrives with the sound's own delay (343 m/s), compressed
   * beyond ~10 s so a far strike's roll still answers its flash (monotonic: farther is always later). A near
   * strike (≤ NEAR_THUNDER_KM) cracks and rolls and ducks the mix; a far one is only the low rumble, quieter
   * with distance. Placed at `pan`. At most three rolls at once. Reduced motion: never a crack, and softer; a
   * `motion` roll (a rising front's, no flash behind it) not at all.
   */
  thunder(km: number, intensity = 1, pan = 0, delaySec = (km * 1000) / 343, motion = false): void {
    if (this.disposed || this.paused || !Number.isFinite(km) || !Number.isFinite(delaySec) || (motion && this.inputs.reduced)) return;
    pan = clampPan(pan);
    const now = this.ac.currentTime;
    this.flushThunder();
    const d = Math.max(0.3, km), reduced = this.inputs.reduced;
    const near = d <= NEAR_THUNDER_KM && !reduced;
    if (this.pendingThunder.length >= 3) {
      const farthest = this.pendingThunder.filter((e) => !e.near).sort((a, b) => b.at - a.at)[0];
      if (!near || !farthest) return;
      this.pendingThunder.splice(this.pendingThunder.indexOf(farthest), 1);
    }
    const delay = delaySec <= 10 ? Math.max(0.2, delaySec) : Math.min(20, 10 + (delaySec - 10) * 0.3);
    const at = now + delay;
    const strength = 0.35 + 0.65 * clamp01(intensity);
    const lvl = strength * (near ? 0.85 * Math.min(1, Math.sqrt(2.5 / d)) : Math.max(0.6, Math.min(0.9, 6 / d))) * (reduced ? 0.6 : 1);
    const kind: ClipKind = near ? "thunder" : "rumble";
    this.need(kind);
    this.pendingThunder.push({ kind, at, level: lvl, pan, rate: 0.88 + this.rnd() * 0.2, near, motion });
    this.flushThunder();
  }

  private flushThunder(): void {
    const now = this.ac.currentTime;
    this.thunders = this.thunders.filter((t) => t.end > now);
    this.pendingThunder = this.pendingThunder.sort((a, b) => a.at - b.at).filter((event) => {
      if (event.at > now + LOOKAHEAD) return true;
      if (now > event.at + THUNDER_LATENESS) return false;
      const at = Math.max(now, event.at);
      const end = at + (event.near ? 10 : 16);
      // Reserve only the audible interval, including any roll already scheduled inside the lookahead.
      const times = [at, ...this.thunders.map((t) => t.at).filter((t) => t > at && t < end)];
      if (times.some((t) => this.thunders.filter((s) => s.at <= t && s.end > t).length >= 3)) return false;
      if (!this.play(event.kind, at, event.level, event.pan, event.rate, event.near ? 0.2 : 0.8)) return true;
      // Duck only for an audible clap, never for a cold or expired request: 60 ms before it lands.
      if (event.near && this.cueEnabled) this.engine.graph.duck("nearThunder", Math.max(now, at - DUCK_TABLE.nearThunder.attack), 0.6);
      this.thunders.push({ at, end });
      return false;
    });
  }

  /**
   * A dead coin's anniversary (D11), once per visit: after `afterMaSec` of ma (default 9 s) a soft high rin and its
   * flageolet octave from the Cove, never the bonshō's toll. The music voices it when loaded (onAnniversary).
   */
  anniversary(level: number, pan: number, afterMaSec = ANNIVERSARY_MA_SEC): void {
    if (this.disposed || this.paused) return;
    const lvl = clamp01(level), p = clampPan(pan, 0.8), delay = Math.max(0, Number.isFinite(afterMaSec) ? afterMaSec : ANNIVERSARY_MA_SEC);
    // the ma waits here (cancelled by pause): whoever is loaded when it is due voices it, the music or the chime
    this.event("anniversary", "ceremonial", this.ac.currentTime + delay, (t) => {
      if (this.onAnniversary?.(lvl, p, t)) return;
      const g = ANNIVERSARY_GAIN * lvl, hz = 3 * 146.83;   // A4, the rin's own root
      this.chime(t, hz, g, p, RIN_PARTIALS, 2.4, "ceremonial", 3);
      this.chime(t + 0.6, 2 * hz, 0.35 * g, p, [[1, 1]], 1.2, "ceremonial", 3);
    }, { level: lvl });
  }

  /** The sole distant D2 bonshō (music −4 dB, ambience −3 dB under it): the music's, else the Cove's tolling. */
  bonsho(level: number, pan: number): void {
    if (this.disposed || this.paused) return;
    const at = this.ac.currentTime + 0.2, lvl = clamp01(level), p = clampPan(pan, 0.8);
    const duck = (t: number) => { if (this.cueEnabled) this.engine.graph.duck("bonsho", t, 1.5); };
    if (!this.onBonsho) this.coveBell(lvl, p, duck);
    else if (this.onBonsho(lvl, p, at)) duck(at);
  }

  /** The recovery One Third (F♯6) dry into the cue bus, ceremonial (priority 3): 0 B PCM. */
  oneThird(at = this.ac.currentTime): void {
    if (this.disposed || this.paused) return;
    this.event("one-third", "ceremonial", Math.max(at, this.ac.currentTime), (t) => {
      const v = triggerOneThird(this.ac, t, this.cueGate, { centred: this.inputs.reduced });
      if (v) admitLive(this.voices, v, "ceremonial", 3, t);
    }, { level: 1 });
  }

  /** A lamp's note: the music's rin when loaded, else a gentle D–G–A sine-pair chime on the cue bus. */
  lampChime(freqHz: number, pan: number, vel: number, at = this.ac.currentTime): void {
    if (this.disposed || this.paused) return;
    const t = Math.max(at, this.ac.currentTime), p = clampPan(pan, 0.8), v = clamp01(vel);
    if (this.onLampNote) { this.onLampNote(freqHz, p, v, t); return; }
    this.chime(t, dgaHz(freqHz), LAMP_GAIN * v, p, [[1, 1]], 1.6, "world", 2);
  }

  /** Two lightly struck water modes, one world voice through the ambience gate even with music off. */
  triggerKoiRipple(pan = 0): void {
    const garden = clamp01(this.inputs.garden);
    if (!this.active || this.inputs.reduced || garden < 0.15) return;
    this.chime(this.ac.currentTime, D4 * 2, 0.032 * garden, clampPan(pan), [[1, 1], [2, 0.25]], 0.6, "world", 0.6,
      { destination: this.ambIn, attack: 0.008, detunes: [0] });
  }

  /** A mint's (rising D → A) or a burn's (falling A → D) ripple: the music's when loaded, else two soft chimes. */
  civicRipple(kind: "mint" | "burn", pan: number, level: number): void {
    if (this.disposed || this.paused) return;
    const p = clampPan(pan, 0.8), lvl = clamp01(level), at = this.ac.currentTime + 0.05;
    const live = () => !!(kind === "mint" ? this.inputs.mintAvailable : this.inputs.burnAvailable), was = live();
    this.event(kind, "world", at, (t) => {
      if (this.onCivicRipple) { this.onCivicRipple(kind, p, lvl, t); return; }
      const [a, b] = kind === "mint" ? [D4, 1.5 * D4] : [1.5 * D4, D4];
      this.chime(t, a, CIVIC_GAIN * lvl, p, [[1, 1]], 0.9, "world", 2);
      this.chime(t + 0.32, b, 0.85 * CIVIC_GAIN * lvl, p, [[1, 1]], 0.9, "world", 2);
    }, { level: lvl, valid: () => !was || live() });
  }

  /**
   * A live struck chime (0 B PCM), by default an unari beating pair per mode on the cue bus, decaying over
   * `t60` / ratio, placed at `pan`, admitted to the pool's `lane`. False when nothing sounded.
   */
  private chime(
    at: number, hz: number, level: number, pan: number, partials: ReadonlyArray<readonly [number, number]>,
    t60: number, lane: VoiceLane, priority: number, options?: { destination: AudioNode; attack: number; detunes: readonly number[] },
  ): boolean {
    if (this.disposed || !(level > 0 && level < Infinity) || !(hz > 0 && hz < Infinity) || !Number.isFinite(at)) return false;
    const ac = this.ac, t = Math.max(at, ac.currentTime), stopAt = t + t60 + 0.005;
    const out = ac.createGain(), pn = ac.createStereoPanner(), srcs: OscillatorNode[] = [], nodes: AudioNode[] = [out, pn];
    out.gain.value = 0;
    out.gain.setValueAtTime(level, t);
    out.gain.setValueAtTime(level, t + t60 - 0.1);
    out.gain.linearRampToValueAtTime(0, t + t60);
    pn.pan.value = place({ pan, distanceNorm: 0, f0Hz: hz, panScale: this.engine.graph.panScale }).pan;
    out.connect(pn).connect(options?.destination ?? this.cueGate);
    const attack = options?.attack ?? 0.004, detunes = options?.detunes ?? [-0.35, 0.35];
    for (const [r, g] of partials) for (const d of detunes) {
      const o = ac.createOscillator(), e = ac.createGain();
      o.frequency.value = hz * r + d * Math.sqrt(r);
      e.gain.setValueAtTime(0, t);
      e.gain.linearRampToValueAtTime(g / detunes.length, t + attack);
      e.gain.setTargetAtTime(0, t + attack, t60 / r / 6.908);
      o.connect(e).connect(out);
      o.start(t); o.stop(stopAt);
      srcs.push(o); nodes.push(e);
    }
    return !!admitLive(this.voices, armLive(ac, srcs, [...srcs, ...nodes], out, stopAt), lane, priority, t);
  }

  /** One low bronze bell from Wreck Cove (an anniversary, or a death staged as a moment), once its clip is ready. */
  coveBell(level: number, pan: number, onSound?: (at: number) => void): void {
    if (this.disposed || this.paused) return;
    this.need("tolling");
    const lvl = clamp01(level), p = clampPan(pan, 0.8);
    // its own governor kind (a "tolling" hour strike in the same 180 ms must not swallow it), at the clip's own
    // pitch: D2 73.42 Hz is in the harbour's key (a 0.6 rate would put it at 44 Hz, F1 +16 cents, out of key)
    this.event("cove-bell", "ceremonial", this.ac.currentTime + 0.2, (t) => { if (this.play("tolling", t, lvl, p, COVE_BELL_RATE, 0.6)) onSound?.(t); }, { clip: "tolling", wait: 30, level: lvl, valid: this.stillStaged });
  }

  /** Staged moments are never sounded under reduced motion, even one asked for just before the setting changed. */
  private readonly stillStaged = () => !this.inputs.reduced;

  /** A launch (staged moment): the bell buoy struck twice, softly, a slow breath apart. */
  launchBell(pan: number): void {
    if (this.disposed || this.paused) return;
    const at = this.ac.currentTime + 0.4, p = clampPan(pan, 0.8);
    this.event("bell", "world", at, (t) => { this.play("bell", t, 0.55, p, 1, 0.4); }, { valid: this.stillStaged });
    this.event("bell", "world", at + 1.9, (t) => { this.play("bell", t, 0.42, p, 0.995, 0.4); }, { valid: this.stillStaged });
  }

  /**
   * A ship under way slides past the listener: her bow wash swept from `pan0` to `pan1`, and her canvas
   * shaking once as she comes abeam. The caller limits the rate; nothing under reduced motion.
   */
  passing(level: number, pan0: number, pan1: number): void {
    if (this.disposed || this.paused || this.inputs.reduced || !(level > 1e-3)) return;
    this.need("swish", "flap");
    if (!this.bank.ready("swish")) return;
    const lv = Math.min(1, level) * settleRate(this.inputs.attention), a = clampPan(pan0, 0.85), b = clampPan(pan1, 0.85);
    const rate = 0.94 + this.rnd() * 0.12, flapAt = 0.7 + this.rnd() * 0.4, flapRate = 0.95 + this.rnd() * 0.1;
    this.event("hull", "scenery", this.ac.currentTime + 0.05, (t) => {
      this.sweep("swish", t, lv, a, b, rate);
      this.play("flap", t + flapAt, 0.6 * lv, (a + b) / 2, flapRate, 0.1);
    }, { motion: true });
  }

  /** A clip whose pan glides from `pan0` to `pan1` over its length (a passing hull's wash). */
  private sweep(kind: ClipKind, at: number, level: number, pan0: number, pan1: number, rate: number): number {
    const buf = this.bank.pick(kind, this.rnd);
    if (!buf) { this.onPlay?.({ kind, at, ok: false, level }); return 0; }
    const spec = KIND[kind], ac = this.ac, start = Math.max(at, ac.currentTime), dur = buf.duration / rate;
    const scale = this.engine.graph.panScale;
    const src = ac.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
    const amp = ac.createGain(); amp.gain.value = level * spec.gain * (buf.numberOfChannels === 1 ? Math.SQRT2 : 1);
    const pn = ac.createStereoPanner();
    pn.pan.setValueAtTime(pan0 * scale, start); pn.pan.linearRampToValueAtTime(pan1 * scale, start + dur);
    src.connect(amp); amp.connect(pn); pn.connect(this.ambIn);
    const voice = this.voices.admit({ lane: spec.lane, priority: spec.priority, startedAt: start, expectedEnd: start + dur, gainNode: amp, nodes: [src, pn], source: src });
    if (!voice) {
      for (const n of [src, amp, pn]) { try { n.disconnect(); } catch { /* ignore */ } }
      this.onPlay?.({ kind, at, ok: false, level });
      return 0;
    }
    return this.begin(voice, src, kind, at, start, dur, level);
  }

  /** A titan home at her berth: a soft, distant conch from where she lies. */
  conch(level: number, pan: number): void {
    if (this.disposed || this.paused) return;
    this.need("conch");
    const lvl = clamp01(level) * settleRate(this.inputs.attention), p = clampPan(pan, 0.8);
    this.event("conch", "ceremonial", this.ac.currentTime + 0.3, (t) => { this.play("conch", t, lvl, p, 1, 0.8, 0, CONCH_WET); }, { clip: "conch", wait: 2, valid: () => !(this.inputs.fog >= HORN_FOG) });
  }

  /** Where the (separately loaded) music joins the mix; its phrases open the 561 Hz pocket (setPhraseActive). */
  musicIn(): AudioNode {
    if (!this.music) {
      const input = this.ac.createGain();
      input.gain.value = MUSIC_TRIM;
      input.connect(this.musicGate);
      this.music = input;
    }
    return this.music;
  }

  /** Gated per-layer music inputs (pad, lead, accomp, bass) feeding the graph's lockstep dry/wet sends. */
  musicLayers(): MusicLayerInputs { return this.musicLayerGates; }

  /** The world cue bus (dry/Air, never ducked): where staged cues outside the ambience join. */
  cueIn(): AudioNode { return this.cueGate; }
  /** The UI/foley bus: dry, never ducked. */
  uiIn(): AudioNode { return this.engine.graph.input.ui; }

  /** Phase 3's tactile foley (dry on the ui bus, never ducked), built on first use. */
  private foley(): UiFoley | null {
    if (this.disposed || this.paused) return null;
    return (this.foleyEngine ??= createUiFoley(this.ac, this.uiIn(), this.voices));
  }
  /** A pointer over a ship or a control: an unpitched washi brush (150 ms cooldown). */
  hover(): void { this.foley()?.hover(); }
  /** A ship selected: the hinoki tap and its supply-weighted pluck (sawari only for a current active depeg). */
  selectShip(opts: SelectFoley): void { this.foley()?.select(opts); }
  /** A panel opened, closed or paged, on the music's final (0 D, 5 G, 7 A). */
  panelCue(kind: PanelCue, finalRel = 0, scale?: readonly number[]): void { this.foley()?.panel(kind, finalRel, scale); }
  /** The camera glides at `speed` (0..1): a breath of air, never under reduced motion. */
  cameraGlide(speed: number): void { this.foley()?.glide(speed, this.inputs.reduced); }

  /**
   * The By ear audition of a data cue (`id`, keyed like DATA_CUE_CLAUSES): a calm ~2 s sample of its voice from the
   * existing synths, centred and dry on the ui bus (so a mode gate never hides it). It passes the governor as its
   * own kind ("audition", cooled AUDITION_SEC): two never overlap, and no live cue's cooldown is spent or tripped.
   */
  audition(id: string): boolean {
    if (this.disposed || this.paused) return false;
    const a = AUDITION_CLIP[id], clip = a?.[0];
    if (a === undefined) return false;
    if (clip) this.need(clip);
    this.event("audition", "ui", this.ac.currentTime + 0.03, (t) => {
      this.auditioning = true;
      try { this.auditionNow(id, t); } finally { this.auditioning = false; }
    }, clip ? { clip, wait: 1.5 } : {});
    return true;
  }

  private stopAudition(): void {
    for (const s of this.auditionSources) { try { s.stop(); } catch { /* ignore */ } try { s.disconnect(); } catch { /* ignore */ } }
    this.auditionSources.length = 0;
    if (this.auditionGate) { try { this.auditionGate.disconnect(); } catch { /* ignore */ } this.auditionGate = null; }
  }

  private auditionNow(id: string, t: number): void {
    this.stopAudition();
    const gate = this.ac.createGain();
    gate.gain.setValueAtTime(1, t);
    gate.gain.setValueAtTime(1, t + AUDITION_SEC - 0.08);
    gate.gain.linearRampToValueAtTime(0, t + AUDITION_SEC);
    gate.connect(this.uiIn());
    this.auditionGate = gate;
    this.auditionEnd = t + AUDITION_SEC + 0.05; // step() clears it away then
    const o = { destination: gate, attack: 0.006, detunes: [-0.35, 0.35] };
    const ring = (hz: number, lvl: number, sec = AUDITION_SEC, at = t, partials: ReadonlyArray<readonly [number, number]> = [[1, 1]]) =>
      this.chime(at, hz, lvl, 0, partials, Math.min(sec, Math.max(0.2, t + AUDITION_SEC - at)), "ui", 0, o);
    switch (id) {
      case "mint": case "burn": {
        const [a, b] = id === "mint" ? [D4, 1.5 * D4] : [1.5 * D4, D4];
        ring(a, 2 * CIVIC_GAIN, 0.9); ring(b, 1.7 * CIVIC_GAIN, 0.9, t + 0.32);
        return;
      }
      case "recovery-one-third": {
        const v = triggerOneThird(this.ac, t, gate, { gain: 0.5, centred: true });
        if (v) { v.stop(t + AUDITION_SEC); admitLive(this.voices, v, "ui", 0, t); }
        return;
      }
      case "stale-veil": case "foghorn":
        this.auditionSources.push(...(this.beds?.triggerFoghorn(t, 0, 0.5, gate, AUDITION_SEC) ?? []));
        return;
      // Kentō: a single pipe drifting a few cents against itself (slow beating), never the live block's detune
      case "kento": o.attack = 0.3; o.detunes = [-1.2, 1.2]; ring(1.5 * D4, 0.03); return;
      case "pharos-breath": case "pharos-cadence":
        this.auditionSources.push(...(this.beds?.triggerBeamBreath(0.8 * BREATH_PEAK, 0, AUDITION_SEC / 0.8, t, gate, true) ?? []));
        return;
      case "ship-depeg-sawari": this.foley()?.select({ sizeClass: "medium", activeDepeg: true, pegCurrent: true }); return;
      case "cove-anniversary": ring(3 * 146.83, ANNIVERSARY_GAIN, AUDITION_SEC, t, RIN_PARTIALS); return;
      default: {
        const a = AUDITION_CLIP[id];
        if (a) this.play(a[0], t, AUDITION_GAIN * a[1], 0, 1, 0.2);
      }
    }
  }

  /**
   * The beam passes over the listener: one breath of the Pharos (E33), D3 A3 D4 A4 in pure fifths, swelling in
   * and dying away within 0.8 of the sweep `period`, one at a time, dry into the cue bus (the beds voice it).
   * `at` is the audio time of the crossing the Feeder foresaw. Before the beds exist it waits for them.
   */
  beamPass(peak: number, pan = 0, period = 12, at = this.ac.currentTime + 0.05): void {
    if (this.disposed || this.paused || this.inputs.reduced || !(peak > 1e-4)) return;
    // The beam bypasses the ambience bus and its reach mapping already lifts it at night.
    const level = Math.min(BREATH_PEAK, peak) * settleRate(this.inputs.attention) * dbToGain(-8 * clamp01(this.inputs.night));
    if (this.beds) this.beds.triggerBeamBreath(level, pan, period, at);
    else this.pendingBeam = { peak: level, pan, period, at };
  }

  /** Release every breath, even a scheduled one, without disturbing its own envelope. */
  cancelBeam(): void {
    this.pendingBeam = null;
    this.beds?.cancelBeam();
  }
}
