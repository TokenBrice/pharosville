/**
 * Scale-locked tactile UI foley (Phase 3), 0 B PCM beyond one 40 ms @ 16 kHz noise grain (2,560 B) per context.
 * Everything goes dry into the ui bus (never ducked, no Air) and into the shared pool's "ui" lane (cap 2).
 *
 * - hover: a strictly UNPITCHED 22 ms *washi* brush (bandpassed noise, Hann envelope, ≤ −40 dBFS K-weighted), 150 ms cooldown.
 * - select: a dry *hinoki* tap (18 ms damped noise through a 900 Hz body) and a soft supply-weighted pluck on the
 *   3-limit lattice (flagship D3 … skiff A4, with a gentle 2nd harmonic so the flagship reads on laptop speakers);
 *   a soft *sawari* (7th/9th harmonic pair at −28 dB) ONLY for an active depeg whose peg reading is current.
 * - panel: a *washi* fold and a rising fifth (open; a fourth or the octave when the fifth is off the mood's scale),
 *   the final (close), or a faint fourth (page).
 * - glide: a velocity-gated air breath (400 → 800 Hz, 0.38 s), silent under reduced motion, 4 s cooldown.
 */

import { createBandpass } from "./filters";
import { admitLive, armLive } from "./one-third";
import type { VoicePool } from "./voices";
import type { SynthVoice } from "../synth/silk-pluck";

export type ShipClass = "flagship" | "large" | "medium" | "small" | "skiff";
export type PanelCue = "open" | "close" | "page";
export interface SelectFoley {
  readonly sizeClass: ShipClass;
  readonly activeDepeg?: boolean;
  readonly pegCurrent?: boolean;
  /** Reserved: the class pitches (D, G, A) sit in every mood's scale. */
  readonly finalRel?: number;
  readonly scale?: readonly number[];
}

const D3 = 146.83;
/** Supply class → pitch: D3, G3, A3, D4, A4 (exact 3-limit ratios over D3). */
export const SHIP_CLASS_HZ: Readonly<Record<ShipClass, number>> = {
  flagship: D3, large: (D3 * 4) / 3, medium: D3 * 1.5, small: D3 * 2, skiff: D3 * 3,
};
/** Lattice ratio over D of the pitch classes a panel cue reaches (final, final + 5, final + 7, final + 12). */
const RATIO: Readonly<Record<number, number>> = { 0: 1, 2: 9 / 8, 5: 4 / 3, 7: 1.5, 10: 16 / 9 };
export const panelHz = (rel: number): number => 2 * D3 * 2 ** Math.floor(rel / 12) * (RATIO[rel % 12] ?? 1);

export const HOVER_COOLDOWN_SEC = 0.15;
export const HOVER_SEC = 0.022;
export const HOVER_MAX = 2;
export const HOVER_GAIN = 0.032;
export const GLIDE_COOLDOWN_SEC = 4;
export const GLIDE_SEC = 0.38;
export const GLIDE_MIN_SPEED = 0.25;
export const SAWARI_DB = -28;
export const GRAIN_RATE = 16000;
export const GRAIN_SEC = 0.04;

const grains = new WeakMap<BaseAudioContext, AudioBuffer>();
/** The one cached 40 ms white-noise grain (seeded LCG: the same grain every visit). */
export function foleyGrain(ac: BaseAudioContext): AudioBuffer {
  let b = grains.get(ac);
  if (!b) {
    const n = Math.round(GRAIN_SEC * GRAIN_RATE), d = new Float32Array(n);
    let s = 0x2545f491;
    for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; d[i] = s / 2 ** 31 - 1; }
    b = ac.createBuffer(1, n, GRAIN_RATE);
    b.copyToChannel(d, 0);
    grains.set(ac, b);
  }
  return b;
}

const hann = new Float32Array(33).map((_v, i) => Math.sin((Math.PI * i) / 32) ** 2);

