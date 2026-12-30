import { isAwaitingReveal } from "../engine/input";
import type { EngineContext } from "../engine/types";
import { worldToday } from "../model/anniversary";
import type { AmbienceInputs, Ambience, CueName, ModeGates } from "./ambience";
import type { BalanceMode, OutputMode } from "./engine/mix";
import type { SelectFoley, ShipClass } from "./engine/ui-foley";
import type { Feeder, FeederVisitState } from "./feed";
import type { LampEvent } from "./lamp-wave";
import type { Music, MusicStateInput } from "./music";

export type { BalanceMode, OutputMode } from "./engine/mix";

/**
 * The opt-in sound switch (D13) with four modes: off, harbour & music, music only, ambience only. Off by default;
 * the visitor's choices are remembered per browser in harbour.sound.v2 (with lossless migration from the legacy
 * harbour.sound / harbour.music keys). The speaker's one-click toggle opens the harbour WITH its music for a fresh
 * visitor (Phase 2A, decision #1); a returning visitor who chose ambience only or music only keeps exactly that.
 *
 * Autoplay: the page's Permissions-Policy denies autoplay, so the AudioContext is only ever created inside a
 * user gesture: the toggle's own click, or — when the visitor left sound on last time — their first
 * click / key press on this visit. The synth (ambience.ts) and its world reader (feed.ts) are loaded lazily on
 * that first start; the music (music.ts) only when the chosen mode includes it.
 */

export const SOUND_STORAGE_KEY = "harbour.sound.v2";
/** Legacy keys, still read once when v2 is absent and written on every save so older readers stay in sync. */
const SOUND_KEY = "harbour.sound";
const MUSIC_KEY = "harbour.music";

/** The four sound states: off → ambience only → music only → harbour & music. */
export type SoundMode = "off" | "harbour-music" | "music" | "ambience";
export type SoundStatus = "off" | "starting" | "playing" | "paused" | "unavailable";

export interface SoundPrefs {
  readonly v: 2;
  readonly mode: SoundMode;
  readonly volume: number;
  readonly balance: BalanceMode;
  readonly output: OutputMode;
  readonly soften: boolean;
  readonly musicCues: boolean;
}

/** A By ear cue's live state: its voice is in the mix, quiet because the reading is calm, or silent for want of evidence. */
export type CueStatus = "sounding" | "quiet-calm" | "silent-stale" | "silent-unavailable" | "muted";
export interface ActiveCue { readonly status: CueStatus; readonly ageSec: number | null }
/** Keyed like DATA_CUE_CLAUSES (legend.ts). */
export type ActiveCues = Readonly<Record<string, ActiveCue>>;

export interface SoundSnapshot {
  readonly mode: SoundMode;
  readonly status: SoundStatus;
  readonly volume: number;
  readonly balance: BalanceMode;
  readonly output: OutputMode;
  readonly soften: boolean;
  readonly musicCues: boolean;
  readonly musicFailed?: boolean;
  readonly musicLoading?: boolean;
  /** What the music is playing ("Title · subtitle"), only while the music plays. */
  readonly nowSounding?: string;
  /** The live By ear field guide (only while the sound plays): each data cue's status and source age. */
  readonly activeCues?: ActiveCues;
}

/** What selecting a ship tells the sound (the sawari buzz only when depeg + current peg reading). */
export interface ShipSelectOptions {
  sizeClass: string;
  activeDepeg?: boolean;
  pegCurrent?: boolean;
}

/** The foley's five ship classes; unknown size labels fall back to the medium hull like ui-foley's table. */
function shipClassOf(sizeClass: string): ShipClass {
  switch (sizeClass) {
    case "flagship":
    case "large":
    case "medium":
    case "small":
    case "skiff":
      return sizeClass;
    default:
      return "medium";
  }
}

export interface SoundController {
  /** the visitor's choice: any sound at all */
  readonly on: boolean;
  /** the visitor's choice of the three states */
  readonly mode: SoundMode;
  /** Call from a click handler (it may create the AudioContext). */
  setMode(mode: SoundMode): void;
  setVolume(step: number): void;
  setBalance(b: BalanceMode): void;
  setOutput(o: OutputMode): void;
  setSoften(on: boolean): void;
  setMusicCues(on: boolean): void;
  /** audio is actually running (on, and started by a gesture) */
  readonly playing: boolean;
  /** Call from a click handler: off ↔ the visitor's last sound choice (music, unless they kept the ambience alone). */
  toggle(): void;
  readonly snapshot: SoundSnapshot;
  /** Gesture-bound retry that preserves the selected mode. */
  retry(): void;
  subscribe(fn: () => void): () => void;
  /** Fade and suspend the audio (released after ten minutes off; the choice stays). */
  stop(): void;
  /** A UI foley cue (panel open/close, ledger page): a no-op unless the sound is playing. */
  cue(name: CueName): void;
  /** A decorative hover brush: a no-op unless the sound is playing. */
  hover?(): void;
  /** Audition a By ear cue (a DATA_CUE_CLAUSES id): a calm ~2 s sample, never overlapping, no live cooldown spent. */
  previewCue?(id: string): void;
  /** A vessel was selected (size class + peg truth): a no-op unless the sound is playing. */
  selectShip?(opts: ShipSelectOptions): void;
  /** Engine-owned teardown: removes listeners and releases audio immediately, without changing the choice. */
  dispose(): void;
}

