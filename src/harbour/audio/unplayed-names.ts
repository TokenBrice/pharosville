/**
 * The Unplayed Names (lazy, loaded only by an explicit "Hear the Unplayed Names" click in Wreck Cove): a quiet
 * memorial of spaced bronze rin strikes, one stratum of recorded peak market cap at a time, largest first. The strike
 * count follows the number of dead coins in the stratum (capped); a coin whose peak was never recorded is struck muted
 * and named as unrecorded, never given an invented peak. Each strike has its caption at the same moment. Reduced motion
 * keeps a slower, calmer cadence with no echoes. Self-contained: its own voices on the gestured AudioContext handed to it.
 */

export interface MemorialWreck { symbol: string; peakMcap: number | null }
export interface Stratum { id: string; label: string; min: number | null; coins: MemorialWreck[] }
export interface RinStrike { at: number; freq: number; gain: number; dur: number; muted: boolean }
export interface MemorialScore { duration: number; strikes: RinStrike[]; captions: Array<{ at: number; text: string }> }

const STRATA: ReadonlyArray<[string, string, number | null]> = [
  ["1b", "a recorded peak of $1B or more", 1e9],
  ["100m", "a recorded peak from $100M to under $1B", 1e8],
  ["10m", "a recorded peak from $10M to under $100M", 1e7],
  ["under", "a recorded peak under $10M", 0],
  ["none", "no recorded peak", null],
];
/** Rin pitches, lowest for the greatest peak (a bronze bowl's fundamental). */
const PITCH: Record<string, number> = { "1b": 196, "100m": 233.08, "10m": 261.63, under: 293.66, none: 220 };
export const MAX_ECHOES = 5;

export function memorialStrata(wrecks: readonly MemorialWreck[]): Stratum[] {
  const out = STRATA.map(([id, label, min]): Stratum => ({ id, label, min, coins: [] }));
  for (const w of wrecks) {
    const p = w.peakMcap;
    const at = p == null || !Number.isFinite(p) || p <= 0 ? out[4] : out.find((s) => s.min != null && p >= s.min)!;
    at.coins.push(w);
  }
  for (const s of out) s.coins.sort((a, b) => (b.peakMcap ?? 0) - (a.peakMcap ?? 0) || (a.symbol < b.symbol ? -1 : 1));
  return out.filter((s) => s.coins.length);
}

/** The deterministic memorial score. */
export function memorialScore(wrecks: readonly MemorialWreck[], reduced: boolean): MemorialScore {
  const strata = memorialStrata(wrecks), strikes: RinStrike[] = [], captions: MemorialScore["captions"] = [];
  const gap = reduced ? 7 : 5, echo = reduced ? 0 : 1.1;
  captions.push({ at: 0, text: wrecks.length ? `${wrecks.length} stablecoins rest in Wreck Cove. One bronze bowl for each stratum of their recorded peak.` : "No wreck is recorded: the bowls stay silent." });
  let t = 2;
  for (const s of strata) {
    const n = s.coins.length, muted = s.id === "none";
    const loud = Math.min(0.6, 0.22 + 0.1 * Math.log10(n + 1));
    strikes.push({ at: t, freq: PITCH[s.id], gain: muted ? loud * 0.35 : loud, dur: muted ? 2.2 : 6, muted });
    if (echo) for (let i = 1; i < Math.min(n, MAX_ECHOES); i++) strikes.push({ at: t + i * echo, freq: PITCH[s.id], gain: (muted ? loud * 0.35 : loud) * 0.4 ** i, dur: 3, muted });
    const names = s.coins.slice(0, 5).map((c) => c.symbol).join(", ") + (n > 5 ? ` and ${n - 5} more` : "");
    captions.push({ at: t, text: `${n} ${n === 1 ? "coin" : "coins"} with ${s.label}: ${names}.` });
    t += gap;
  }
  captions.push({ at: t, text: "End of the memorial." });
  return { duration: t + 2, strikes, captions };
}

export interface Performance { stop(): void; readonly done: Promise<void> }
/** A caption within this of its moment (s) is due; it covers the scheduling lead, so the first one shows at once. */
const DUE_SLACK = 0.06;
const RIN: ReadonlyArray<[number, number]> = [[1, 1], [2.71, 0.5], [5.2, 0.22], [8.4, 0.08]];

/** Strike the score on a running, user-gestured context; stop() fades within 150 ms and releases every node. */
export function performMemorial(ctx: AudioContext, score: MemorialScore, onCaption: (text: string) => void): Performance {
  const out = ctx.createGain(), nodes: OscillatorNode[] = [], gains: GainNode[] = [out];
  out.gain.value = 0.14; out.connect(ctx.destination);
  const t0 = ctx.currentTime + 0.05;
  for (const s of score.strikes) {
    const env = ctx.createGain(), start = t0 + s.at;
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(s.gain, start + (s.muted ? 0.02 : 0.004));
    env.gain.exponentialRampToValueAtTime(0.0005, start + s.dur);
    env.connect(out); gains.push(env);
    for (const [ratio, amp] of s.muted ? RIN.slice(0, 2) : RIN) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = s.freq * ratio; o.detune.value = ratio > 1 ? 4 : 0; g.gain.value = amp;
      o.connect(g).connect(env); o.start(start); o.stop(start + s.dur + 0.05); nodes.push(o); gains.push(g);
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
    try { out.gain.cancelScheduledValues(now); out.gain.setValueAtTime(out.gain.value, now); out.gain.linearRampToValueAtTime(0, now + 0.15); } catch { /* closed */ }
    for (const o of nodes) { try { o.stop(now + 0.16); } catch { /* already stopped */ } }
    // (on the wall clock: Stop also works while the audio clock stands still)
    setTimeout(() => { for (const n of [...nodes, ...gains]) { try { n.disconnect(); } catch { /* gone */ } } resolve(); }, 170);
  };
  ctx.addEventListener?.("statechange", tick);
  timer = setTimeout(tick, 0);
  return { stop: finish, done };
}