export function createUiFoley(ac: BaseAudioContext, destination: AudioNode, voices?: VoicePool) {
  let hoverAt = -Infinity, glideAt = -Infinity;
  const hovers: number[] = [];

  /** One event: `build` wires its sources into `out` (already routed to the ui bus), all stopping at `stopAt`. */
  const fire = (at: number, dur: number, level: number, build: (out: GainNode, t: number) => AudioScheduledSourceNode[], nodes: AudioNode[] = []): SynthVoice | null => {
    const t = Math.max(at, ac.currentTime), stopAt = t + dur + 0.005, out = ac.createGain();
    out.gain.value = level;
    out.connect(destination);
    const srcs = build(out, t);
    for (const s of srcs) s.stop(stopAt);
    return admitLive(voices, armLive(ac, srcs, [...srcs, ...nodes, out], out, stopAt), "ui", 0, t);
  };
  /** A noise slice of `sec` from the grain (looped at half speed when longer) → bandpass → `env` → `out`. */
  const noise = (t: number, sec: number, hz: number, q: number, env: GainNode, out: AudioNode, nodes: AudioNode[]) => {
    const s = ac.createBufferSource(), bp = createBandpass(ac, hz, q);
    s.buffer = foleyGrain(ac);
    if (sec > GRAIN_SEC) { s.loop = true; s.playbackRate.value = 0.5; }
    s.connect(bp).connect(env).connect(out);
    nodes.push(bp, env);
    s.start(t, 0);
    return { s, bp };
  };
  const hannEnv = (t: number, sec: number, peak: number) => {
    const g = ac.createGain();
    g.gain.value = 0;
    g.gain.setValueCurveAtTime(hann.map((v) => v * peak), t, sec);
    return g;
  };
  /** A soft plucked sine (and its partials, [ratio, gain]) decaying over `sec` into `out`. */
  const pluck = (out: AudioNode, t: number, hz: number, peak: number, sec: number, partials: ReadonlyArray<readonly [number, number]>, nodes: AudioNode[]) =>
    partials.map(([r, g]) => {
      const o = ac.createOscillator(), e = ac.createGain();
      o.frequency.value = hz * r;
      e.gain.setValueAtTime(0, t);
      e.gain.linearRampToValueAtTime(peak * g, t + 0.006);
      e.gain.setTargetAtTime(0, t + 0.006, sec / 6.908);
      o.connect(e).connect(out);
      nodes.push(e);
      o.start(t);
      return o;
    });

  return {
    /** A 22 ms washi brush: no oscillator, never two within 150 ms, at most two at once. */
    hover(at = ac.currentTime): SynthVoice | null {
      const now = ac.currentTime;
      while (hovers.length && hovers[0]! <= now) hovers.shift();
      if (at - hoverAt < HOVER_COOLDOWN_SEC - 1e-9 || hovers.length >= HOVER_MAX) return null;
      hoverAt = at;
      const nodes: AudioNode[] = [], hz = 1600 + 1200 * ((at * 7.31) % 1);
      const v = fire(at, HOVER_SEC, HOVER_GAIN, (out, t) => [noise(t, HOVER_SEC, hz, 1, hannEnv(t, HOVER_SEC, 1), out, nodes).s], nodes);
      if (v) hovers.push(v.stopAt);
      return v;
    },
    /** A ship selected: the hinoki tap and its supply-weighted pluck (sawari only for a CURRENT active depeg). */
    select(opts: SelectFoley, at = ac.currentTime): SynthVoice | null {
      const hz = SHIP_CLASS_HZ[opts.sizeClass] ?? SHIP_CLASS_HZ.medium, nodes: AudioNode[] = [];
      const sawari = opts.activeDepeg === true && opts.pegCurrent === true, s = 10 ** (SAWARI_DB / 20);
      return fire(at, 0.7, 0.09, (out, t) => {
        const tap = ac.createGain();
        tap.gain.setValueAtTime(0.6, t);
        tap.gain.setTargetAtTime(0, t, 0.018 / 4);
        // the pluck leads: the pool releases the voice when its primary (first) source ends, never the short tap's
        const tone = pluck(out, t + 0.004, hz, 0.5, 0.6, [[1, 1], [2, 0.3], ...(sawari ? [[7, s], [9, s]] as const : [])], nodes);
        return [...tone, noise(t, 0.018, 900, 3, tap, out, nodes).s];
      }, nodes);
    },
    /**
     * A panel: open = final → final + 7 (+ 5, else the octave, when the fifth is off `scale`), close = the final,
     * page = a washi fold and a faint final + 5.
     */
    panel(kind: PanelCue, finalRel = 0, scale?: readonly number[], at = ac.currentTime): SynthVoice | null {
      const f = finalRel === 5 || finalRel === 7 ? finalRel : 0, nodes: AudioNode[] = [];
      const on = (rel: number) => !scale || scale.includes(rel % 12);
      const top = on(f + 7) ? f + 7 : on(f + 5) ? f + 5 : f + 12;
      const notes = kind === "open" ? [[f, 0], [top, 0.09]] : kind === "close" ? [[f, 0]] : [[f + 5, 0.03]];
      return fire(at, 0.6, 0.06, (out, t) => {
        const tones = notes.flatMap(([rel, dt]) => pluck(out, t + dt!, panelHz(rel!), kind === "page" ? 0.25 : 0.45, 0.45, [[1, 1], [2, 0.2]], nodes));
        return [...tones, noise(t, 0.04, 1200, 0.8, hannEnv(t, 0.04, kind === "page" ? 0.8 : 0.5), out, nodes).s];
      }, nodes);
    },
    /** A camera glide's breath of air: speed 0..1, silent under reduced motion or below 0.25, 4 s cooldown. */
    glide(speed: number, reduced: boolean, at = ac.currentTime): SynthVoice | null {
      if (reduced || !(speed >= GLIDE_MIN_SPEED) || at - glideAt < GLIDE_COOLDOWN_SEC - 1e-9) return null;
      glideAt = at;
      const nodes: AudioNode[] = [], v = Math.min(1, speed);
      return fire(at, GLIDE_SEC, 0.03 * v, (out, t) => {
        const { s, bp } = noise(t, GLIDE_SEC, 400, 1.2, hannEnv(t, GLIDE_SEC, 1), out, nodes);
        bp.frequency.setValueAtTime(400, t);
        bp.frequency.exponentialRampToValueAtTime(800, t + GLIDE_SEC);
        return [s];
      }, nodes);
    },
  };
}

export type UiFoley = ReturnType<typeof createUiFoley>;