/** Inputs that count as watching (pointer moves included: a hand on the mouse is attention). */
const ATTENTION_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel"] as const;

const AMB_CUES = new Set(["surf", "shoals", "wind", "rain", "storm-weight", "stale-veil", "pharos-fire"]);
// (thunder and its rumble ride the world cue bus: ambience.ts KIND)
const CUE_CUES = new Set(["thunder", "recovery-one-third", "foghorn", "pharos-breath", "mint", "burn", "cove-death", "cove-anniversary"]);
const MUSIC_CUES = new Set(["kento", "pharos-cadence"]);

function gateCues(raw: ActiveCues | undefined, mode: SoundMode, volume: number, musicCues: boolean): ActiveCues | undefined {
  if (!raw) return undefined;
  const mutedAll = volume <= 0 || mode === "off";
  const ambOff = mode === "music", cueOff = mode === "music" && !musicCues, musicOff = mode === "ambience";
  if (!mutedAll && !ambOff && !cueOff && !musicOff) return raw;
  const out: Record<string, ActiveCue> = {};
  for (const [id, c] of Object.entries(raw)) {
    const off = mutedAll || (ambOff && AMB_CUES.has(id)) || (cueOff && CUE_CUES.has(id)) || (musicOff && MUSIC_CUES.has(id));
    out[id] = off ? { status: "muted", ageSec: c.ageSec } : c;
  }
  return out;
}

const MODES: readonly SoundMode[] = ["off", "harbour-music", "music", "ambience"];
const BALANCES: readonly BalanceMode[] = ["music", "balanced", "sea"];
const OUTPUTS: readonly OutputMode[] = ["speakers", "headphones", "mono"];
const DEFAULTS: SoundPrefs = {
  v: 2, mode: "off",
  volume: 10, // matches VOLUME_DEFAULT_STEP (literal for lazy-chunk isolation); stored v:2 visitor volumes stay untouched
  balance: "balanced", output: "speakers", soften: false, musicCues: false,
};
const clampVolume = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(10, Math.round(v))) : DEFAULTS.volume;
const hasMusic = (mode: SoundMode): boolean => mode === "harbour-music" || mode === "music";

function readPrefs(): SoundPrefs {
  try {
    const raw = localStorage.getItem(SOUND_STORAGE_KEY);
    if (raw !== null) {
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { return { ...DEFAULTS }; }
      const r = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
      return {
        v: 2,
        mode: MODES.includes(r.mode as SoundMode) ? (r.mode as SoundMode) : DEFAULTS.mode,
        volume: clampVolume(r.volume),
        balance: BALANCES.includes(r.balance as BalanceMode) ? (r.balance as BalanceMode) : DEFAULTS.balance,
        output: OUTPUTS.includes(r.output as OutputMode) ? (r.output as OutputMode) : DEFAULTS.output,
        soften: typeof r.soften === "boolean" ? r.soften : DEFAULTS.soften,
        musicCues: typeof r.musicCues === "boolean" ? r.musicCues : DEFAULTS.musicCues,
      };
    }
    const mode: SoundMode = localStorage.getItem(SOUND_KEY) === "on"
      ? (localStorage.getItem(MUSIC_KEY) === "on" ? "harbour-music" : "ambience")
      : "off";
    return { ...DEFAULTS, mode };
  } catch { return { ...DEFAULTS }; }
}

function writePrefs(p: SoundPrefs): void {
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(p));
    localStorage.setItem(SOUND_KEY, p.mode !== "off" ? "on" : "off");
    localStorage.setItem(MUSIC_KEY, hasMusic(p.mode) ? "on" : "off");
  } catch { /* private window: not remembered */ }
}

/**
 * What the speaker turns on: the remembered ambience-only or music-only choice of an ACTIVE visitor stays that
 * mode (no surprise music); everyone else, fresh or off, gets the harbour with its music.
 */
export function initialLastOn(mode: SoundMode): SoundMode {
  return mode === "ambience" || mode === "music" ? mode : "harbour-music";
}

