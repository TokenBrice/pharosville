/**
 * *Ink & Air* (Phase 2A): the harbour's music, alone or over the ambience, loaded as its own lazy chunk
 * only when the visitor picks a mode that includes it.
 *
 * DECORATIVE ONLY. The piece is seeded by the visitor's calendar day, never by market data; its mood follows the
 * hour, the season and the weather the scene already shows. The weather NEVER mutes it: rain, storm, fog or stale
 * data move it under the eaves (Rain on the Stone Garden) and it steps back 2 dB (the director's shelter trim on
 * every note's velocity: the only one), nothing more.
 *
 * This module is the Web Audio half: the pure MusicDirector (music/music-director.ts) plans the score on the
 * audio clock; `step()` polls it 1.5 s ahead. Sampled instruments take over from their procedural voices
 * note by note as roots arrive, in the chapter key.
 * Every one-shot is admitted into the engine's one VoicePool (lane "music"; Phase 3's One Third, bonshō and rin
 * into "ceremonial", where no melody note can steal them), so VOICE_CAP holds across the ambience and the music.
 * The idle settle (settleDb: after a few unwatched minutes, a little more after ten to twenty) is applied ONCE, by the
 * graph's music-bus trim that the ambience steers (graph.setAttention); musicOut carries only the master trim.
 * The reed air (Layer A) follows the director's target, and whenever a cell sings (Layer B) the ambience carves
 * its 561 Hz pocket (`onPhraseActive`).
 */

import { MusicDirector, type DirectorInput, type PollResult } from "./music/music-director";
import { CORE_MOVEMENTS } from "./music/movements-core";
import { EXT_MOVEMENTS } from "./music/movements-ext";
import { midiToHz, type FinalRel, type MusicClock } from "./music/music-clock";
import { VOICE_PAN, type MovementSpec, type ScheduledNote, type VoiceId } from "./music/score-kit";
import type { HybridKind, HybridLedger, HybridSampleStore } from "./engine/hybrid-loader";
import { clamp01, MUSIC_PCM_BUDGET_BYTES, type MusicLayerName, type VoiceLane } from "./engine/mix";
import type { Voice, VoicePool } from "./engine/voices";
import { triggerBambooFlute } from "./synth/bamboo-flute";
import { sharedPinkBuffer, SHARED_PINK_RATE, SHARED_PINK_SEC, triggerBaren } from "./synth/baren";
import { triggerFeltTine } from "./synth/felt-tine";
import { createReedAir, type ReedAir } from "./synth/reed-air";
import { pickNearestSample, triggerSampledOneShot, triggerSampledSustained, type SampleVoiceOptions } from "./synth/sampler";
import type { BakedVoiceBank } from "./synth/bake";
import { holdParam, type SynthVoice } from "./synth/voice";
import { createSilkPluckBank, SILK_PCM_BUDGET_BYTES, type SilkTriggerOptions } from "./synth/silk-pluck";
import {
  BONSHO_HZ, ONE_THIRD_SEC, RIN_MAX_SEC, RIN_ROOTS, createStruckBronzeBank, triggerOneThird as triggerOneThirdVoice,
  type StruckBronzeOptions,
} from "./synth/struck-bronze";
import { triggerWarmBass } from "./synth/warm-bass";
import { createWaterHarpBank, type WaterHarpOptions } from "./synth/water-harp";
import { createWoodMarimbaBank, type WoodMarimbaOptions } from "./synth/wood-marimba";

