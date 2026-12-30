/**
 * The Sounding Stone (lazy, loaded only by an explicit "Hear since last reading" click): a calm twelve-second
 * pentatonic chamber haiku of the verified change since this browser's previous reading. PSI and supply sound as a
 * rising or falling fifth; coins newly on or off the Shoals as a stone chime; an unchanged or incomplete comparison as quiet
 * stillness, never as calm. Every sound has its caption at the same moment. Self-contained: it builds its own voices on
 * the gestured AudioContext it is handed and shares no module with the harbour's sound engine.
 */

export interface SoundingDelta {
  previousAtMs: number | null;
  currentAtMs: number | null;
  /** PSI scores when the two readings are comparable (same methodology, complete inputs), else null. */
  psi: { from: number; to: number } | null;
  /** Total of the comparable complete supplies (USD), else null. */
  supply: { from: number; to: number; count: number } | null;
  /** Coins off peg now but not in the saved reading (entered) and the reverse (left), among comparable peg readings. */
  shoals: { entered: string[]; left: string[]; comparable?: number; unmatchedPrev?: number; unmatchedCur?: number } | null;
}
export type Voice = "string" | "stone" | "breath";
export interface ToneEvent { at: number; freq: number; dur: number; gain: number; voice: Voice }
export interface Caption { at: number; text: string }
export interface Score { duration: number; events: ToneEvent[]; captions: Caption[] }