/**
 * The music's view of the world: the controller's feed mapped to the director's inputs (decorative only). The
 * truth flags pass through as they are: `stale` is TRUE staleness (fog risen or stale truth, from the feed), while
 * readings not loaded yet (no DEWS reading, an unlit PSI lamp, no current sea) are "awaiting readings" — both
 * shelter the music, but only true staleness is called a stale veil.
 */
export function musicStateOf(i: Partial<AmbienceInputs>): MusicStateInput {
  return {
    hour: i.hour ?? 9,
    night: i.night ?? 0,
    seasons: [i.spring ?? 0, i.summer ?? 0, i.autumn ?? 0, i.winter ?? 0],
    storm: i.storm ?? 0,
    rain: i.rain ?? 0,
    snow: i.snow ?? 0,
    fog: i.fog ?? 0,
    attention: i.attention ?? 1,
    dewsKnown: i.dewsKnown ?? false,
    psiLit: i.psiLit ?? false,
    seaAvailable: i.seaAvailable ?? false,
    stale: i.stale ?? false,
    nextBeamAt: i.nextBeamAt ?? null,
    calmPsi: i.calmPsi ?? false,
    reduced: i.reduced ?? false,
    garden: i.garden ?? 0,
    gardenPan: i.gardenPan ?? 0,
    deepAttention: i.deepAttention ?? 1,
  };
}

/** The toggle-off fade before the context is suspended (ms). */
export const STOP_FADE_MS = 160;
/** After this long off, the ambience drops its lazy PCM (the context stays, suspended). */
export const TRIM_AFTER_MS = 60_000;
/** After this long off, the audio is released and the context closed (the next toggle-on makes a new one). */
export const CLOSE_AFTER_MS = 600_000;

/**
 * One AudioContext per mount: toggling off fades for STOP_FADE_MS and SUSPENDS the context (beds, deadlines and
 * PCM stay, so the next toggle-on is instant and click-free), trims idle PCM after a minute and only closes after
 * ten minutes off. Engine teardown (dispose) releases everything at once.
 */
const SOUND_CONTROLS = ".hb-sound-wrap, .hb-sound-pill";
/** Whether an event target (an element, nested SVG or text node) sits inside the explicit sound controls. */
function isSoundControl(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || typeof Node === "undefined") return false;
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return !!el?.closest(SOUND_CONTROLS);
}

class Controller implements SoundController {
  private prefs: SoundPrefs = readPrefs();
  mode: SoundMode = this.prefs.mode;
  /** the last sound chosen this visit (or remembered), for the speaker's one-click toggle */
  private lastOn: SoundMode = initialLastOn(this.mode);
  private amb: Ambience | null = null;
  private music: Music | null = null;
  private retiringMusic: Music | null = null;
  private generation = 0;
  private musicLoading = false;
  private musicImport: Promise<typeof import("./music")> | null = null;
  private musicFailed = false;
  private nowSounding = "";
  /** the Matsukaze formant last sent (NaN: the beds' own) and the field guide's last key */
  private formantHz = Number.NaN;
  private cuesKey = "";
  private ac: AudioContext | null = null;
  private poll = 0;
  private starting = false;
  private failed = false;
  snapshot: SoundSnapshot = {
    mode: this.mode, status: this.on ? "paused" : "off", volume: this.prefs.volume, balance: this.prefs.balance,
    output: this.prefs.output, soften: this.prefs.soften, musicCues: this.prefs.musicCues,
  };
  private feeder: Feeder | null = null;
  private snapCues = "";
  private contextTask: Promise<void> = Promise.resolve();
  private transition = 0;
  private disposed = false;
  /** stop() ran and no start() since: the soft stop's trim and close may proceed */
  private stopped = false;
  /** the soft stop's own fade is running: nothing may close the gate or suspend under it */
  private fading = false;
  private suspending = false;
  /** once-per-visit latches: they outlive the ten-minute close (a new Feeder must not ring them again) */
  private readonly visit: FeederVisitState = { rang: false, conchAt: -Infinity, lastDeathAt: -Infinity };
  /** the soft stop's pending steps: the end of its fade (suspend), the idle trim, the final close */
  private stopTimers: { fade: number; trim: number; close: number } | null = null;
  private listening = false;
  private readonly listeners = new Set<() => void>();
  private lastInput = 0;
  private readonly onInput = () => { this.lastInput = performance.now(); };
  /** a press began on the sound controls: its pointerup (wherever it lands) is theirs, not a retry gesture */
  private ignoreNextPointerUp = false;
  private readonly onGesture = (e: Event) => {
    // the sound controls run their own toggle/retry: a gesture on them must not also retry (a double toggle)
    const onControls = isSoundControl(e.target);
    if (e.type === "pointerdown") this.ignoreNextPointerUp = onControls;
    else if (e.type === "pointerup" && this.ignoreNextPointerUp) { this.ignoreNextPointerUp = false; return; }
    if (onControls) return;
    if (isAwaitingReveal()) return;
    if (e instanceof KeyboardEvent && ["m", "M", "Escape", "Tab"].includes(e.key)) return;
    if (this.on) this.retry();
  };
  private readonly onState = () => { this.reconcile(); };
  private readonly onVisibility = () => {
    if (this.disposed) return;
    this.reconcile();
    const ac = this.ac;
    if (!ac || !this.on || this.stopped) return;
    const transition = ++this.transition;
    // Serialize native transitions: a late suspend must not defeat a newer visible session.
    this.contextTask = this.contextTask.then(async () => {
      if (this.disposed || this.ac !== ac || transition !== this.transition || ac.state === "closed") return;
      if (document.hidden) await ac.suspend();
      else if (this.on) await ac.resume();
    }).catch(() => {
      if (this.ac === ac && transition === this.transition) this.failed = true;
    }).finally(() => { if (this.ac === ac && transition === this.transition) this.reconcile(); });
  };