/** A seed from the visitor's calendar day (local Y-M-D): one piece per day. */
export function daySeed(d: Date): number {
  const s = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * The music's whole PCM: the silk pluck's nine baked roots, the shared 38 KB pink buffer and Phase 2B's baked
 * voices (wood marimba, water harp, struck bronze), inside the engine's music reserve (engine/mix.ts).
 */
export { MUSIC_PCM_BUDGET_BYTES };
/** The shared pink buffer's PCM (baren.ts: 0.6 s at 16 kHz, mono float). */
export const MUSIC_PINK_BYTES = Math.round(SHARED_PINK_SEC * SHARED_PINK_RATE) * 4;
/** Common trim for the music bus and any individually routed layers. */
export const DEFAULT_MASTER_GAIN = 2.46;
/** The director is polled this far ahead of the audio clock. */
export const MUSIC_LOOKAHEAD_SEC = 1.5;
/** Notes due sooner than this are dropped (never played late). */
export const MUSIC_LATE_SEC = 0.01;
/** A pause's fade of whatever is already sounding. */
const PAUSE_FADE_SEC = 0.03;
/** The first poll opens this far ahead of the clock. */
export const MUSIC_START_LEAD_SEC = 0.05;
/** A hidden gap longer than this restarts with a fresh, gentle Awakening instead of resuming mid-phrase. */
export const MUSIC_RESUME_RESET_MS = 10_000;
const TICK_MS = 250;
/** Silk bake slice per tick (ms): the whole bank is ~45 ms of work, so it is ready a few seconds in. */
const BAKE_SLICE_MS = 4;

/**
 * What the controller (or a render) tells the music. The legacy `{ night, storm, rain, attention }` still works:
 * every other field has a safe default (a fair, current, lit harbour at the hour the light implies).
 */
export interface MusicStateInput {
  night?: number;
  storm?: number;
  rain?: number;
  attention?: number;
  hour?: number;
  /** [spring, summer, autumn, winter] weights. */
  seasons?: readonly [number, number, number, number];
  snow?: number;
  fog?: number;
  dewsKnown?: boolean;
  psiLit?: boolean;
  /** A current sea reading (missing: the music shelters, "awaiting readings"). */
  seaAvailable?: boolean;
  /** TRUE staleness (fog or stale truth): the stale veil. */
  stale?: boolean;
  nextBeamAt?: number | null;
  calmPsi?: boolean;
  reduced?: boolean;
  /** Nearness of the Stroll Garden (0..1): more Layer C koi-lagoon ripples. */
  garden?: number;
  /** Pan of the Stroll Garden in the scene (-1..1). */
  gardenPan?: number;
  /**
   * The deeper ten-to-twenty-minute attention tier (1 → 0). Informational here: both settle tiers reach the music
   * once, through the graph's music-bus trim (the ambience's settle), never twice.
   */
  deepAttention?: number;
}

/** One voice's trigger: plays `note` at `at` (`hz`, already tuned) into `destination`. */
export type MusicVoiceTrigger = (
  ac: BaseAudioContext, at: number, hz: number, note: ScheduledNote, destination: AudioNode,
) => SynthVoice | null;

export interface MusicOptions {
  readonly hybrid?: HybridSampleStore | null;
  readonly ledger?: HybridLedger | null;
  layers?: Partial<Record<MusicLayerName, AudioNode>>;
  /** No timers: the caller drives step(); the silk bank is baked at once (offline renders). */
  manual?: boolean;
  /** When `manual` is true, synchronously bake PCM voice banks in the constructor (default true). */
  bakeSync?: boolean;
  /** The engine's one voice pool: every one-shot is admitted to its "music" lane. */
  voices?: VoicePool;
  /** Layer B started or stopped singing (the ambience's 561 Hz pocket follows). */
  onPhraseActive?: (active: boolean, at: number) => void;
  /** Every score note successfully admitted (renders, probes). */
  onNote?: (note: ScheduledNote) => void;
  /** The "now sounding" label changed. */
  onNowSounding?: (label: string) => void;
  /** The music's output trim. Default DEFAULT_MASTER_GAIN. */
  masterGain?: number;
  /** Let the unavailable-data Kentō detune (+5¢) the air's colour pipe. Off until Phase 3. */
  kentoEnabled?: boolean;
  /** Plan Layer C's grounded counter-gestures (default true; false keeps core tests Layer-B only). */
  layerC?: boolean;
}

/**
 * Kentō (Decision #4): while readings are unavailable the air's colour pipe slips +5¢ (a ~1 Hz beat); after ten
 * minutes it eases to +1.5¢ (~0.3 Hz) so a long outage never nags. On recovery after ≥ 3 s it locks back to 0¢
 * with one soft baren stroke (the block pressed back into register). Reduced motion: held static at 0¢.
 */
export const KENTO_CENTS = 5;
export const KENTO_EASE_CENTS = 1.5;
export const KENTO_EASE_AFTER_SEC = 600;
export const KENTO_RECOVERY_MIN_SEC = 3;
/** The lock-back baren's velocity: a soft press, under the Awakening's. */
export const KENTO_BAREN_VEL = 0.6;
/** A civic ripple (a mint's or a burn's two-note answer) sits under every melody note in the music lane. */
export const CIVIC_RIPPLE_PRIORITY = 0.6;

const num = (x: number | undefined, fallback: number): number => (typeof x === "number" && Number.isFinite(x) ? x : fallback);

/** The director's full input from a (possibly partial, possibly legacy) music state. */
export function directorInput(s: MusicStateInput): DirectorInput {
  const night = clamp01(num(s.night, 0));
  const seasons = s.seasons && s.seasons.length === 4 ? s.seasons : ([0, 1, 0, 0] as const);
  const input: DirectorInput = {
    hour: num(s.hour, night >= 0.5 ? 22 : 12),
    night,
    seasons: [clamp01(num(seasons[0], 0)), clamp01(num(seasons[1], 0)), clamp01(num(seasons[2], 0)), clamp01(num(seasons[3], 0))],
    storm: clamp01(num(s.storm, 0)),
    rain: clamp01(num(s.rain, 0)),
    snow: clamp01(num(s.snow, 0)),
    fog: clamp01(num(s.fog, 0)),
    attention: clamp01(num(s.attention, 1)),
    dewsKnown: s.dewsKnown ?? true,
    psiLit: s.psiLit ?? true,
    stale: s.stale ?? false,
  };
  if (s.seaAvailable !== undefined) input.seaAvailable = s.seaAvailable;
  if (s.nextBeamAt !== undefined) input.nextBeamAt = s.nextBeamAt;
  if (s.calmPsi !== undefined) input.calmPsi = s.calmPsi;
  if (s.reduced !== undefined) input.reduced = s.reduced;
  if (s.garden !== undefined) input.garden = clamp01(num(s.garden, 0));
  if (s.gardenPan !== undefined) input.gardenPan = Math.max(-1, Math.min(1, num(s.gardenPan, 0)));
  return input;
}

const airKey = (a: PollResult["air"]): string =>
  `${a.active ? 1 : 0}|${a.midis.join(",")}|${a.gain.toFixed(4)}|${a.darkness.toFixed(3)}`;

interface Held {
  readonly handle: SynthVoice;
  readonly pooled: Voice | null;
  readonly note: ScheduledNote | null;
  /** When the voice was scheduled to begin (audio clock). */
  readonly scheduledAt: number;
}

/** Phase 3's cues (One Third, bonshō, rin) sit in the ceremonial lane above every melody note. */
export const MUSIC_CUE_PRIORITY = 3;

/** A registered voice's resources: its PCM (counted in `Music.bytes`) and its release (run by `dispose`). */
export interface MusicVoiceMeta {
  bytes?: () => number;
  dispose?: () => void;
}

type BakeableBank = Pick<BakedVoiceBank<unknown>, "work" | "bakeAllSync">;

export class Music {
  /** A replacement on the same bus finishes the outgoing player's fade before scheduling new notes. */
  private static readonly fading = new WeakMap<AudioNode, () => void>();
  readonly director: MusicDirector;
  readonly musicOut: GainNode;
  private readonly layerOut: Partial<Record<MusicLayerName, GainNode>> = {};
  private readonly silk: BakedVoiceBank<SilkTriggerOptions>;
  private readonly hybrid: HybridSampleStore | null;
  private unsubscribeHybrid: (() => void) | null = null;
  private readonly ledger: HybridLedger | null;
  private readonly ledgerKey = Symbol("music-pcm");
  private silkReleased = false;
  private readonly pinnedKoto = new Set<string>();
  private hybridPrefetched = false;
  private pauseEpoch = 0;
  private readonly bronze: BakedVoiceBank<StruckBronzeOptions> | null;
  private readonly bakeQueue: readonly BakeableBank[];
  private readonly pink: AudioBuffer | null;
  private readonly reed: ReedAir | null;
  private readonly triggers = new Map<string, MusicVoiceTrigger>();
  private readonly metas = new Map<string, MusicVoiceMeta>();
  private readonly held = new Set<Held>();
  private readonly manual: boolean;
  private readonly masterGain: number;
  private readonly kentoEnabled: boolean;
  private readonly raw: MusicStateInput = {};
  private state: DirectorInput = directorInput({});
  private cursor: number;
  private polled = false;
  private timer = 0;
  private paused = false;
  /** Pending: releases what a pause faded out (cleared by a resume). */
  private pauseTimer: ReturnType<typeof setTimeout> | undefined;
  /** Sampled voices still reading a store buffer: its bytes stay accounted until they are let go. */
  private readonly reads = new Map<SynthVoice, () => void>();
  private pausedAt: number | null = null;
  private disposed = false;
  private finishFade: (() => void) | null = null;
  private disposePromise: Promise<void> | null = null;
  private baked = false;
  private bakeIndex = 0;
  private phraseActive: boolean | null = null;
  private airSig = "";
  private kento = 0;
  /** Audio time the director's Kentō began (null: readings current), and whether it lasted long enough to lock back. */
  private kentoSince: number | null = null;
  private kentoLatched = false;
  /** readings were seen available at least once (a cold boot awaiting its first data never locks back) */
  private kentoSeenAvailable = false;
  private label = "";

  constructor(
    private readonly ac: BaseAudioContext,
    private readonly destination: AudioNode,
    seed: number,
    private readonly options: MusicOptions = {},
  ) {
    Music.fading.get(destination)?.();
    this.manual = !!options.manual;
    this.masterGain = Math.max(0, num(options.masterGain, DEFAULT_MASTER_GAIN));
    this.kentoEnabled = !!options.kentoEnabled;
    this.cursor = ac.currentTime;
    this.director = new MusicDirector(seed, [...CORE_MOVEMENTS, ...EXT_MOVEMENTS], {
      startSec: ac.currentTime,
      layerC: options.layerC !== false,
    });

    this.musicOut = ac.createGain();
    this.musicOut.gain.value = this.masterGain;
    this.musicOut.connect(destination);
    for (const layer of ["pad", "lead", "accomp", "bass"] as const) {
      const input = options.layers?.[layer];
      if (!input) continue;
      const output = ac.createGain();
      output.gain.value = this.masterGain;
      output.connect(input);
      this.layerOut[layer] = output;
    }

    this.silk = createSilkPluckBank(ac, seed);
    this.hybrid = options.hybrid ?? null;
    this.ledger = options.ledger ?? null;
    if (this.manual && this.hybrid?.manifest) this.hybrid.materialize(this.allKotoIds());
    this.checkKotoSwap();
    if (!this.silkReleased) this.syncLedger();
    if (this.manual && this.hybrid?.manifest) {
      const rest = this.hybrid.entries().filter((e) => e.tier === "c" && e.kind !== "koto");
      this.hybrid.materialize(rest.map((e) => e.id));
    }
    let marimba: BakedVoiceBank<WoodMarimbaOptions> | null = null;
    try { marimba = createWoodMarimbaBank(ac); } catch { /* a minimal context: the voice stays silent */ }
    let water: BakedVoiceBank<WaterHarpOptions> | null = null;
    try { water = createWaterHarpBank(ac, seed); } catch { /* a minimal context: the voice stays silent */ }
    let bronze: BakedVoiceBank<StruckBronzeOptions> | null = null;
    try { bronze = createStruckBronzeBank(ac, seed); } catch { /* a minimal context: the voice stays silent */ }
    this.bronze = bronze;
    this.bakeQueue = ([this.silk, marimba, water, bronze] as Array<BakeableBank | null>)
      .filter((b): b is BakeableBank => b !== null);
    if (this.manual && options.bakeSync !== false) {
      for (const bank of this.bakeQueue) {
        if (bank === this.silk && this.silkReleased) continue;
        try { bank.bakeAllSync(); } catch { /* a context without buffers: the live stand-in plays instead */ }
      }
      this.baked = true;
    }
    let pink: AudioBuffer | null = null;
    try { pink = sharedPinkBuffer(ac); } catch { /* a context without buffers: the flute and baren bring their own */ }
    this.pink = pink;
    let reed: ReedAir | null = null;
    try { reed = createReedAir(ac, this.layerOut.pad ?? this.musicOut, seed); } catch { /* a minimal context: no air, the cells still sing */ }
    this.reed = reed;

    const noise = pink ?? undefined;
    const silk = this.silk;
    this.registerVoice("silkPluck", this.withSamples("koto", {
      gainScale: 1.00, lpHz: 2100, lpVelHz: 1400, attackSec: 0.075, releaseSec: 0.34, bodyTapDb: -7, bodyTapSec: 0.017,
    }, (_ac, at, hz, n, dest) => this.silkReleased ? null :
      silk.trigger(at, hz, n.dur, n.vel, { pan: n.pan ?? VOICE_PAN.silkPluck, ...(n.orn ? { orn: n.orn } : {}), destination: dest })),
    { bytes: () => silk.bytes, dispose: () => { if (!this.silkReleased) silk.dispose(); } });
    this.registerVoice("feltTine", this.withSamples("piano", {
      gainScale: 1.44, lpHz: 1650, lpVelHz: 1100, attackSec: 0.095, releaseSec: 0.42, bodyTapDb: -7, bodyTapSec: 0.021,
    }, (a, at, hz, n, dest) =>
      triggerFeltTine(a, at, hz, n.dur, n.vel, { pan: n.pan ?? VOICE_PAN.feltTine, ...(n.orn ? { orn: n.orn } : {}), destination: dest })));
    this.registerVoice("bambooFlute", this.withSamples("flute", {
      gainScale: 1.72, lpHz: 2400, lpVelHz: 1200, attackSec: 0.22, releaseSec: 0.30, bodyTapDb: -7, bodyTapSec: 0.023,
    }, (a, at, hz, n, dest) =>
      triggerBambooFlute(a, at, hz, n.dur, n.vel, {
        pan: n.pan ?? VOICE_PAN.bambooFlute, ...(n.orn ? { orn: n.orn } : {}), destination: dest, ...(noise ? { noiseBuffer: noise } : {}),
        ...(n.prevMidi !== undefined ? { prevFreqHz: midiToHz(n.prevMidi) } : {}),
      })));
    this.registerVoice("baren", (a, at, _hz, n, dest) => triggerBaren(a, dest, at, { gain: n.vel, ...(noise ? { noiseBuffer: noise } : {}) }));
    this.registerVoice("warmBass", (a, at, hz, n, dest) =>
      triggerWarmBass(a, at, hz, n.dur, n.vel, { mode: n.layer === "bass" || n.dur >= 1.5 ? "drone" : "pluck", destination: dest }));
    this.registerVoice("woodMarimba", (_a, at, hz, n, dest) =>
      marimba ? marimba.trigger(at, hz, n.dur, n.vel, { pan: n.pan ?? VOICE_PAN.woodMarimba, destination: dest }) : null,
    { bytes: () => marimba?.bytes ?? 0, dispose: () => { marimba?.dispose(); } });
    this.registerVoice("waterHarp", (_a, at, hz, n, dest) =>
      water ? water.trigger(at, hz, n.dur, n.vel, { pan: n.pan ?? VOICE_PAN.waterHarp, destination: dest }) : null,
    { bytes: () => water?.bytes ?? 0, dispose: () => { water?.dispose(); } });
    this.registerVoice("struckBronze", this.withSamples("bell", {
      gainScale: 0.76, lpHz: 3000, lpVelHz: 1500, attackSec: 0.030, releaseSec: 0.42, bodyTapDb: -7, bodyTapSec: 0.015,
    }, (_a, at, hz, n, dest) =>
      bronze ? bronze.trigger(at, hz, n.dur, n.vel, { kind: "rin", pan: n.pan ?? VOICE_PAN.struckBronze, destination: dest }) : null),
    { bytes: () => bronze?.bytes ?? 0, dispose: () => { bronze?.dispose(); } });

    if (this.hybrid?.subscribe) {
      this.unsubscribeHybrid = this.hybrid.subscribe((_id, entry) => {
        if (!this.disposed && entry.kind === "koto") this.checkKotoSwap();
      });
    }
    if (!this.manual) {
      this.timer = window.setInterval(() => this.tick(), TICK_MS);
      // Let the controller reconcile a hidden or suspended context before starting any downloads.
      if (this.hybrid) queueMicrotask(() => this.prefetchHybrid());
    }
  }

  private withSamples(
    kind: Exclude<HybridKind, "nature">, settings: Omit<SampleVoiceOptions, "destination">, fallback: MusicVoiceTrigger,
  ): MusicVoiceTrigger {
    const store = this.hybrid;
    if (!store) return fallback;
    const trigger = kind === "flute" ? triggerSampledSustained : triggerSampledOneShot;
    return (a, at, hz, n, dest) => {
      const hit = pickNearestSample(store.entries(kind), store, n.midi, 12);
      if (hit) {
        const basePan = n.pan ?? VOICE_PAN[n.voice] ?? 0;
        const voice = trigger(a, hit.buffer, hit.entry, at, n.midi, n.dur, n.vel, {
          ...settings, destination: dest, freqHz: hz, pan: Math.max(-0.55, Math.min(0.55, basePan * 1.45)),
          ...(kind !== "bell" && (n.orn === "s" || n.orn === "p" || n.orn === "h") ? { orn: n.orn } : {}),
          ...(kind === "flute" && n.prevMidi !== undefined ? { prevFreqHz: midiToHz(n.prevMidi) } : {}),
        });
        if (voice) {
          const free = store.acquire?.(hit.entry.id);
          if (free) this.reads.set(voice, free);
          return voice;
        }
      }
      return fallback(a, at, hz, n, dest);
    };
  }

  private prefetchHybrid(): void {
    const store = this.hybrid;
    if (this.disposed || this.paused || this.manual || this.hybridPrefetched || !store) return;
    this.hybridPrefetched = true;
    const epoch = this.pauseEpoch;
    void store.prefetchTier("c").then(() => {
      if (this.disposed) return;
      this.checkKotoSwap();
      if (this.paused || epoch !== this.pauseEpoch) {
        this.hybridPrefetched = false;
        if (!this.paused) this.prefetchHybrid();
      }
    });
  }

  private allKotoIds(): string[] {
    return (this.hybrid?.entries("koto") ?? []).map((e) => e.id);
  }

  private checkKotoSwap(): void {
    const store = this.hybrid;
    if (!store || this.silkReleased) return;
    const ids = this.allKotoIds();
    if (!ids.length || !ids.every((id) => store.get(id) !== null)) return;
    for (const id of ids) {
      store.setPinned(id, true);
      this.pinnedKoto.add(id);
    }
    this.silk.dispose();
    this.silkReleased = true;
    this.syncLedger();
  }

  private syncLedger(): void {
    if (!this.ledger || this.disposed) return;
    // The silk ceiling is fractional in bytes. The ledger only accepts integers.
    const reserve = this.silkReleased ? Math.ceil(MUSIC_PCM_BUDGET_BYTES - SILK_PCM_BUDGET_BYTES) : MUSIC_PCM_BUDGET_BYTES;
    if (this.ledger.reserveExternal(this.ledgerKey, reserve) || !this.hybrid) return;
    // A returning score can find its headroom occupied by unpinned samples from an earlier visit.
    for (const { id } of this.hybrid.entries()) {
      if (this.pinnedKoto.has(id) || !this.hybrid.get(id)) continue;
      this.hybrid.evict(id);
      if (this.ledger.reserveExternal(this.ledgerKey, reserve)) break;
    }
  }

  /** PCM held: every registered voice's (the baked silk roots, Phase 2B's banks) and the shared pink buffer. */
  get bytes(): number {
    if (this.disposed) return 0;
    let b = this.pink ? MUSIC_PINK_BYTES : 0;
    for (const m of this.metas.values()) b += m.bytes?.() ?? 0;
    return b;
  }
  get clock(): MusicClock { return this.director.clock; }
  get nowSounding(): string { return this.label; }
  /** The clock's current final (0 D, 5 G, 7 A): the UI foley's panels open on it. */
  get finalRel(): FinalRel { return this.director.clock.finalRel; }

  /** New inputs; fields left out keep their last value. */
  set(partial: MusicStateInput): void {
    for (const [k, v] of Object.entries(partial)) if (v !== undefined) (this.raw as Record<string, unknown>)[k] = v;
    this.state = directorInput(this.raw);
    if (!this.manual && !this.polled) this.step();
  }

  /** Phase 2B: more movements for the director. */
  registerMovements(extra: readonly MovementSpec[]): void { this.director.registerMovements(extra); }

  /**
   * Phase 2B: a voice for `id` (replaces any earlier one, releasing its resources). Notes for an unregistered
   * voice are skipped. `meta` lets a voice's own PCM count in `bytes` and be released by `dispose`.
   */
  registerVoice(id: VoiceId | string, fn: MusicVoiceTrigger, meta?: MusicVoiceMeta): void {
    const prev = this.metas.get(id);
    if (prev?.dispose && prev.dispose !== meta?.dispose) { try { prev.dispose(); } catch { /* ignore */ } }
    this.triggers.set(id, fn);
    if (meta) this.metas.set(id, meta);
    else this.metas.delete(id);
  }

  /** Detune the air's colour pipe (Kentō, Phase 3). */
  setKentoCents(cents: number, at = this.ac.currentTime): void {
    const c = Number.isFinite(cents) ? cents : 0;
    this.kento = c;
    if (!this.disposed) this.reed?.setKentoDetuneCents(c, at);
  }

  /** A lone baren stroke (a hanko's press) on the music bus. */
  triggerBaren(at = this.ac.currentTime, vel = 1): SynthVoice | null {
    if (this.disposed || this.paused) return null;
    const t = Math.max(at, this.ac.currentTime);
    return this.admit(this.triggers.get("baren")?.(this.ac, t, 0, {
      t, dur: 0.5, voice: "baren", midi: 0, vel, isForeground: false, movement: "", cellId: "baren",
    }, this.musicOut) ?? null, t, 0.5, 1, null);
  }

  /** Recovery bloom on the ceremonial lane, 0 B PCM. */
  triggerOneThird(at = this.ac.currentTime, destination?: AudioNode): SynthVoice | null {
    if (this.disposed || this.paused) return null;
    const t = Math.max(at, this.ac.currentTime);
    try {
      const h = triggerOneThirdVoice(this.ac, t, destination ?? this.musicOut, { centred: !!this.state.reduced });
      return this.admit(h, t, ONE_THIRD_SEC, MUSIC_CUE_PRIORITY, null, "ceremonial");
    } catch { return null; }
  }

  /** Phase 3's distant temple bell (D2 bonshō) on the music bus. */
  triggerBonsho(at = this.ac.currentTime, pan = VOICE_PAN.struckBronze, vel = 0.7, destination?: AudioNode): SynthVoice | null {
    if (this.disposed || this.paused || !this.bronze) return null;
    const t = Math.max(at, this.ac.currentTime);
    try {
      const h = this.bronze.trigger(t, BONSHO_HZ, 22, vel, { kind: "bonsho", pan, destination: destination ?? this.musicOut });
      return this.admit(h, t, 22, MUSIC_CUE_PRIORITY, null, "ceremonial");
    } catch { return null; }
  }

  /** Phase 3's felt-struck rin (A4 by default; optional flageolet harmonic ping) on the music bus. */
  triggerRin(
    at = this.ac.currentTime,
    freqHz = RIN_ROOTS[0]!,
    pan = VOICE_PAN.struckBronze,
    vel = 0.5,
    flageolet = false,
    destination?: AudioNode,
  ): SynthVoice | null {
    if (this.disposed || this.paused || !this.bronze) return null;
    const t = Math.max(at, this.ac.currentTime);
    try {
      const h = this.bronze.trigger(t, freqHz, RIN_MAX_SEC, vel, {
        kind: "rin", pan, flageolet, destination: destination ?? this.musicOut,
      });
      return this.admit(h, t, RIN_MAX_SEC, MUSIC_CUE_PRIORITY, null, "ceremonial");
    } catch { return null; }
  }

  /**
   * A civic ripple (Phase 3): a mint answers with a soft rising silk D4 → A4, a burn with a falling marimba
   * A4 → D4, snapped to the clock's scale, very soft (vel 0.14–0.24) and at priority 0.6, so it never steals melody.
   */
  triggerCivicRipple(kind: "mint" | "burn", pan: number, level: number, at = this.ac.currentTime): void {
    if (this.disposed || this.paused) return;
    const voice = kind === "mint" ? "silkPluck" : "woodMarimba", fn = this.triggers.get(voice);
    if (!fn) return;
    const t0 = Math.max(at, this.ac.currentTime), vel = 0.14 + 0.1 * clamp01(num(level, 0)), p = Math.max(-1, Math.min(1, num(pan, 0)));
    const midis = kind === "mint" ? [62, 69] : [69, 62];
    midis.forEach((m, i) => {
      const midi = this.clock.snap(m), t = t0 + 0.32 * i;
      const n: ScheduledNote = { t, dur: 1.2, voice, midi, vel: vel * (i ? 0.85 : 1), pan: p, isForeground: false, movement: "", cellId: `civic-${kind}` };
      let h: SynthVoice | null;
      try { h = fn(this.ac, t, midiToHz(midi), n, this.musicOut); } catch { h = null; }
      this.admit(h, t, n.dur, CIVIC_RIPPLE_PRIORITY, null);
    });
  }

  /** A lamp's note (Phase 3): a felt-struck rin at `freqHz` in the ceremonial lane. */
  triggerLampNote(freqHz: number, pan: number, vel: number, at = this.ac.currentTime): SynthVoice | null {
    return this.triggerRin(at, freqHz, pan, vel, false);
  }

  /** The scheduler: poll the director 1.5 s ahead of the audio clock and play what falls due. */
  step(): void {
    if (this.disposed || this.paused) return;
    this.checkKotoSwap();
    const now = this.ac.currentTime;
    const to = now + MUSIC_LOOKAHEAD_SEC;
    // no catch-up: a late tick starts from now, never replays what it missed; the first poll (and the first
    // after a reset) opens a breath ahead, so the Awakening's baren on its very first instant is not dropped
    const from = Math.min(Math.max(this.cursor, now + (this.polled ? 0 : MUSIC_START_LEAD_SEC)), to);
    this.polled = true;
    const res = this.director.poll(from, to, this.state);
    this.cursor = to;
    const at = Math.max(now, from);

    for (const n of res.notes) {
      if (n.t < now + MUSIC_LATE_SEC) continue;
      this.play(n);
    }

    if (this.reed) {
      const sig = airKey(res.air);
      if (sig !== this.airSig) {
        this.airSig = sig;
        this.reed.setTarget({
          active: res.air.active, freqsHz: res.air.midis.map(midiToHz), gain: res.air.gain,
          darkness: res.air.darkness, transitionSec: res.air.transitionSec,
        }, Math.max(at, res.frame.chord?.startedAt ?? at));
      }
      this.reed.update(now, 4);
    }

    // Kentō follows the director only when enabled (Phase 3); otherwise it holds whatever setKentoCents set (0)
    if (this.kentoEnabled) this.followKento(res.air.kento, now, at);

    const active = res.phraseActive && this.melodyAt(at);
    if (active !== this.phraseActive) {
      this.phraseActive = active;
      this.reed?.setMelodyActive(active, at);
      this.options.onPhraseActive?.(active, at);
    }

    if (res.nowSounding !== this.label) {
      this.label = res.nowSounding;
      this.options.onNowSounding?.(res.nowSounding);
    }

    this.prune(now);
  }

  /** A hidden tab or the sound switched off: no JS timer while the owner's audio clock is suspended. */
  pause(): void {
    if (this.disposed || this.paused) return;
    this.paused = true;
    this.pauseEpoch++;
    this.pausedAt = Date.now();
    if (this.timer) { clearInterval(this.timer); this.timer = 0; }
    // what already sounds fades over 30 ms and is released: left on a frozen clock it would ring on over whatever
    // the music resumes with (a 22 s bonshō under a fresh Awakening)
    const now = this.ac.currentTime, live = !this.manual && this.ac.state === "running";
    this.reed?.pause();
    // notes handed out ahead of the clock but not yet begun go back to the score: nothing sounds while paused,
    // and a short pause resumes them on time (resume() rewinds the cursor to the clock). A cue scheduled ahead
    // (a baren, the One Third, a bonshō, a rin: no note to requeue) is retracted, never fired late on resume.
    const back: ScheduledNote[] = [];
    for (const h of this.held) {
      const ahead = h.scheduledAt >= now + MUSIC_LATE_SEC;
      if (!ahead && live) {
        if (h.pooled) h.pooled.retract(PAUSE_FADE_SEC);
        else h.handle.stop(now);
        continue;
      }
      this.release(h);
      if (ahead && h.note) back.push(h.note);
    }
    this.director.requeue(back);
    if (this.held.size) this.pauseTimer = setTimeout(() => this.releaseHeld(), 80);
  }

  resume(): void {
    if (this.disposed || !this.paused) return;
    this.paused = false;
    clearTimeout(this.pauseTimer);
    this.prefetchHybrid();
    const now = this.ac.currentTime;
    if (this.pausedAt !== null && Date.now() - this.pausedAt > MUSIC_RESUME_RESET_MS && this.polled) {
      this.releaseHeld();
      // a long hidden gap: open with a fresh, gentle hanko rather than whatever was planned
      this.director.resetForResume(now + MUSIC_START_LEAD_SEC);
      this.cursor = now + MUSIC_START_LEAD_SEC;
      // the Awakening's own baren opens it: a recovery while hidden never adds a second
      this.kentoLatched = false; this.kentoSince = null;
    } else {
      // a short pause: pick up from the clock, so the lookahead consumed before it (requeued) is played, not skipped
      this.cursor = Math.min(this.cursor, now);
    }
    this.pausedAt = null;
    this.reed?.resume();
    if (!this.manual && !this.timer) {
      this.timer = window.setInterval(() => this.tick(), TICK_MS);
      if (!this.polled) this.step(); // the first feed may have arrived while suspended
    }
  }

  /** Fade out (15 ms) or disconnect all music outputs (main + per-layer) when a replacement score opens the gate. */
  silence(immediate = false): void {
    const outputs = [this.musicOut, ...Object.values(this.layerOut)];
    if (immediate) {
      for (const output of outputs) { try { output.disconnect(); } catch { /* ignore */ } }
      return;
    }
    const now = this.ac.currentTime;
    for (const output of outputs) {
      try {
        holdParam(output.gain, now);
        output.gain.linearRampToValueAtTime(0, now + 0.015);
      } catch { /* ignore */ }
    }
    setTimeout(() => {
      for (const output of outputs) { try { output.disconnect(); } catch { /* ignore */ } }
    }, 20);
  }

  /** Fade out when running, or finish immediately on teardown, suspended context, replacement or a second call with fade=false. */
  async dispose(fade = true): Promise<void> {
    if (this.disposed) {
      if (!fade) this.finishFade?.();
      return this.disposePromise ?? undefined;
    }
    this.disposed = true;
    if (this.timer) { clearInterval(this.timer); this.timer = 0; }
    if (this.phraseActive) this.options.onPhraseActive?.(false, this.ac.currentTime);
    if (fade && this.ac.state === "running") {
      const now = this.ac.currentTime;
      for (const output of [this.musicOut, ...Object.values(this.layerOut)]) {
        try {
          holdParam(output.gain, now);
          output.gain.linearRampToValueAtTime(0, now + 0.8);
        } catch { /* ignore */ }
      }
      this.disposePromise = new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.finishFade = null;
          if (Music.fading.get(this.destination) === finish) Music.fading.delete(this.destination);
          this.disconnect();
          resolve();
        };
        const timer = setTimeout(finish, 900);
        this.finishFade = finish;
        Music.fading.set(this.destination, finish);
      });
      return this.disposePromise;
    }
    this.disconnect();
  }

  private releaseHeld(): void { for (const h of this.held) this.release(h); }

  private disconnect(): void {
    clearTimeout(this.pauseTimer);
    this.releaseHeld();
    this.reed?.dispose();
    for (const m of this.metas.values()) { try { m.dispose?.(); } catch { /* ignore */ } }
    this.metas.clear();
    this.unsubscribeHybrid?.();
    this.unsubscribeHybrid = null;
    for (const id of this.pinnedKoto) this.hybrid?.setPinned(id, false);
    this.pinnedKoto.clear();
    this.ledger?.releaseExternal(this.ledgerKey);
    for (const output of [this.musicOut, ...Object.values(this.layerOut)]) {
      try { output.disconnect(); } catch { /* ignore */ }
    }
  }

  // ---------------------------------------------------------------------------------------------------------

  private tick(): void {
    if (!this.baked) {
      this.checkKotoSwap();
      const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
      const t0 = now();
      while (this.bakeIndex < this.bakeQueue.length) {
        if (this.silkReleased && this.bakeQueue[this.bakeIndex] === this.silk) { this.bakeIndex++; continue; }
        const left = BAKE_SLICE_MS - (now() - t0);
        if (left <= 0) break;
        // one failing bank (its live stand-in plays instead) never abandons the banks after it
        let done: boolean;
        try { done = this.bakeQueue[this.bakeIndex]!.work(left); } catch { done = true; }
        if (done) this.bakeIndex++;
      }
      this.baked = this.bakeIndex >= this.bakeQueue.length;
    }
    this.step();
  }

  /** `now` (the audio clock) measures the outage; `at` (the lookahead cursor) only schedules. */
  private followKento(unavailable: boolean, now: number, at: number): void {
    if (unavailable && !this.state.reduced) {
      this.kentoSince ??= now;
      const e = now - this.kentoSince;
      if (e >= KENTO_RECOVERY_MIN_SEC && this.kentoSeenAvailable) this.kentoLatched = true;
      const cents = e >= KENTO_EASE_AFTER_SEC ? KENTO_EASE_CENTS : KENTO_CENTS;
      if (cents !== this.kento) this.setKentoCents(cents, at);
      return;
    }
    if (!unavailable) this.kentoSeenAvailable = true;
    if (this.kento !== 0) this.setKentoCents(0, at);
    // fresh readings after a real outage: one soft baren locks the block back; reduced motion never surprises
    if (!unavailable && this.kentoLatched && !this.state.reduced) this.triggerBaren(at, KENTO_BAREN_VEL);
    this.kentoSince = null;
    this.kentoLatched = false;
  }

  private play(n: ScheduledNote): void {
    const trigger = this.triggers.get(n.voice);
    if (!trigger) return;
    let h: SynthVoice | null;
    const output = n.layer === "A" ? this.layerOut.pad
      : n.layer === "B1" ? this.layerOut.accomp
      : n.layer === "bass" || n.voice === "warmBass" ? this.layerOut.bass
      : n.layer === "B2" || n.voice === "bambooFlute" ? this.layerOut.lead : undefined;
    const priority = n.layer === "B2" ? 1.8 : n.layer === "bass" ? 1.6
      : n.layer === "B1" ? 1.1 : n.layer === "C" ? 0.8 : 1;
    try { h = trigger(this.ac, n.t, midiToHz(n.midi), n, output ?? this.musicOut); } catch { h = null; }
    if (this.admit(h, n.t, n.dur, priority, n)) this.options.onNote?.(n);
  }

  /** A planned melody may have missed admission, been stolen, or exhausted its sample. */
  private melodyAt(at: number): boolean {
    for (const { note, handle, pooled } of this.held) {
      if (note?.isForeground && !pooled?.released && note.t <= at && at < Math.min(note.t + note.dur, handle.stopAt)) return true;
    }
    return false;
  }

  /** Into the shared pool (the music lane unless told otherwise); a voice the pool refuses is stopped at once. */
  private admit(
    h: SynthVoice | null, at: number, dur: number, priority: number, note: ScheduledNote | null, lane: VoiceLane = "music",
  ): SynthVoice | null {
    if (!h) return null;
    let pooled: Voice | null = null;
    const pool = this.options.voices;
    if (pool) {
      const own = h.source.onended;
      pooled = pool.admit({
        lane, priority, startedAt: at, expectedEnd: Math.max(h.stopAt, at + dur), gainNode: h.gain, nodes: h.nodes, source: h.source,
        stop: (t) => h.stop(t),
      });
      if (!pooled) { h.stop(); this.freeRead(h); return null; }
      // the pool claimed `onended`: run the voice's own release too
      const poolEnded = h.source.onended;
      h.source.onended = function (this: AudioScheduledSourceNode, ev: Event) {
        own?.call(this, ev);
        poolEnded?.call(this, ev);
      };
    }
    this.held.add({ handle: h, pooled, note, scheduledAt: at });
    return h;
  }

  private freeRead(voice: SynthVoice): void {
    this.reads.get(voice)?.();
    this.reads.delete(voice);
  }

  private release(h: Held): void {
    this.held.delete(h);
    this.freeRead(h.handle);
    try { h.handle.stop(); } catch { /* ignore */ }
    if (h.pooled) this.options.voices?.release(h.pooled);
    else for (const n of h.handle.nodes) { try { n.disconnect(); } catch { /* ignore */ } }
  }

  /** Forget voices that have ended (or that the pool has released). */
  private prune(now: number): void {
    for (const h of this.held) {
      if (h.handle.stopAt >= now - 1 && !h.pooled?.released) continue;
      if (h.pooled && !h.pooled.released) this.options.voices?.release(h.pooled);
      this.freeRead(h.handle);
      this.held.delete(h);
    }
  }
}