export const SOUNDING_SECONDS = 12;
/** The most coins that chime on each side; the caption says so when there are more. */
const CHIMES = 4;
/** A major pentatonic on A3: the haiku's whole palette. */
const A3 = 220, PENTA = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3];
const FIFTH = 3 / 2, SUPPLY_BASE = A3 * PENTA[1] * 2, STONE = A3 * PENTA[2] * 2;
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const fmt = (n: number) => n.toFixed(1);
const usd = (n: number) => { const a = Math.abs(n); return a >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n).toLocaleString("en-US")}`; };

/** A reading that is not a number was never taken: it compares with nothing. */
const known = (n: number | null): n is number => Number.isFinite(n);

/** A rising fifth, a falling fifth, or a held unison: the shape of one change. */
function interval(base: number, from: number, to: number, still: number, at: number, events: ToneEvent[]): "rose" | "fell" | "held" {
  const d = to - from, shape = Math.abs(d) <= still ? "held" : d > 0 ? "rose" : "fell";
  events.push({ at, freq: base, dur: 1.4, gain: 0.5, voice: "string" });
  events.push({ at: at + 1.1, freq: shape === "rose" ? base * FIFTH : shape === "fell" ? base / FIFTH : base, dur: 1.8, gain: 0.45, voice: "string" });
  return shape;
}

/** The deterministic score: the same delta always sounds and reads the same. */
export function soundingScore(d: SoundingDelta): Score {
  const events: ToneEvent[] = [], captions: Caption[] = [];
  if (!known(d.previousAtMs) || !known(d.currentAtMs)) {
    events.push({ at: 0.2, freq: A3, dur: 6, gain: 0.16, voice: "breath" });
    captions.push({ at: 0, text: "No comparable earlier reading: the stone stays still. Stillness here is not calm." });
    captions.push({ at: SOUNDING_SECONDS - 1, text: "End of the sounding." });
    return { duration: SOUNDING_SECONDS, events, captions };
  }
  events.push({ at: 0, freq: A3 / 2, dur: 2.2, gain: 0.3, voice: "breath" });
  captions.push({ at: 0, text: `Since your reading at ${utc(d.previousAtMs)}, compared with ${utc(d.currentAtMs)}.` });
  if (d.psi && known(d.psi.from) && known(d.psi.to)) {
    const shape = interval(A3, d.psi.from, d.psi.to, 0.05, 2, events);
    captions.push({ at: 2, text: shape === "held" ? `PSI held at ${fmt(d.psi.to)}: a unison.` : `PSI ${shape} from ${fmt(d.psi.from)} to ${fmt(d.psi.to)}: a ${shape === "rose" ? "rising" : "falling"} fifth.` });
  } else captions.push({ at: 2, text: "PSI comparison unavailable: silence, not calm." });
  if (d.supply && known(d.supply.from) && known(d.supply.to)) {
    // from nothing to something has no ratio, but it rose
    const rel = d.supply.from > 0 ? (d.supply.to - d.supply.from) / d.supply.from : Math.sign(d.supply.to - d.supply.from);
    const shape = interval(SUPPLY_BASE, 0, rel, 0.001, 5, events);
    captions.push({ at: 5, text: `Supply across ${d.supply.count} comparable coins ${shape === "held" ? "held" : shape} from ${usd(d.supply.from)} to ${usd(d.supply.to)}.` });
  } else captions.push({ at: 5, text: "Supply comparison unavailable: silence, not calm." });
  if (d.shoals) {
    const { entered, left, comparable, unmatchedPrev = 0, unmatchedCur = 0 } = d.shoals;
    const low = Math.min(CHIMES, entered.length), high = Math.min(CHIMES, left.length);
    // a crowded reading chimes a little closer together, so its last tail still ends inside the score
    const step = Math.min(0.45, 2.6 / Math.max(1, low + high - 1));
    for (let i = 0; i < low; i++) events.push({ at: 8 + i * step, freq: STONE, dur: 1.6, gain: 0.4, voice: "stone" });
    for (let i = 0; i < high; i++) events.push({ at: 8.2 + (low + i) * step, freq: STONE * FIFTH, dur: 1.2, gain: 0.26, voice: "stone" });
    const chimed = (ids: string[], chime: string) => (ids.length > CHIMES ? `the first ${CHIMES} chimed, ` : "") + `a ${chime} each`;
    const list = (ids: string[]) => ids.slice(0, CHIMES).join(", ") + (ids.length > CHIMES ? ` and ${ids.length - CHIMES} more` : "");
    const gaps = unmatchedPrev + unmatchedCur;
    const scope = comparable != null
      ? `Across ${comparable} comparable ${comparable === 1 ? "coin" : "coins"}${gaps > 0 ? ` (${gaps} uncompared)` : ""}`
      : null;
    captions.push({ at: 8, text: !entered.length && !left.length
      ? (scope ? `${scope}, none changed Shoals status: no chime.` : "The same coins are on the Shoals in both readings: no chime.")
      : (scope ? `${scope}: ` : "") + [entered.length ? `${entered.length} off peg now and on peg in your saved reading (${list(entered)}): ${chimed(entered, "low stone chime")}` : "", left.length ? `${left.length} back on peg (${list(left)}): ${chimed(left, "higher chime")}` : ""].filter(Boolean).join("; ") + "." });
  } else captions.push({ at: 8, text: "Shoals comparison unavailable: no chime." });
  events.push({ at: 10.6, freq: A3, dur: 1.3, gain: 0.22, voice: "breath" });
  captions.push({ at: 11, text: "End of the sounding." });
  return { duration: SOUNDING_SECONDS, events, captions };
}

export interface Performance { stop(): void; readonly done: Promise<void> }
/** A caption within this of its moment (s) is due; it covers the scheduling lead, so the first one shows at once. */
const DUE_SLACK = 0.06;
const PARTIALS: Record<Voice, ReadonlyArray<[number, number]>> = {
  string: [[1, 1], [2, 0.32], [3, 0.12]],
  stone: [[1, 1], [2.76, 0.42], [5.4, 0.18]],
  breath: [[1, 1], [1.5, 0.2]],
};

/** Play a score on a running, user-gestured context. stop() fades within 120 ms and releases every node. */
export function performScore(ctx: AudioContext, score: Score, onCaption: (text: string) => void): Performance {
  const out = ctx.createGain(), nodes: OscillatorNode[] = [], gains: GainNode[] = [out];
  out.gain.value = 0.16; out.connect(ctx.destination);
  const t0 = ctx.currentTime + 0.05;
  for (const e of score.events) {
    const env = ctx.createGain(), start = t0 + e.at, attack = e.voice === "stone" ? 0.006 : e.voice === "breath" ? 0.6 : 0.08;
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(e.gain, start + attack);
    env.gain.exponentialRampToValueAtTime(0.0008, start + e.dur);
    env.connect(out); gains.push(env);
    for (const [ratio, amp] of PARTIALS[e.voice]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = e.voice === "breath" ? "triangle" : "sine"; o.frequency.value = e.freq * ratio; g.gain.value = amp;
      o.connect(g).connect(env); o.start(start); o.stop(start + e.dur + 0.05); nodes.push(o); gains.push(g);
    }
  }
  const marks = [...score.captions.map((c) => ({ at: c.at, run: () => onCaption(c.text) })), { at: score.duration, run: () => finish() }];
  let next = 0, timer: ReturnType<typeof setTimeout> | undefined, ended = false;
  let resolve!: () => void;
  const done = new Promise<void>((r) => { resolve = r; });
  // Captions and the end follow the audio clock: while a call or a sleeping tab holds the sound, they are held too.
  const tick = () => {
    clearTimeout(timer);
    if (ctx.state === "closed") finish();
    const at = ctx.currentTime - t0;
    while (!ended && marks[next].at <= at + DUE_SLACK) marks[next++].run();
    if (!ended && (ctx.state ?? "running") === "running") timer = setTimeout(tick, Math.max(20, (marks[next].at - at) * 1000));
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    ctx.removeEventListener?.("statechange", tick);
    const now = ctx.currentTime;
    try { out.gain.cancelScheduledValues(now); out.gain.setValueAtTime(out.gain.value, now); out.gain.linearRampToValueAtTime(0, now + 0.12); } catch { /* closed */ }
    for (const o of nodes) { try { o.stop(now + 0.13); } catch { /* already stopped */ } }
    // (on the wall clock: Stop also works while the audio clock stands still)
    setTimeout(() => { for (const n of [...nodes, ...gains]) { try { n.disconnect(); } catch { /* gone */ } } resolve(); }, 140);
  };
  ctx.addEventListener?.("statechange", tick);
  timer = setTimeout(tick, 0);
  return { stop: finish, done };
}