  constructor(private readonly ctx: EngineContext) {
    if (this.on) this.arm();
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  get on(): boolean { return this.mode !== "off"; }
  get playing(): boolean { return this.snapshot.status === "playing"; }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private emit(): void {
    const p = this.prefs;
    const running = this.amb && !this.stopped && this.ac?.state === "running" && !document.hidden;
    const musicFailed = hasMusic(this.mode) && this.musicFailed;
    const musicLoading = hasMusic(this.mode) && !this.music && !musicFailed && !this.failed && (this.starting || !!running);
    const status: SoundStatus = !this.on ? "off" : this.failed || this.ac?.state === "closed" ? "unavailable"
      : this.starting || (this.mode === "music" && musicLoading) ? "starting" : running ? "playing" : "paused";
    const nowSounding = hasMusic(this.mode) && status === "playing" && this.music && p.volume > 0 ? this.nowSounding : "";
    const cues = status === "playing" ? gateCues(this.feeder?.cues, this.mode, p.volume, p.musicCues) : undefined;
    const cuesKey = cues ? this.cuesKey : "";
    const prev = this.snapshot;
    if (prev.mode === this.mode && prev.status === status && prev.volume === p.volume && prev.balance === p.balance
      && prev.output === p.output && prev.soften === p.soften && prev.musicCues === p.musicCues
      && !!prev.musicFailed === musicFailed && !!prev.musicLoading === musicLoading && (prev.nowSounding ?? "") === nowSounding
      && this.snapCues === cuesKey) return;
    this.snapCues = cuesKey;
    this.snapshot = {
      mode: this.mode, status, volume: p.volume, balance: p.balance, output: p.output, soften: p.soften, musicCues: p.musicCues,
      ...(musicFailed ? { musicFailed: true } : {}), ...(musicLoading ? { musicLoading: true } : {}), ...(nowSounding ? { nowSounding } : {}),
      ...(cues ? { activeCues: cues } : {}),
    };
    for (const fn of this.listeners) fn();
  }

  private reconcile(): void {
    if (this.disposed) return;
    const state = this.ac?.state as string | undefined;
    if (this.on && !this.stopped && !this.failed && state === "running" && !document.hidden) {
      this.disarm();
      // Refresh event bindings while still paused: cues missed during an interruption stay silent.
      this.feed();
      this.amb?.resume();
      this.music?.resume();
      this.listen(true);
      this.startPolling();
    } else {
      // suspended, interrupted (Safari: a call, Siri, another tab's audio), hidden, failed or off: JS work stops
      // and nothing retries by itself; a gesture or the page becoming visible again resumes
      this.pausePolling();
      this.amb?.pause();
      this.music?.pause();
      if (this.on && !this.stopped && !this.failed && (state === "suspended" || state === "interrupted") && !document.hidden) this.arm();
      if (state === "running" && !this.fading && (this.failed || !this.on || this.stopped)) {
        // unwanted, yet the clock runs (a late resume, a refused suspend): the looping beds must not be heard
        this.closeGate();
        this.suspend(this.ac!);
      }
    }
    this.emit();
  }

  private wanted(): boolean { return this.on && !this.stopped && !this.failed && !document.hidden; }

  /** Emergency mute: the master gate shut now, not on a clock that may be stopped (start() fades it back in). */
  private closeGate(): void {
    (this.amb as Partial<Pick<Ambience, "holdGate">> | null)?.holdGate?.(0, 0);
  }

  /** One serialized suspend; it never outlives the wish for silence, nor defeats a newer successful gesture. */
  private suspend(ac: AudioContext): void {
    if (this.suspending) return;
    this.suspending = true;
    this.contextTask = this.contextTask.then(async () => {
      if (this.ac === ac && !this.wanted() && (ac.state as string) !== "closed") await ac.suspend();
    }).catch(() => undefined).then(() => {
      this.suspending = false;
      if (this.ac === ac && this.wanted() && ac.state !== "running") this.onVisibility();
    });
  }

  retry(): void {
    if (this.disposed || !this.on) return;
    const musicOnly = this.playing && this.musicFailed;
    if (this.ac?.state === "closed") this.teardown();
    this.failed = false;
    this.musicFailed = false;
    this.silenceRetiringMusic();
    if (!musicOnly) this.start();
    if (this.amb) {
      this.applyPrefs();
      this.tune();
    }
    this.emit();
  }

  toggle(): void {
    // Emergency mute: while anything is actually playing, the speaker always silences it (even if only the music
    // failed). Otherwise it toggles off ↔ the last chosen mode.
    if (this.snapshot.status === "playing") { this.setMode("off"); return; }
    this.setMode(this.on ? "off" : this.lastOn);
  }

  setMode(mode: SoundMode): void {
    if (this.disposed) return;
    if (mode === this.mode) { if (this.on && (!this.playing || this.musicFailed)) this.retry(); return; }
    this.mode = mode;
    if (mode !== "off") this.lastOn = mode;
    this.prefs = { ...this.prefs, mode, v: 2 };
    writePrefs(this.prefs);
    if (mode === "off") this.stop();
    else {
      this.invalidateLoads();
      this.retry();
    }
    this.emit();
  }

  private setPrefs(patch: Partial<Pick<SoundPrefs, "volume" | "balance" | "output" | "soften" | "musicCues">>): void {
    if (this.disposed) return;
    this.prefs = { ...this.prefs, ...patch, mode: this.mode, v: 2 };
    writePrefs(this.prefs);
    this.applyPrefs();
    this.emit();
  }

  setVolume(step: number): void { if (Number.isFinite(step)) this.setPrefs({ volume: clampVolume(step) }); }
  setBalance(b: BalanceMode): void { this.setPrefs({ balance: b }); }
  setOutput(o: OutputMode): void { this.setPrefs({ output: o }); }
  setSoften(on: boolean): void { this.setPrefs({ soften: on }); }
  setMusicCues(on: boolean): void { this.setPrefs({ musicCues: on }); }

  /** Apply the stored preferences and the mode's bus gates to a loaded ambience (a no-op before load). */
  private applyPrefs(): void {
    const amb = this.amb;
    if (!amb || this.disposed) return;
    const a = amb as Partial<Pick<Ambience, "setVolumeStep" | "setBalance" | "setOutputMode" | "setSoftenSudden" | "setModeGates">>;
    a.setVolumeStep?.(this.prefs.volume);
    a.setBalance?.(this.prefs.balance);
    a.setOutputMode?.(this.prefs.output);
    a.setSoftenSudden?.(this.prefs.soften);
    if (this.mode !== "off") a.setModeGates?.(this.modeGates());
  }

  private modeGates(): ModeGates {
    return { ambience: this.mode !== "music", music: this.mode !== "ambience", cue: this.harbourCues() };
  }

  private invalidateLoads(): void {
    this.generation++;
    this.starting = false;
    this.musicLoading = false;
  }

  /** Fade out any retiring score's outputs over 15 ms before reopening the gate (or disconnect immediately on teardown). */
  private silenceRetiringMusic(immediate = false): void {
    const retiring = this.retiringMusic;
    this.retiringMusic = null;
    if (!retiring) return;
    if (typeof retiring.silence === "function") {
      retiring.silence(immediate);
      return;
    }
    const out = retiring.musicOut;
    if (!out) return;
    const g = (out as { gain?: AudioParam }).gain;
    if (immediate || !g || typeof g.linearRampToValueAtTime !== "function") {
      try { out.disconnect(); } catch { /* ignore */ }
      return;
    }
    const t = (out as { context?: BaseAudioContext }).context?.currentTime ?? this.amb?.ac?.currentTime ?? 0;
    try {
      const level = g.value; // read before the cancel reverts it
      g.cancelScheduledValues(t);
      g.setValueAtTime(level, t);
      g.linearRampToValueAtTime(0, t + 0.015);
    } catch { /* ignore */ }
    window.setTimeout(() => { try { out.disconnect(); } catch { /* ignore */ } }, 20);
  }

  /** Fetch the score alongside the graph, but only attach it to the finished graph for this choice. */
  private tune(graph?: Promise<void>): void {
    if (!hasMusic(this.mode) || this.disposed || this.stopped) {
      const m = this.music; this.music = null;
      this.nowSounding = "";
      this.wireRitualHooks();
      if (m) {
        this.retiringMusic = m;
        void m.dispose(!this.disposed && !document.hidden).catch(() => undefined).finally(() => {
          if (this.retiringMusic === m) this.retiringMusic = null;
        });
      }
      return;
    }
    if (this.music || this.musicLoading || this.musicFailed) return;
    const generation = this.generation;
    this.musicLoading = true;
    const scoreMod = (this.musicImport ??= import("./music").finally(() => { this.musicImport = null; }));
    const loadScore = graph
      ? Promise.allSettled([graph, scoreMod]).then(([, s]) => (s.status === "fulfilled" ? s.value : Promise.reject(s.reason)))
      : scoreMod;
    void loadScore.then(({ Music, daySeed }) => {
      if (generation !== this.generation) return;
      this.musicLoading = false;
      const currentAmb = this.amb, currentAc = this.ac;
      if (this.disposed || this.stopped || !hasMusic(this.mode) || !currentAmb || !currentAc || currentAc.state === "closed" || this.music) return;
      this.nowSounding = "";
      const layers = typeof currentAmb.musicLayers === "function" ? currentAmb.musicLayers() : undefined;
      this.music = new Music(currentAc, currentAmb.musicIn(), daySeed(worldToday()), {
        voices: currentAmb.engine.voices,
        hybrid: currentAmb.hybrid ?? null,
        ledger: typeof currentAmb.engine?.reserveExternal === "function" ? currentAmb.engine : null,
        ...(layers ? { layers } : {}),
        kentoEnabled: true,
        onPhraseActive: (active, at) => currentAmb.setPhraseActive(active, at),
        onNowSounding: (label) => { this.nowSounding = label; this.emit(); },
      });
      this.wireRitualHooks();
      this.reconcile();
    }).catch(() => {
      if (generation !== this.generation) return;
      this.musicLoading = false;
      if (!this.disposed && hasMusic(this.mode)) { this.musicFailed = true; this.emit(); }
    });
  }

  /** While the music is loaded, the ambience's Phase 3 rituals sound through the music (else its own chimes). */
  private wireRitualHooks(): void {
    const amb = this.amb;
    if (!amb) return;
    const music = this.music;
    if (!music) {
      amb.onAnniversary = null;
      amb.onBonsho = null;
      amb.onLampNote = null;
      amb.onCivicRipple = null;
      return;
    }
    // the struck rin and its flageolet 0.6 s later, dry on the cue bus (never veiled or ducked with the music)
    amb.onAnniversary = (level, pan, t) => {
      const rin = music.triggerRin(t, undefined, pan, level, false, amb.cueIn());
      return music.triggerRin(t + 0.6, undefined, pan, 0.35 * level, true, amb.cueIn()) ?? rin;
    };
    amb.onBonsho = (level, pan, at) => music.triggerBonsho(at, pan, level, amb.cueIn());
    // the lamps' and the civic ripples' notes are harbour cues: Music only sounds them only with harbour cues chosen
    amb.onLampNote = (freqHz, pan, vel, at) => { if (this.harbourCues()) music.triggerLampNote(freqHz, pan, vel, at); };
    amb.onCivicRipple = (kind, pan, level, at) => { if (this.harbourCues()) music.triggerCivicRipple(kind, pan, level, at); };
  }

  /** Whether harbour cues sound in this mode (Music only: the visitor's harbour-cue choice). */
  private harbourCues(): boolean { return this.mode !== "music" || this.prefs.musicCues; }

  previewCue(id: string): void {
    if (!this.playing || !this.amb || this.prefs.volume <= 0) return;
    (this.amb as Partial<Pick<Ambience, "audition">>).audition?.(id);
  }

  private finalRel(): number {
    return this.music?.finalRel ?? 0;
  }

  private forwardLamp(ev: LampEvent): void {
    const amb = this.amb;
    if (!amb || this.disposed) return;
    const at = amb.ac.currentTime + ev.atOffsetSec;
    amb.lampChime(ev.freqHz, ev.pan, ev.vel, at);
  }

  private forwardCivic(kind: "mint" | "burn", pan: number, level: number): void {
    const amb = this.amb;
    if (!amb || this.disposed) return;
    amb.civicRipple(kind, pan, level);
  }

  private forwardRecovery(): void {
    // the feeder's latch has already moved on: a recovery missed while paused never plays on resume
    if (this.disposed || !this.amb || !this.playing) return;
    const at = this.amb.ac.currentTime;
    if (this.music) this.music.triggerOneThird(at, this.amb.cueIn());
    else this.amb.oneThird(at);
  }

  private forwardBonsho(level: number, pan: number): void {
    if (this.disposed || !this.amb) return;
    this.amb.bonsho(level, pan);
  }

  cue(name: CueName): void {
    if (!this.playing || !this.amb) return;
    this.amb.panelCue(name, this.finalRel(), this.music?.clock.scale);
  }

  hover(): void {
    if (!this.playing) return;
    this.amb?.hover();
  }

  selectShip(opts: ShipSelectOptions): void {
    if (!this.playing || !this.amb) return;
    const scale = this.music?.clock.scale;
    const foley: SelectFoley = {
      ...opts,
      sizeClass: shipClassOf(opts.sizeClass),
      finalRel: this.finalRel(),
      ...(scale ? { scale } : {}),
    };
    this.amb.selectShip(foley);
  }

  /** Remembered "on" (or a context left suspended): wait for the next gesture of this visit. */
  private arm(): void {
    addEventListener("pointerdown", this.onGesture, { capture: true });
    addEventListener("pointerup", this.onGesture, { capture: true });
    addEventListener("click", this.onGesture, { capture: true });
    addEventListener("keydown", this.onGesture, { capture: true });
  }
  private disarm(): void {
    this.ignoreNextPointerUp = false;
    removeEventListener("pointerdown", this.onGesture, { capture: true });
    removeEventListener("pointerup", this.onGesture, { capture: true });
    removeEventListener("click", this.onGesture, { capture: true });
    removeEventListener("keydown", this.onGesture, { capture: true });
  }

  /** The visitor's attention (pointer, keys, wheel) feeds the ten-minute settle while the sound plays. */
  private listen(on: boolean): void {
    if (on === this.listening) return;
    this.listening = on;
    for (const t of ATTENTION_EVENTS) {
      if (on) addEventListener(t, this.onInput, { capture: true, passive: true });
      else removeEventListener(t, this.onInput, { capture: true });
    }
  }

  /** Must run inside a user gesture: the context is created (once per mount) and resumed synchronously here. */
  private start(): void {
    if (this.disposed) return;
    this.stopped = false;
    this.cancelStop();
    let ac = this.ac;
    if (!ac) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      try {
        if (!Ctor) throw new Error("Audio unavailable");
        // the hardware rate (no sampleRate option: resampling a whole graph costs more than it saves)
        ac = new Ctor({ latencyHint: "playback" });
      } catch { this.failed = true; this.emit(); return; }
      this.ac = ac;
      ac.addEventListener("statechange", this.onState);
    }
    this.resumeContext(ac);
    if (this.amb) this.amb.fadeIn();
    else if (!this.starting) this.load(ac);
  }

