import type { EngineContext } from "../engine/types";
import { worldToday } from "../model/anniversary";
import type { AmbienceInputs, Ambience, CueName } from "./ambience";
import type { SelectFoley, ShipClass } from "./engine/ui-foley";
import type { Feeder } from "./feed";
import type { LampEvent } from "./lamp-wave";
import type { Music, MusicStateInput } from "./music";

/**
 * The opt-in sound switch (D13). Off by default; the visitor's choice is remembered per browser. The speaker's
 * one-click toggle opens the harbour WITH its music for a fresh visitor (Phase 2A, decision #1); a returning
 * visitor who chose the ambience alone keeps exactly that.
 *
 * Autoplay: the page's Permissions-Policy denies autoplay, so the AudioContext is only ever created inside a
 * user gesture: the toggle's own click, or — when the visitor left sound on last time — their first
 * click / key press on this visit. The synth (ambience.ts) and its world reader (feed.ts) are loaded lazily on
 * that first start; the music (music.ts) only when the visitor picks it.
 */

const KEY = "harbour.sound";
/** The music's own remembered choice (D-7): off unless the visitor picked "ambient sound and music". */
const MUSIC_KEY = "harbour.music";

/** The three sound states: off → the ambience → the ambience with music. */
export type SoundMode = "off" | "ambient" | "music";
export type SoundStatus = "off" | "starting" | "playing" | "paused" | "unavailable";
export interface SoundSnapshot {
  readonly mode: SoundMode;
  readonly status: SoundStatus;
  readonly musicFailed?: boolean;
  /** What the music is playing ("Title · subtitle"), only while the music plays. */
  readonly nowSounding?: string;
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
  /** A vessel was selected (size class + peg truth): a no-op unless the sound is playing. */
  selectShip?(opts: ShipSelectOptions): void;
  /** Engine-owned teardown: removes listeners and releases audio immediately, without changing the choice. */
  dispose(): void;
}

/** Inputs that count as watching (pointer moves included: a hand on the mouse is attention). */
const ATTENTION_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel"] as const;


function readChoice(): SoundMode {
  try {
    if (localStorage.getItem(KEY) !== "on") return "off";
    return localStorage.getItem(MUSIC_KEY) === "on" ? "music" : "ambient";
  } catch { return "off"; }
}
function writeChoice(mode: SoundMode): void {
  try {
    localStorage.setItem(KEY, mode !== "off" ? "on" : "off");
    if (mode !== "off") localStorage.setItem(MUSIC_KEY, mode === "music" ? "on" : "off");
  } catch { /* private window: not remembered */ }
}

/**
 * What the speaker turns on: the remembered ambience-only choice of an ACTIVE visitor stays ambience (no
 * surprise music); everyone else, fresh or off, gets the harbour with its music.
 */
