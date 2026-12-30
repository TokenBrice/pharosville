/**
 * The harbour's 4-bus graph.
 *
 *   ambienceIn → HPF 45 → PK 561 (pocket) → PK 3350 (fatigue) → snow shelf 2500 → staleVeil → duckA → ambienceFader ─┬→ masterSum
 *                                                                                                     └→ ambienceAirSend → Air
 *   musicIn → lowShelf 160 0 dB → staleVeil → attnTrim → duckM → musicFader ─┬→ masterSum
 *                                                                             └→ musicAirSend → Air
 *   musicLayers → dry gains → musicIn, wet gains → mirrored veil/attention/duck/fader → Air
 *   cueIn → worldCueFader ─┬→ masterSum
 *                          └→ cueAirSend → Air
 *   uiIn → HPF 120 → uiFoleyFader → masterSum                    (always dry, never ducked)
 *   (input.air: a cue's own wet send straight into the Air, e.g. the titan's conch; null without a live Air)
 *   Air.output → masterSum
 *   masterSum → OutputStage → Limiter → userVolume → fadeGate → destination
 *
 * Every Air send is taken post-EQ, post-duck and post-balance (from the bus fader), never per voice, so a duck
 * or a balance change moves a bus's dry and wet together. Faders carry the balance mode.
 *
 * `taps` are post-fader stereo points for stem probes: `wireStemProbe` splits each into an
 * OfflineAudioContext(10) destination as [master, music, ambience, cue, air] × [L, R].
 */

import { createHighpass, createHighShelf, createLowpass, createLowShelf, createPeaking } from "./filters";
import { DuckScheduler, type EnvelopePoint } from "./duck";
import { AIR_ROOM_STILL_TAU_SEC, AIR_ROOM_TAU_SEC, HarbourAir, type AirMode } from "./harbour-air";
import { Limiter, type LimiterMode } from "./limiter";
import {
  AIR_SENDS, BALANCE, dbToGain, DUCK_TABLE, FATIGUE_DB, FATIGUE_HZ, FATIGUE_Q, POCKET_HZ, POCKET_IDLE_DB,
  MUSIC_LAYER_SENDS, POCKET_PHRASE_DB, POCKET_Q, SNOW_SHELF_DB, SNOW_SHELF_HZ, VOLUME_DEFAULT_STEP, volumeGain,
  type BalanceMode, type DuckKind, type MusicLayerName, type OutputMode,
} from "./mix";
import { OutputStage } from "./output-stage";

export const FADER_TAU_SEC = 0.3;
export const VEIL_OPEN_HZ = 22_000;
export const VEIL_FOG_TOP_HZ = 3200;
export const VEIL_FOG_BOTTOM_HZ = 2200;
export const VEIL_TAU_SEC = 2;
export const DUCK_SPLICE_SEC = 0.02;
/** A faulted limiter's gate dip: down over 5 ms, back up to the gate's intended level over 250 ms. */
export const FALLBACK_DIP_SEC = 0.005;
export const FALLBACK_RISE_SEC = 0.25;

export type MusicLayerInputs = Readonly<Record<MusicLayerName, AudioNode>>;

export interface AudioGraphOptions {
  /** Where the graph ends; null leaves fadeGate unconnected (stem probes pull through `taps`). */
  readonly destination?: AudioNode | null;
  readonly outputMode?: OutputMode;
  readonly volumeStep?: number;
  readonly balance?: BalanceMode;
  readonly seed?: number;
  readonly waitForWorklet?: boolean;
  readonly skipAir?: boolean;
  /** Offline/manual: the native Air bakes both IRs now (default: true on an OfflineAudioContext). */
  readonly manual?: boolean;
}

export interface AudioTaps {
  readonly master: AudioNode;
  readonly music: AudioNode;
  readonly ambience: AudioNode;
  readonly cue: AudioNode;
  readonly air: AudioNode;
}
export const STEM_ORDER = ["master", "music", "ambience", "cue", "air"] as const;

/** A reading that is not a number rests at 0: AudioParam setters throw on NaN and Infinity. */
const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);

/**
 * Stale/fog veil cutoff, continuous in both inputs: open (22 kHz) until fog 0.2, log-glide to 3.2 kHz by fog
 * 0.4, then on to 2.2 kHz at fog 1; feed staleness (0..1) independently closes it toward 3.2 kHz.
 */