  /** Loads the synth and its world reader (lazy chunks) and builds the ambience on `ac`. */
  private load(ac: AudioContext): void {
    const generation = this.generation;
    this.starting = true;
    const graph = Promise.all([import("./ambience"), import("./feed")]).then(([{ Ambience }, { Feeder }]) => {
      if (generation !== this.generation || this.ac !== ac || ac.state === "closed") return;
      this.starting = false;
      this.amb = new Ambience(ac, {
        paused: document.hidden || ac.state !== "running" || this.failed,
        volumeStep: this.prefs.volume, modeGates: this.modeGates(),
        onBedsFailed: () => {
          if (this.ac !== ac || this.disposed) return;
          this.teardown();
          this.failed = true;
          this.emit();
        },
      });
      this.feeder = new Feeder(this.ctx, this.amb, {
        onLampNote: (ev) => this.forwardLamp(ev),
        onCivicRipple: (kind, pan, level) => this.forwardCivic(kind, pan, level),
        onRecovery: () => this.forwardRecovery(),
        onBonsho: (level, pan) => this.forwardBonsho(level, pan),
        musicOn: () => !!this.music && hasMusic(this.mode),
      }, this.visit);
      this.lastInput = performance.now();
      this.applyPrefs();
      this.reconcile();
    }).catch(() => {
      if (generation !== this.generation) return;
      this.teardown();
      this.failed = true;
      this.emit();
    });
    this.tune(graph);
    this.emit();
  }