export function initialLastOn(mode: SoundMode): SoundMode { return mode === "ambient" ? "ambient" : "music"; }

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
class Controller implements SoundController {
  mode = readChoice();
  /** the last sound chosen this visit (or remembered), for the speaker's one-click toggle */
  private lastOn: SoundMode = initialLastOn(this.mode);
  private amb: Ambience | null = null;
  private music: Music | null = null;
  private musicLoading = false;
  private musicFailed = false;
  private nowSounding = "";
  private ac: AudioContext | null = null;
  private poll = 0;
  private starting = false;
  private failed = false;
  snapshot: SoundSnapshot = { mode: this.mode, status: this.on ? "paused" : "off" };
  private feeder: Feeder | null = null;
  private contextTask: Promise<void> = Promise.resolve();
  private transition = 0;
  private disposed = false;
  /** stop() ran and no start() since: the soft stop's trim and close may proceed */
  private stopped = false;
  /** the soft stop's pending steps: the end of its fade (suspend), the idle trim, the final close */
  private stopTimers: { fade: number; trim: number; close: number } | null = null;
  private listening = false;
  private readonly listeners = new Set<() => void>();
  private lastInput = 0;
  private readonly onInput = () => { this.lastInput = performance.now(); };
  private readonly onGesture = () => { if (this.on) this.retry(); };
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
    const status: SoundStatus = !this.on ? "off" : this.failed || this.ac?.state === "closed" ? "unavailable"
      : this.starting ? "starting" : this.amb && !this.stopped && this.ac?.state === "running" && !document.hidden ? "playing" : "paused";
    const musicFailed = this.mode === "music" && this.musicFailed;
    const nowSounding = this.mode === "music" && status === "playing" && this.music ? this.nowSounding : "";
    if (this.snapshot.mode === this.mode && this.snapshot.status === status && !!this.snapshot.musicFailed === musicFailed
      && (this.snapshot.nowSounding ?? "") === nowSounding) return;
    this.snapshot = { mode: this.mode, status, ...(musicFailed ? { musicFailed: true } : {}), ...(nowSounding ? { nowSounding } : {}) };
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
      if (this.on && !this.failed && state === "suspended" && !document.hidden) this.arm();
      if (this.failed && state === "running") {
        const ac = this.ac!;
        void ac.suspend().then(() => {
          // A late failure suspension must not defeat a newer successful gesture.
          if (this.ac === ac && !this.failed && !document.hidden) this.onVisibility();
        }).catch(() => undefined);
      }
    }
    this.emit();
  }

  retry(): void {
    if (this.disposed || !this.on) return;
    const musicOnly = this.playing && this.musicFailed;
    if (this.ac?.state === "closed") this.teardown();
    this.failed = false;
    this.musicFailed = false;
    if (!musicOnly) this.start();
    this.tune();
    this.emit();
  }

  toggle(): void { this.setMode(this.on ? "off" : this.lastOn); }

  setMode(mode: SoundMode): void {
    if (this.disposed) return;
    if (mode === this.mode) { if (this.on && (!this.playing || this.musicFailed)) this.retry(); return; }
    this.mode = mode;
    if (mode !== "off") this.lastOn = mode;
    writeChoice(mode);
    if (mode === "off") this.stop();
    else this.retry();
    this.emit();
  }

  /** The music follows the choice: loaded (its own lazy chunk) once the ambience runs, released when not wanted. */
  private tune(): void {
    if (this.mode !== "music" || this.disposed || this.stopped) {
      const m = this.music; this.music = null;
      this.nowSounding = "";
      this.wireRitualHooks();
      if (m) void m.dispose(!this.disposed && !document.hidden);
      return;
    }
    const amb = this.amb, ac = this.ac;
    if (!amb || !ac || this.music || this.musicLoading || this.musicFailed) return;
    this.musicLoading = true;
    void import("./music").then(({ Music, daySeed }) => {
      this.musicLoading = false;
      const currentAmb = this.amb, currentAc = this.ac;
      if (this.disposed || this.stopped || this.mode !== "music" || !currentAmb || !currentAc || currentAc.state === "closed" || this.music) return;
      this.nowSounding = "";
      this.music = new Music(currentAc, currentAmb.musicIn(), daySeed(worldToday()), {
        voices: currentAmb.engine.voices,
        kentoEnabled: true,
        onPhraseActive: (active, at) => currentAmb.setPhraseActive(active, at),
        onNowSounding: (label) => { this.nowSounding = label; this.emit(); },
      });
      this.wireRitualHooks();
      this.reconcile();
    }).catch(() => {
      this.musicLoading = false;
      if (!this.disposed && this.mode === "music") { this.musicFailed = true; this.emit(); }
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
    amb.onLampNote = (freqHz, pan, vel, at) => { music.triggerLampNote(freqHz, pan, vel, at); };
    amb.onCivicRipple = (kind, pan, level, at) => { music.triggerCivicRipple(kind, pan, level, at); };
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
    // structural test doubles may omit the Phase 3 foley surface; the retired gun falls back to a no-op cue
    if (name === "evening-gun" || typeof this.amb.panelCue !== "function") this.amb.cue(name);
    else this.amb.panelCue(name, this.finalRel(), this.music?.clock.scale);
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
    this.starting = true;
    this.emit();
    void Promise.all([import("./ambience"), import("./feed")]).then(([{ Ambience }, { Feeder }]) => {
      if (this.ac !== ac || this.disposed || this.amb) return;
      this.starting = false;
      // switched off while loading: the next toggle-on builds it
      if (!this.on) { this.emit(); return; }
      this.amb = new Ambience(ac, { paused: document.hidden || ac.state !== "running" || this.failed });
      this.feeder = new Feeder(this.ctx, this.amb, {
        onLampNote: (ev) => this.forwardLamp(ev),
        onCivicRipple: (kind, pan, level) => this.forwardCivic(kind, pan, level),
        onRecovery: () => this.forwardRecovery(),
        onBonsho: (level, pan) => this.forwardBonsho(level, pan),
      });
      this.lastInput = performance.now();
      this.tune();
      this.reconcile();
    }).catch(() => {
      if (this.ac !== ac) return;
      this.teardown();
      this.failed = true;
      this.emit();
    });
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
  }

  private cancelStop(): void {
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
    if (running) this.amb?.fadeOut(STOP_FADE_MS / 1000);
    this.amb?.pause();
    const idle = () => !this.on || this.stopped;
    const fade = window.setTimeout(() => {
      if (!idle() || this.ac !== ac || ac.state === "closed") return;
      void ac.suspend().catch(() => undefined);
    }, running ? STOP_FADE_MS : 0);
    const trim = window.setTimeout(() => { if (idle()) this.amb?.trim(); }, TRIM_AFTER_MS);
    const close = window.setTimeout(() => { if (idle()) this.teardown(); }, CLOSE_AFTER_MS);
    this.stopTimers = { fade, trim, close };
    this.emit();
  }

  /** Releases the ambience, the music, the feeder and the context, at once and without a fade. */
  private teardown(): void {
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
    this.starting = false;
    this.failed = false;
    this.musicFailed = false;
    ac?.removeEventListener("statechange", this.onState);
    if (music) void music.dispose(false);
    if (amb) void amb.dispose(false);
    if (ac && ac.state !== "closed") void ac.close().catch(() => undefined);
    this.emit();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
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