export function veilHz(fog: number, stale: number, sampleRate: number): number {
  const open = Math.min(VEIL_OPEN_HZ, sampleRate * 0.49);
  if (!Number.isFinite(fog)) fog = 0;
  const logLerp = (a: number, b: number, x: number) => a * (b / a) ** clamp01(x);
  const fogHz = fog <= 0.4
    ? logLerp(open, VEIL_FOG_TOP_HZ, (fog - 0.2) / 0.2)
    : logLerp(VEIL_FOG_TOP_HZ, VEIL_FOG_BOTTOM_HZ, (fog - 0.4) / 0.6);
  return Math.min(fogHz, logLerp(open, VEIL_FOG_TOP_HZ, stale));
}

export function createAudioGraph(ac: BaseAudioContext, options: AudioGraphOptions = {}) {
  const gain = (v = 1) => { const g = ac.createGain(); g.gain.value = v; return g; };
  const chain = (...nodes: AudioNode[]) => { for (let i = 0; i < nodes.length - 1; i++) nodes[i]!.connect(nodes[i + 1]!); };
  const balanceMode: BalanceMode = options.balance ?? "balanced";
  let balance = BALANCE[balanceMode];

  const masterSum = gain();
  const air = options.skipAir ? null : new HarbourAir(ac, {
    ...(options.manual !== undefined ? { manual: options.manual } : {}),
    ...(options.waitForWorklet !== undefined ? { waitForWorklet: options.waitForWorklet } : {}),
  });
  const airIn = air && !air.bypassed ? air.input : null;
  const airReady = air?.ready ?? Promise.resolve<AirMode>("native");

  // ambience bus
  const ambienceIn = gain();
  const ambHpf = createHighpass(ac, 45);
  const pocket = createPeaking(ac, POCKET_HZ, POCKET_Q, POCKET_IDLE_DB);
  const fatigue = createPeaking(ac, FATIGUE_HZ, FATIGUE_Q, FATIGUE_DB);
  const snowShelf = createHighShelf(ac, SNOW_SHELF_HZ, 0);
  const ambVeil = createLowpass(ac, Math.min(VEIL_OPEN_HZ, ac.sampleRate * 0.49));
  const duckA = gain();
  const ambienceFader = gain(dbToGain(balance.ambienceDb));
  const ambienceAirSend = gain(AIR_SENDS.ambience);
  chain(ambienceIn, ambHpf, pocket, fatigue, snowShelf, ambVeil, duckA, ambienceFader, masterSum);

  // music bus
  const musicIn = gain();
  const musicShelf = createLowShelf(ac, 160, 0);
  const musicVeil = createLowpass(ac, Math.min(VEIL_OPEN_HZ, ac.sampleRate * 0.49));
  const attnTrim = gain();
  const duckM = gain();
  const musicFader = gain(dbToGain(balance.musicDb));
  const musicAirSend = gain(AIR_SENDS.music);
  chain(musicIn, musicShelf, musicVeil, attnTrim, duckM, musicFader, masterSum);

  // The layer sends follow the same automation as the dry music bus. The dry
  // gains also feed musicAirSend through musicIn. Subtract that contribution
  // once on the mirrored path so each layer reaches Air at its specified wet
  // gain, and the legacy send cannot leak unfiltered bass around the HPF.
  const wetBus = airIn ? {
    input: gain(), shelf: createLowShelf(ac, 160, 0), veil: createLowpass(ac, musicVeil.frequency.value), attention: gain(),
    duck: gain(), fader: gain(dbToGain(balance.musicDb)), subtractDry: gain(-AIR_SENDS.music),
  } : null;
  if (airIn && wetBus) {
    chain(wetBus.subtractDry, wetBus.input, wetBus.shelf, wetBus.veil, wetBus.attention, wetBus.duck, wetBus.fader, airIn);
  }
  const layerNodes: AudioNode[] = [];
  const layer = (name: MusicLayerName) => {
    const send = MUSIC_LAYER_SENDS[name];
    const input = gain(), dry = gain(send.dry);
    layerNodes.push(input, dry);
    chain(input, dry, musicIn);
    if (wetBus) {
      dry.connect(wetBus.subtractDry);
      const wet = gain(send.wet);
      layerNodes.push(wet);
      if (name === "bass") {
        const hp = createHighpass(ac, 180);
        layerNodes.push(hp);
        chain(input, wet, hp, wetBus.input);
      } else chain(input, wet, wetBus.input);
    }
    return input;
  };
  const musicLayers: MusicLayerInputs = { pad: layer("pad"), lead: layer("lead"), accomp: layer("accomp"), bass: layer("bass") };

  // world cue bus
  const cueIn = gain();
  const worldCueFader = gain();
  const cueAirSend = gain(AIR_SENDS.cue);
  chain(cueIn, worldCueFader, masterSum);

  // ui/foley bus: dry, never ducked
  const uiIn = gain();
  const uiHpf = createHighpass(ac, 120);
  const uiFoleyFader = gain();
  chain(uiIn, uiHpf, uiFoleyFader, masterSum);

  if (air && airIn) {
    ambienceFader.connect(ambienceAirSend);
    musicFader.connect(musicAirSend);
    worldCueFader.connect(cueAirSend);
    ambienceAirSend.connect(airIn);
    musicAirSend.connect(airIn);
    cueAirSend.connect(airIn);
    air.output.connect(masterSum);
  }

  // master chain
  const output = new OutputStage(ac, options.outputMode ?? "speakers");
  const fadeGate = gain(1);
  /** Where the gate is meant to be (a fade-out's 0, a fade-in's or an on-ramp's 1): a fallback restores it. */
  let gateTarget = 1;
  /** The gate's own trajectory: `cancelScheduledValues` reverts `.value` in some engines, so a splice never reads it. */
  let gate = { from: 1, to: 1, start: 0, duration: 0, exp: false };
  const levelAt = (at: number) => {
    const { from, to, start, duration, exp } = gate;
    if (at >= start + duration) return to;
    const x = clamp01((at - start) / duration);
    return exp ? from * (to / from) ** x : from + (to - from) * x;
  };
  const fadeGateTo = (level: number, seconds: number, t: number) => {
    const g = fadeGate.gain, from = levelAt(t);
    gateTarget = level;
    gate = { from, to: level, start: t, duration: seconds, exp: false };
    g.cancelScheduledValues(t);
    g.setValueAtTime(from, t);
    g.linearRampToValueAtTime(level, t + seconds);
  };
  const limiter = new Limiter(ac, {
    ...(options.waitForWorklet !== undefined ? { waitForWorklet: options.waitForWorklet } : {}),
    onFallback: () => {
      // a faulted worklet just went silent: dip the gate over 5 ms (never a step), then ease back to where it
      // was meant to be (never to unity unconditionally: a fade-out stays out)
      const t = ac.currentTime;
      const g = fadeGate.gain;
      const rise = t + FALLBACK_RISE_SEC;
      const end = gate.start + gate.duration;
      g.cancelScheduledValues(t);
      g.setValueAtTime(levelAt(t), t);
      g.linearRampToValueAtTime(0, t + FALLBACK_DIP_SEC);
      g.linearRampToValueAtTime(gate.exp ? levelAt(rise) : gateTarget, rise);
      if (gate.exp && rise < end) {
        if (rise < gate.start) g.setValueAtTime(gate.from, gate.start);
        g.exponentialRampToValueAtTime(gateTarget, end);
      } else gate = { from: 0, to: gateTarget, start: t + FALLBACK_DIP_SEC, duration: FALLBACK_RISE_SEC - FALLBACK_DIP_SEC, exp: false };
    },
  });
  const userVolume = gain(volumeGain(options.volumeStep ?? VOLUME_DEFAULT_STEP));
  chain(masterSum, output.input);
  chain(output.output, limiter.input);
  chain(limiter.output, userVolume, fadeGate);
  const destination = options.destination === undefined ? ac.destination : options.destination;
  if (destination) fadeGate.connect(destination);

  const airTap: AudioNode = air ? air.output : gain(0);
  const taps: AudioTaps = { master: fadeGate, music: musicFader, ambience: ambienceFader, cue: worldCueFader, air: airTap };

  const duckers = { music: new DuckScheduler(), ambience: new DuckScheduler() };

  const glide = (p: AudioParam, v: number, t: number, tau = FADER_TAU_SEC) => {
    p.cancelScheduledValues(t);
    p.setTargetAtTime(v, t, tau);
  };

  const applyDucks = () => {
    const now = ac.currentTime;
    const t0 = now + DUCK_SPLICE_SEC;
    const out: { music: EnvelopePoint[]; ambience: EnvelopePoint[] } = { music: [], ambience: [] };
    for (const [which, node] of [["music", duckM], ["ambience", duckA]] as const) {
      const d = duckers[which];
      d.prune(now - 60);
      const horizon = Math.max(0, d.settlesAt - t0) + 0.05;
      out[which] = d.apply(node.gain, now, t0, horizon);
      if (which === "music" && wetBus) {
        d.apply(wetBus.duck.gain, now, t0, horizon);
      }
    }
    return out;
  };

  let disposed = false;
  return {
    ac,
    input: { ambience: ambienceIn, music: musicIn, musicLayers, cue: cueIn, ui: uiIn, air: airIn } as const,
    nodes: {
      masterSum, ambHpf, pocket, fatigue, snowShelf, ambVeil, duckA, ambienceFader, ambienceAirSend,
      musicShelf, musicVeil, attnTrim, duckM, musicFader, musicAirSend, worldCueFader, cueAirSend,
      musicWetIn: wetBus?.input ?? null, musicWetShelf: wetBus?.shelf ?? null, musicWetVeil: wetBus?.veil ?? null, musicWetAttn: wetBus?.attention ?? null,
      musicWetDuck: wetBus?.duck ?? null, musicWetFader: wetBus?.fader ?? null,
      uiHpf, uiFoleyFader, userVolume, fadeGate,
    },
    air,
    output,
    limiter,
    taps,
    duckers,
    get airReady(): Promise<AirMode> { return airReady; },
    get airMode(): AirMode { return air?.mode ?? "native"; },
    get limiterReady(): Promise<LimiterMode> { return limiter.ready; },
    get limiterMode(): LimiterMode { return limiter.mode; },
    get panScale(): number { return output.panScale; },
    /** PCM for the delay lines or both native IRs, baked or not. */
    get bytes(): number { return air?.bytes ?? 0; },
    /** PCM the Air holds right now (a lazy lane not yet baked holds none). */
    get heldBytes(): number { return air?.heldBytes ?? 0; },
    get gateTarget(): number { return gateTarget; },

    setVolumeStep(step: number, t = ac.currentTime) {
      const g = userVolume.gain, v = volumeGain(step);
      g.cancelScheduledValues(t);
      if (v === 0) g.setValueAtTime(0, t);
      else g.setTargetAtTime(v, t, 0.05);
    },
    setBalance(mode: BalanceMode, t = ac.currentTime) {
      balance = BALANCE[mode];
      glide(musicFader.gain, dbToGain(balance.musicDb), t);
      if (wetBus) glide(wetBus.fader.gain, dbToGain(balance.musicDb), t);
      glide(ambienceFader.gain, dbToGain(balance.ambienceDb), t);
    },
    setOutputMode(mode: OutputMode, t = ac.currentTime) { output.setMode(mode, t); },
    setSnow(rendered: number, t = ac.currentTime) { glide(snowShelf.gain, SNOW_SHELF_DB * clamp01(rendered), t, 1.5); },
    /** 0 = idle pocket (−4 dB), 1 = a phrase sounding (−7 dB). */
    setPocket(phrase: number, t = ac.currentTime) {
      glide(pocket.gain, POCKET_IDLE_DB + (POCKET_PHRASE_DB - POCKET_IDLE_DB) * clamp01(phrase), t, 0.8);
    },
    setAttention(gainLinear: number, t = ac.currentTime) {
      const v = Number.isFinite(gainLinear) ? Math.max(0, gainLinear) : 1;
      glide(attnTrim.gain, v, t, 0.5);
      if (wetBus) glide(wetBus.attention.gain, v, t, 0.5);
    },
    /** Zoom → Air geography: the ambience's Air send alone glides (τ 0.6 s), clamped to [0, 0.5]. */
    setAmbienceAirSend(send: number, t = ac.currentTime) {
      glide(ambienceAirSend.gain, Math.max(0, Math.min(0.5, Number.isFinite(send) ? send : AIR_SENDS.ambience)), t, 0.6);
    },
    /** Weather/mood: Air crossfade and the veil. `stale` (0..1) is the feed's staleness. */
    setMood(m: { night: number; fog: number; rain: number; stale?: number; place?: number; enclosure?: number; still?: boolean }, t = ac.currentTime) {
      air?.setMood(m.night, m.fog, m.rain, t);
      if (m.place !== undefined || m.enclosure !== undefined) air?.setRoom(m.place ?? 0, m.enclosure ?? 0.5, t, m.still ? AIR_ROOM_STILL_TAU_SEC : AIR_ROOM_TAU_SEC);
      const hz = veilHz(m.fog, m.stale ?? 0, ac.sampleRate);
      glide(ambVeil.frequency, hz, t, VEIL_TAU_SEC);
      glide(musicVeil.frequency, hz, t, VEIL_TAU_SEC);
      if (wetBus) glide(wetBus.veil.frequency, hz, t, VEIL_TAU_SEC);
    },
    /**
     * Schedules a preset duck starting at `at` and held for `holdSec` past its attack. A duck never starts
     * before the splice point (now + DUCK_SPLICE_SEC): one asked for "now" would otherwise already be partway
     * down its attack at the splice, and the param would step there.
     */
    duck(kind: DuckKind, at: number, holdSec = 0) {
      const p = DUCK_TABLE[kind];
      at = Math.max(Number.isFinite(at) ? at : 0, ac.currentTime + DUCK_SPLICE_SEC);
      const until = at + p.attack + (holdSec > 0 && holdSec < Infinity ? holdSec : 0);
      if (p.musicDb < 0) duckers.music.schedule({ from: at, until, depthDb: p.musicDb, attack: p.attack, release: p.release });
      if (p.ambienceDb < 0) duckers.ambience.schedule({ from: at, until, depthDb: p.ambienceDb, attack: p.attack, release: p.release });
      return applyDucks();
    },
    fadeIn(seconds = 0.6, t = ac.currentTime) { fadeGateTo(1, seconds, t); },
    fadeOut(seconds = 0.4, t = ac.currentTime) { fadeGateTo(0, seconds, t); },
    /** Hold the gate at `level` now (an on-ramp's floor before it starts); its intended level stays `target`. */
    holdGate(level: number, target = gateTarget) {
      level = clamp01(level);
      gate = { from: level, to: level, start: 0, duration: 0, exp: false };
      gateTarget = target;
      const g = fadeGate.gain;
      g.cancelScheduledValues(ac.currentTime);
      g.value = level;
    },
    /** The on-ramp: the gate rises dB-linearly from `from` to unity over `seconds` from `t`. */
    rampGate(from: number, seconds: number, t = ac.currentTime) {
      gateTarget = 1;
      const g = fadeGate.gain;
      g.cancelScheduledValues(t);
      const floor = Math.max(1e-6, clamp01(from));
      gate = { from: floor, to: 1, start: t, duration: Math.max(0, seconds), exp: true };
      g.setValueAtTime(floor, t);
      g.exponentialRampToValueAtTime(1, t + seconds);
    },
    /** A hidden or switched-off harbour does no background work (the Air's IR bake and the limiter's poll wait). */
    setPaused(paused: boolean) { if (!disposed) { air?.setPaused(paused); limiter.setPaused(paused); } },
    tick(t = ac.currentTime) { air?.tick(t); },
    dispose() {
      if (disposed) return;
      disposed = true;
      limiter.dispose();
      output.dispose();
      air?.dispose();
      const all: AudioNode[] = [
        ...layerNodes, ...(wetBus ? Object.values(wetBus) : []),
        masterSum, ambienceIn, ambHpf, pocket, fatigue, snowShelf, ambVeil, duckA, ambienceFader, ambienceAirSend,
        musicIn, musicShelf, musicVeil, attnTrim, duckM, musicFader, musicAirSend, cueIn, worldCueFader, cueAirSend,
        uiIn, uiHpf, uiFoleyFader, userVolume, fadeGate, airTap,
      ];
      for (const n of all) { try { n.disconnect(); } catch { /* ignore */ } }
    },
  };
}