  private resumeContext(ac: AudioContext): void {
    const transition = ++this.transition;
    // Invoke before any await/import so a retry retains the trusted gesture.
    try {
      this.contextTask = (document.hidden ? ac.suspend() : ac.resume()).catch(() => {
        if (this.ac === ac && transition === this.transition) this.failed = true;
      }).finally(() => { if (this.ac === ac && transition === this.transition) this.reconcile(); });
    } catch { if (this.ac === ac && transition === this.transition) this.failed = true; }
    this.reconcile();
  }

  private startPolling(): void {
    if (!this.disposed && this.on && this.amb && this.ac?.state === "running" && !this.failed && !document.hidden && !this.poll) {
      this.poll = window.setInterval(() => this.feed(), 250);
    }
  }

  private pausePolling(): void {
    clearInterval(this.poll); this.poll = 0;
  }

  /** World → sound (feed.ts), four times a second; the music hears the hour, the season and the weather. */
  private feed(): void {
    if (!this.amb || this.disposed || this.failed || this.ac?.state !== "running" || document.hidden) return;
    const i = this.feeder?.feed((performance.now() - this.lastInput) / 1000);
    if (i) this.music?.set(musicStateOf(i));
    // the Matsukaze formant sings in the music's live chapter key: its tonic folded into 900–1800 Hz (D6 · 2^(k/12))
    const pc = this.music && hasMusic(this.mode) ? this.music.director?.tonicAt?.(this.amb.ac.currentTime) : undefined;
    const k = pc === undefined || !Number.isFinite(pc) ? Number.NaN : (((pc - 2) % 12) + 12) % 12;
    const hz = 1174.66 * 2 ** (k / 12);
    const formant = hz >= 1800 ? hz / 2 : hz;
    if (!Object.is(formant, this.formantHz)) { this.formantHz = formant; this.amb.setMusicFormantHz?.(formant); }
    const cues = this.feeder?.cues;
    const key = cues ? Object.entries(cues).map(([id, c]) => `${id}${c.status}${c.ageSec === null ? "" : Math.floor(c.ageSec / 60)}`).join() : "";
    if (key !== this.cuesKey) { this.cuesKey = key; this.emit(); }
  }

  private cancelStop(): void {
    this.fading = false;
    const t = this.stopTimers;
    if (!t) return;
    clearTimeout(t.fade); clearTimeout(t.trim); clearTimeout(t.close);
    this.stopTimers = null;
  }

  /**
   * The visitor turned the sound off: fade STOP_FADE_MS, pause every JS clock, then SUSPEND the context (never
   * close it here). A minute later the ambience trims its idle PCM; ten minutes later everything is released.
   * Turning the sound back on before then cancels both and resumes the same context.
   */
  stop(): void {
    if (this.disposed) return;
    this.invalidateLoads();
    this.transition++;
    this.disarm();
    this.pausePolling();
    this.listen(false);
    this.failed = false;
    this.musicFailed = false;
    this.stopped = true;
    // the music is released now, whatever the mode (the master fade covers it); the ambience, its beds and the bank stay
    this.tune();
    const ac = this.ac;
    if (!ac) { this.emit(); return; }
    this.cancelStop();
    const running = ac.state === "running" && !document.hidden;
    this.fading = running;
    if (running) this.amb?.fadeOut(STOP_FADE_MS / 1000);
    else this.closeGate();
    this.amb?.pause();
    const idle = () => !this.on || this.stopped;
    const fade = window.setTimeout(() => {
      this.fading = false;
      if (idle() && this.ac === ac) this.suspend(ac);
    }, running ? STOP_FADE_MS : 0);
    const trim = window.setTimeout(() => { if (idle()) this.amb?.trim(); }, TRIM_AFTER_MS);
    const close = window.setTimeout(() => { if (idle()) this.teardown(); }, CLOSE_AFTER_MS);
    this.stopTimers = { fade, trim, close };
    this.emit();
  }