export type AudioGraph = ReturnType<typeof createAudioGraph>;

/**
 * Wires the graph's five stereo taps into a 10-channel context destination via ChannelSplitter(2) →
 * ChannelMerger(10): channels [2i, 2i+1] = STEM_ORDER[i] L/R.
 */
export function wireStemProbe(ac10: BaseAudioContext, taps: AudioTaps) {
  // ten discrete channels: never let the destination down-mix (or up-mix) the stems as "speakers"
  const dest = ac10.destination as AudioNode & { channelCount: number; channelCountMode: ChannelCountMode; channelInterpretation: ChannelInterpretation };
  try { dest.channelCount = 10; } catch { /* a destination whose count is fixed by its context */ }
  try { dest.channelCountMode = "explicit"; } catch { /* read-only on this implementation */ }
  try { dest.channelInterpretation = "discrete"; } catch { /* read-only on this implementation */ }
  const merger = ac10.createChannelMerger(10);
  const splitters: ChannelSplitterNode[] = [];
  STEM_ORDER.forEach((name, i) => {
    const sp = ac10.createChannelSplitter(2);
    taps[name].connect(sp);
    sp.connect(merger, 0, 2 * i);
    sp.connect(merger, 1, 2 * i + 1);
    splitters.push(sp);
  });
  merger.connect(ac10.destination);
  return {
    merger,
    order: STEM_ORDER,
    dispose() {
      for (const sp of splitters) { try { sp.disconnect(); } catch { /* ignore */ } }
      try { merger.disconnect(); } catch { /* ignore */ }
    },
  };
}