  /** Releases the ambience, the music, the feeder and the context, at once and without a fade. */
  private teardown(): void {
    this.invalidateLoads();
    this.silenceRetiringMusic(true);
    this.transition++;
    this.cancelStop();
    this.pausePolling();
    this.listen(false);
    this.feeder?.dispose(); this.feeder = null;
    const amb = this.amb, ac = this.ac, music = this.music;
    this.amb = null; this.ac = null; this.music = null;
    if (amb) {
      amb.onAnniversary = null;
      amb.onBonsho = null;
      amb.onLampNote = null;
      amb.onCivicRipple = null;
    }
    this.nowSounding = "";
    this.failed = false;
    this.musicFailed = false;
    ac?.removeEventListener("statechange", this.onState);
    if (music) void music.dispose(false).catch(() => undefined);
    if (amb) void amb.dispose(false).catch(() => undefined);
    if (ac && ac.state !== "closed") void ac.close().catch(() => undefined);
    this.emit();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ignoreNextPointerUp = false;
    this.disarm();
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.teardown();
    this.listeners.clear();
    if (this.ctx.services.get("sound") === this) this.ctx.services.delete("sound");
  }
}

/** One controller per engine (kept in ctx.services as 'sound'). */
export function getSoundController(ctx: EngineContext): SoundController {
  let c = ctx.services.get("sound");
  if (!c) { c = new Controller(ctx); ctx.services.set("sound", c); }
  return c;
}
