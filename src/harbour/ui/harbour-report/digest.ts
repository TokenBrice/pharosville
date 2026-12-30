import { completeSupply } from "../../model/supply";
import { z } from "zod";
import { isCoreBoat, type HarbourModel, type HarbourPayloads } from "../../model/types";
import { dated, byId, currentSource, input, moverSentence, movers, type ReportSentence, type SupplyChange } from "./report";
import { psiChange } from "../charts";
import { money } from "../format";
import { truthCopy } from "../truth-copy";

/** v2: the latest full observation plus a bounded ring of compact visit marks; the whole record ≤ 64 KiB of UTF-8 JSON. */
export const READING_KEY = "pharosville.reading.v2";
/** v1 held one full observation; it migrates losslessly into v2's `last` (and its first mark) on the next save. */
export const LEGACY_READING_KEY = "pharosville.reading.v1";
export const READING_LIMIT = 64 * 1024;
export const MARK_LIMIT = 32;
const time = z.number().finite().nonnegative().max(8.64e15);
const identity = z.string().min(1).max(256).refine((s) => !!s.trim());
const id = z.string().min(1).max(256);
const ObservationSchema = z.object({
  version: z.literal(3), savedAt: time,
  sourceTimes: z.object({ stablecoins: time, stability: time, pegSummary: time }).strict(),
  supplyMethod: z.literal("reported-usd-core-v2"),
  psi: z.object({ score: z.number().finite().min(0).max(100), band: z.enum(["BEDROCK", "STEADY", "TREMOR", "FRACTURE", "CRISIS", "MELTDOWN"]), date: time, method: identity, dewsUnavailable: z.boolean().nullable(), depegEventsUnavailable: z.boolean().nullable() }).strict(),
  pegMethod: identity,
  pegs: z.array(z.object({ id, offPeg: z.boolean(), method: identity }).strict()),
  supply: z.array(z.object({ id, symbol: id, usd: z.number().finite().nonnegative().nullable(), buckets: z.array(id).min(1) }).strict()),
}).strict();
export type BrowserObservation = z.infer<typeof ObservationSchema>;
export type ReadingStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const byteSize = (s: string): number => new TextEncoder().encode(s).byteLength;
const unique = (ids: string[]): boolean => new Set(ids).size === ids.length;

const index = z.number().int().nonnegative();
const StoredObservationSchema = z.object({
  v: z.literal(3), t: time, s: z.tuple([time, time, time]),
  m: z.array(identity), b: z.array(z.array(id).min(1)),
  p: z.tuple([ObservationSchema.shape.psi.shape.score, ObservationSchema.shape.psi.shape.band, time, index, z.boolean().nullable(), z.boolean().nullable()]),
  g: index, e: z.array(z.tuple([index, z.boolean(), index])),
  c: z.array(z.tuple([id, id, z.number().finite().nonnegative().nullable(), index])),
}).strict();

/** Intern repeated methods/bucket sets; peg rows reference the supply array by index. */
export function serializeObservation(r: BrowserObservation): string { return JSON.stringify(encodeObservation(r)); }
function encodeObservation(r: BrowserObservation) {
  const methods = [...new Set([r.psi.method, r.pegMethod, ...r.pegs.map((p) => p.method)])];
  const bucketKeys = [...new Set(r.supply.map((s) => JSON.stringify(s.buckets)))];
  const supplyIds = new Map(r.supply.map((s, i) => [s.id, i]));
  return {
    v: r.version, t: r.savedAt, s: [r.sourceTimes.stablecoins, r.sourceTimes.stability, r.sourceTimes.pegSummary],
    m: methods, b: bucketKeys.map((key) => JSON.parse(key) as string[]),
    p: [r.psi.score, r.psi.band, r.psi.date, methods.indexOf(r.psi.method), r.psi.dewsUnavailable, r.psi.depegEventsUnavailable],
    g: methods.indexOf(r.pegMethod), e: r.pegs.map((p) => [supplyIds.get(p.id) ?? -1, p.offPeg, methods.indexOf(p.method)]),
    c: r.supply.map((s) => [s.id, s.symbol, s.usd, bucketKeys.indexOf(JSON.stringify(s.buckets))]),
  };
}

export function parseObservation(raw: string | null, nowMs: number): BrowserObservation | null {
  if (raw == null || raw.length > READING_LIMIT || byteSize(raw) > READING_LIMIT) return null;
  try { return decodeObservation(JSON.parse(raw), nowMs); } catch { return null; }
}

function decodeObservation(wire: unknown, nowMs: number): BrowserObservation | null {
  try {
    const stored = StoredObservationSchema.safeParse(wire);
    if (!stored.success) return null;
    const w = stored.data;
    const result = ObservationSchema.safeParse({
      version: w.v, savedAt: w.t, supplyMethod: "reported-usd-core-v2",
      sourceTimes: { stablecoins: w.s[0], stability: w.s[1], pegSummary: w.s[2] },
      psi: { score: w.p[0], band: w.p[1], date: w.p[2], method: w.m[w.p[3]], dewsUnavailable: w.p[4], depegEventsUnavailable: w.p[5] },
      pegMethod: w.m[w.g], pegs: w.e.map(([i, offPeg, method]) => ({ id: w.c[i]?.[0], offPeg, method: w.m[method] })),
      supply: w.c.map(([id, symbol, usd, buckets]) => ({ id, symbol, usd, buckets: w.b[buckets] })),
    });
    if (!result.success) return null;
    const r = result.data;
    const supplyIds = new Set(r.supply.map((s) => s.id));
    if (r.savedAt > nowMs || Object.values(r.sourceTimes).some((t) => t > r.savedAt)
      || r.psi.date > r.savedAt || !r.supply.length || !r.pegs.length
      || !unique(r.supply.map((s) => s.id)) || !unique(r.pegs.map((s) => s.id))
      || r.supply.some((s) => !unique(s.buckets)) || r.pegs.some((p) => !supplyIds.has(p.id))) return null;
    return r;
  } catch { return null; }
}

export function browserObservation(model: HarbourModel | null, payloads: HarbourPayloads, nowMs: number): BrowserObservation | null {
  if (!model?.hasFleet || !(["stablecoins", "stability", "pegSummary"] as const).every((key) => currentSource(model, payloads, key, nowMs))) return null;
  const psi = payloads.stability!.data!, peg = payloads.pegSummary!.data!, cur = psi.current;
  if (!cur || model.readings.psi.computedAt == null || model.readings.psi.band == null) return null;
  const live = new Set(model.boats.filter((b) => isCoreBoat(b) && b.state !== "wrecked").map((b) => b.id));
  const supply = payloads.stablecoins!.data!.peggedAssets.filter((r) => live.has(r.id)).map((r) => ({ id: r.id, symbol: r.symbol, usd: completeSupply(r.circulating), buckets: Object.keys(r.circulating).sort() })).sort((a, b) => byId(a.id, b.id));
  const record = {
    version: 3, savedAt: nowMs, supplyMethod: "reported-usd-core-v2",
    sourceTimes: { stablecoins: model.truth.stablecoins.sourceUpdatedAtMs, stability: model.truth.stability.sourceUpdatedAtMs, pegSummary: model.truth.pegSummary.sourceUpdatedAtMs },
    psi: { score: model.readings.psi.score, band: model.readings.psi.band, date: model.readings.psi.computedAt * 1000, method: cur.methodologyVersion ?? psi.methodology?.version,
      dewsUnavailable: cur.inputDegradation?.dewsUnavailable ?? null, depegEventsUnavailable: cur.inputDegradation?.depegEventsUnavailable ?? null },
    pegMethod: peg.methodology?.version,
    pegs: peg.coins.filter((r) => live.has(r.id) && r.currentDeviationBps != null && Number.isFinite(r.currentDeviationBps)).map((r) => ({ id: r.id, offPeg: r.activeDepeg, method: r.methodologyVersion ?? peg.methodology?.version })).sort((a, b) => byId(a.id, b.id)),
    supply,
  };
  // Validate source fields before encoding can discard an invalid identity or value.
  const result = ObservationSchema.safeParse(record);
  return result.success ? parseObservation(serializeObservation(result.data), nowMs) : null;
}

export function returnDigest(previous: BrowserObservation | null, current: BrowserObservation | null): ReportSentence[] {
  if (!previous || !current || previous.savedAt > current.savedAt) return [{ text: "Comparison unavailable.", inputs: [input("Saved browser reading", previous ? dated(previous.savedAt) : null), input("Current comparable reading", current ? dated(current.savedAt) : null)] }];
  const dates = [input("Previous browser reading (UTC)", dated(previous.savedAt)), ...(["stablecoins", "stability", "pegSummary"] as const).flatMap((k) => [
    input(`${k}: previous source updated (UTC)`, dated(previous.sourceTimes[k])), input(`${k}: current source updated (UTC)`, dated(current.sourceTimes[k])),
  ])];
  const out: ReportSentence[] = [{ text: `Compared with this browser's reading at ${dated(previous.savedAt)}.`, inputs: dates }, gapSentence(previous, current, dates)];
  const a = previous.psi, b = current.psi;
  const compatiblePsi = a.method === b.method && [a, b].every((p) => p.dewsUnavailable === false && p.depegEventsUnavailable === false);
  const qualifications = [...new Set([a, b].map((p) => truthCopy({ kind: "psi-qualification", dewsUnavailable: p.dewsUnavailable === true, depegEventsUnavailable: p.depegEventsUnavailable === true })).filter(Boolean))];
  out.push({ text: compatiblePsi ? `PSI ${a.score.toFixed(1)} on ${dated(a.date)}; PSI ${b.score.toFixed(1)} on ${dated(b.date)}. ${psiChange([{ date: a.date / 1000, score: a.score, methodologyVersion: a.method }, { date: b.date / 1000, score: b.score, methodologyVersion: b.method }])}` : ["PSI comparison unavailable.", ...qualifications].join(" "),
    inputs: [...dates, input("Previous PSI", a), input("Current PSI", b)] });
  const old = new Map(previous.supply.map((r) => [r.id, r])), changes: SupplyChange[] = [];
  for (const r of current.supply) {
    const p = old.get(r.id);
    if (p && r.usd != null && p.usd != null && JSON.stringify(p.buckets) === JSON.stringify(r.buckets) && Number.isFinite(r.usd - p.usd)) changes.push({ id: r.id, symbol: r.symbol, previous: p.usd, current: r.usd, delta: r.usd - p.usd });
  }
  for (const r of movers(changes)) out.push(moverSentence(r, dates));
  const oldPegs = new Map(previous.pegs.map((p) => [p.id, p]));
  const matched = current.pegs.filter((p) => oldPegs.get(p.id)?.method === p.method);
  const compatiblePeg = previous.pegMethod === current.pegMethod && matched.length > 0;
  const before = matched.filter((p) => oldPegs.get(p.id)!.offPeg).length, after = matched.filter((p) => p.offPeg).length;
  out.push({ text: compatiblePeg ? `Off-peg coins among ${matched.length} comparable covered coins: ${before} in the saved reading; ${after} in this reading.` : "Off-peg comparison unavailable.",
    inputs: [...dates, input("Previous peg methodology", previous.pegMethod), input("Current peg methodology", current.pegMethod), input("Previous covered peg readings", previous.pegs), input("Current covered peg readings", current.pegs)] });
  const shoals = compatiblePeg ? shoalsChange(previous, current) : null;
  if (shoals && (shoals.entered.length || shoals.left.length)) out.push({ text: [shoals.entered.length ? `Off peg now, on peg in the saved reading: ${shoals.entered.join(", ")}.` : "", shoals.left.length ? `On peg now, off peg in the saved reading: ${shoals.left.join(", ")}.` : ""].filter(Boolean).join(" "),
    inputs: [...dates, input("Newly off peg (comparable covered coins)", shoals.entered), input("Back on peg (comparable covered coins)", shoals.left)] });
  const currentIds = new Set(current.supply.map((r) => r.id)), oldIds = new Set(old.keys());
  const added = current.supply.filter((r) => !oldIds.has(r.id)).map((r) => r.id), removed = previous.supply.filter((r) => !currentIds.has(r.id)).map((r) => r.id);
  const oldPegIds = new Set(oldPegs.keys()), pegIds = new Set(current.pegs.map((r) => r.id));
  const addedPegs = current.pegs.filter((r) => !oldPegIds.has(r.id)).map((r) => r.id), removedPegs = previous.pegs.filter((r) => !pegIds.has(r.id)).map((r) => r.id);
  out.push({ text: `Coverage changes: ${added.length} added and ${removed.length} removed supply IDs; ${addedPegs.length} added and ${removedPegs.length} removed covered peg IDs.`,
    inputs: [...dates, input("Added supply IDs", added), input("Removed supply IDs", removed), input("Added covered peg IDs", addedPegs), input("Removed covered peg IDs", removedPegs), input("Comparable complete supply IDs", changes.map((r) => r.id))] });
  const comparableIds = new Set(changes.map((r) => r.id));
  const omitted = [...new Set([...oldIds, ...currentIds])].filter((id) => !comparableIds.has(id)).sort(byId);
  if (omitted.length) out.push({ text: `${omitted.length} coins lack a comparable reading.`, inputs: [...dates, ...omitted.map((id) => input(id, { previous: old.get(id) ?? null, current: current.supply.find((r) => r.id === id) ?? null }))] });
  return out;
}

// ------------------------------------------------------------------ v2: the multi-visit memory

/** One compact visit mark: when, the PSI (and whether it is comparable), the complete supply total and the Shoals. */
export interface VisitMark {
  savedAt: number;
  psi: { score: number; method: string; complete: boolean; date: number };
  /** Sum of the coins with a complete supply reading, and how many of how many coins that was. */
  supply: { usd: number; complete: number; coins: number };
  pegMethod: string;
  /** Covered coins observed off peg (on the Shoals) in that reading. */
  offPeg: string[];
}
const MarkSchema = z.tuple([time, z.tuple([ObservationSchema.shape.psi.shape.score, identity, z.boolean(), time]), z.tuple([z.number().finite().nonnegative(), index, index]), identity, z.array(id).max(1000)]);
const RingSchema = z.object({ v: z.literal(2), last: z.unknown(), marks: z.array(z.unknown()).catch([]) }).strict();
export interface ReadingRing { last: BrowserObservation | null; marks: VisitMark[] }

export function visitMark(r: BrowserObservation): VisitMark {
  const complete = r.supply.filter((x) => x.usd != null);
  return { savedAt: r.savedAt, psi: { score: r.psi.score, method: r.psi.method, complete: r.psi.dewsUnavailable === false && r.psi.depegEventsUnavailable === false, date: r.psi.date },
    supply: { usd: complete.reduce((a, x) => a + x.usd!, 0), complete: complete.length, coins: r.supply.length }, pegMethod: r.pegMethod,
    offPeg: r.pegs.filter((p) => p.offPeg).map((p) => p.id).sort(byId) };
}

/** Encode the ring, dropping the oldest marks until it fits; null when even the latest observation alone cannot. */
export function serializeRing(ring: ReadingRing): string | null {
  let marks = ring.marks.slice(-MARK_LIMIT);
  for (;;) {
    const raw = JSON.stringify({ v: 2, last: ring.last ? encodeObservation(ring.last) : null,
      marks: marks.map((m) => [m.savedAt, [m.psi.score, m.psi.method, m.psi.complete, m.psi.date], [m.supply.usd, m.supply.complete, m.supply.coins], m.pegMethod, m.offPeg]) });
    if (byteSize(raw) <= READING_LIMIT) return raw;
    if (!marks.length) return null;
    marks = marks.slice(1);
  }
}

/**
 * Read v2 (or, losslessly, a v1 single observation as the ring's only visit). Marks must be strictly increasing and
 * never in the future; a corrupt mark cannot discard a valid latest observation, and vice versa.
 */
export function parseRing(raw: string | null, nowMs: number): ReadingRing | null {
  if (raw == null || raw.length > READING_LIMIT || byteSize(raw) > READING_LIMIT) return null;
  let wire: unknown;
  try { wire = JSON.parse(raw); } catch { return null; }
  const v1 = decodeObservation(wire, nowMs);
  if (v1) return { last: v1, marks: [visitMark(v1)] };
  const ring = RingSchema.safeParse(wire);
  if (!ring.success) return null;
  const last = ring.data.last == null ? null : decodeObservation(ring.data.last, nowMs);
  const marks: VisitMark[] = [];
  for (const rawMark of ring.data.marks.slice(-MARK_LIMIT)) {
    const parsed = MarkSchema.safeParse(rawMark);
    if (!parsed.success) continue;
    const [savedAt, [score, method, complete, date], [usd, covered, coins], pegMethod, offPeg] = parsed.data;
    if (date > savedAt || savedAt > (last?.savedAt ?? nowMs) || savedAt <= (marks.at(-1)?.savedAt ?? -1) || covered > coins || !unique(offPeg)) continue;
    marks.push({ savedAt, psi: { score, method, complete, date }, supply: { usd, complete: covered, coins }, pegMethod, offPeg });
  }
  if (last && marks.at(-1)?.savedAt !== last.savedAt) marks.push(visitMark(last));
  return { last, marks: marks.slice(-MARK_LIMIT) };
}

/** Shoals membership among comparable covered coins (same peg methodology on both readings). */
export function shoalsChange(previous: BrowserObservation, current: BrowserObservation): { entered: string[]; left: string[]; comparable: number; unmatchedPrev: number; unmatchedCur: number } | null {
  if (previous.pegMethod !== current.pegMethod) return null;
  const old = new Map(previous.pegs.map((p) => [p.id, p]));
  const matched = current.pegs.filter((p) => old.get(p.id)?.method === p.method);
  if (!matched.length) return null;
  const sym = new Map(current.supply.map((r) => [r.id, r.symbol]));
  const name = (p: { id: string }) => sym.get(p.id) ?? p.id;
  return {
    entered: matched.filter((p) => p.offPeg && !old.get(p.id)!.offPeg).map(name),
    left: matched.filter((p) => !p.offPeg && old.get(p.id)!.offPeg).map(name),
    comparable: matched.length,
    unmatchedPrev: Math.max(0, previous.pegs.length - matched.length),
    unmatchedCur: Math.max(0, current.pegs.length - matched.length),
  };
}

const DAY = 86400e3;
/** The unobserved interval between the two readings, said plainly: nothing in between was recorded. */
export function gapSentence(previous: BrowserObservation, current: BrowserObservation, dates: ReportSentence["inputs"] = []): ReportSentence {
  const days = (current.savedAt - previous.savedAt) / DAY;
  const span = days >= 1 ? `${days.toFixed(1)} days` : `${Math.max(0, Math.round(days * 24))} hours`;
  return { text: `${span} between the two readings. This browser recorded nothing in between, so this compares two moments, not the path between them.`,
    inputs: [...dates, input("Current comparable reading (UTC)", dated(current.savedAt))] };
}

/** The input to the Sounding Stone: only verified, comparable changes; everything else is null (stillness). */
export function soundingDelta(previous: BrowserObservation | null, current: BrowserObservation | null) {
  if (!previous || !current || previous.savedAt > current.savedAt) return { previousAtMs: null, currentAtMs: null, psi: null, supply: null, shoals: null };
  const a = previous.psi, b = current.psi;
  const psiOk = a.method === b.method && [a, b].every((p) => p.dewsUnavailable === false && p.depegEventsUnavailable === false);
  const old = new Map(previous.supply.map((r) => [r.id, r]));
  let from = 0, to = 0, count = 0;
  for (const r of current.supply) {
    const p = old.get(r.id);
    if (p && p.usd != null && r.usd != null && JSON.stringify(p.buckets) === JSON.stringify(r.buckets)) { from += p.usd; to += r.usd; count++; }
  }
  const shoals = shoalsChange(previous, current);
  return { previousAtMs: previous.savedAt, currentAtMs: current.savedAt, psi: psiOk ? { from: a.score, to: b.score } : null,
    supply: count ? { from, to, count } : null, shoals };
}

/** "Fold the watch": the compact Watch Slip, each line honest about what could not be compared. */
export function watchSlip(previous: BrowserObservation | null, current: BrowserObservation | null, marks: readonly VisitMark[]): string[] {
  const d = soundingDelta(previous, current);
  if (d.previousAtMs == null || d.currentAtMs == null) return ["Watch slip: no comparable earlier reading in this browser."];
  const usd = (n: number) => money(n);
  const lines = [`Watch slip · ${dated(d.previousAtMs)} → ${dated(d.currentAtMs)}`];
  lines.push(d.psi ? `PSI ${d.psi.from.toFixed(1)} → ${d.psi.to.toFixed(1)} (${d.psi.to - d.psi.from >= 0 ? "+" : "−"}${Math.abs(d.psi.to - d.psi.from).toFixed(1)})` : "PSI: not comparable");
  lines.push(d.supply ? `Supply (${d.supply.count} comparable coins) ${usd(d.supply.from)} → ${usd(d.supply.to)}` : "Supply: not comparable");
  if (d.shoals) {
    const gap = d.shoals.unmatchedPrev + d.shoals.unmatchedCur;
    const scope = `${d.shoals.comparable} comparable ${d.shoals.comparable === 1 ? "coin" : "coins"}${gap > 0 ? `; ${gap} uncompared` : ""}`;
    lines.push(`Shoals (${scope}): ${d.shoals.entered.length} newly off peg${d.shoals.entered.length ? ` (${d.shoals.entered.slice(0, 3).join(", ")})` : ""}, ${d.shoals.left.length} back on peg${d.shoals.left.length ? ` (${d.shoals.left.slice(0, 3).join(", ")})` : ""}`);
  } else lines.push("Shoals: not comparable");
  const kept = marks.filter((m) => m.savedAt < d.currentAtMs!);
  if (kept.length > 1) lines.push(`Remembered visits: ${kept.length}, the earliest ${dated(kept[0].savedAt)}`);
  return lines;
}

/**
 * PSI across the remembered visits and the current reading, only where each is comparable with the latest (same
 * method, complete inputs); null below three readings (the digest already compares two).
 */
export function visitTrail(remembered: readonly VisitMark[], current: BrowserObservation | null): ReportSentence | null {
  if (!current) return null;
  const marks = [...remembered.filter((m) => m.savedAt < current.savedAt).slice(-7), visitMark(current)];
  if (marks.length < 3) return null;
  const method = marks.at(-1)!.psi.method;
  const steps = marks.map((m) => m.psi.complete && m.psi.method === method ? `${m.psi.score.toFixed(1)} (${dated(m.savedAt).slice(0, 10)})` : `not comparable (${dated(m.savedAt).slice(0, 10)})`);
  return { text: `PSI across your last ${marks.length} readings: ${steps.join(" → ")}.`, inputs: marks.map((m) => input(`Reading ${dated(m.savedAt)}`, { psi: m.psi.score, method: m.psi.method, complete: m.psi.complete, offPeg: m.offPeg })) };
}

/** One prior baseline (and the remembered marks) for the visit, including after this visit's single write. */
export function createReadingSession(storage: () => ReadingStorage, nowMs: number) {
  let ring: ReadingRing = { last: null, marks: [] }, unavailable = false, saved = false, legacy = false;
  const listeners = new Set<() => void>();
  try {
    const disk = storage(), raw = disk.getItem(READING_KEY);
    if (raw != null) ring = parseRing(raw, nowMs) ?? ring;
    else {
      const old = disk.getItem(LEGACY_READING_KEY);
      legacy = old != null;
      ring = parseRing(old, nowMs) ?? ring;
    }
  } catch { unavailable = true; }
  let state = { prior: ring.last, marks: ring.marks, unavailable };
  const publish = () => { state = { prior: ring.last, marks: ring.marks, unavailable }; for (const fn of listeners) fn(); };
  const clear = () => {
    saved = true;
    ring = { last: null, marks: [] };
    publish();
  };
  return {
    onStorage(event: StorageEvent) {
      if (event.newValue != null || (event.key != null && event.key !== READING_KEY && event.key !== LEGACY_READING_KEY)) return;
      try {
        // A v1 removal during migration leaves the v2 record in place.
        if (event.key === LEGACY_READING_KEY && storage().getItem(READING_KEY) != null) return;
      } catch { unavailable = true; }
      clear();
    },
    canSave: () => !saved && !unavailable,
    getSnapshot: () => state,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    save(record: BrowserObservation): boolean {
      if (saved || unavailable) return false;
      if (!ObservationSchema.safeParse(record).success) return false;
      const now = Math.max(record.savedAt, Date.now());
      if (!parseObservation(serializeObservation(record), now)) return false;
      try {
        const disk = storage();
        const latest = disk.getItem(READING_KEY) ?? disk.getItem(LEGACY_READING_KEY);
        if (latest == null && (ring.last || ring.marks.length)) { clear(); return false; }
        const current = parseRing(latest, now);
        if (current?.last && current.last.savedAt > record.savedAt) return false;
        const marks = [...(current?.marks ?? []).filter((m) => m.savedAt < record.savedAt), visitMark(record)];
        const serialized = serializeRing({ last: record, marks });
        if (!serialized) return false;
        disk.setItem(READING_KEY, serialized);
        saved = true;
        if (legacy) { try { disk.removeItem(LEGACY_READING_KEY); } catch { /* the v1 copy is harmless once v2 is written */ } }
        return true;
      } catch { unavailable = true; publish(); return false; }
    },
    forget() {
      try { const disk = storage(); disk.removeItem(READING_KEY); disk.removeItem(LEGACY_READING_KEY); } catch { unavailable = true; }
      clear();
    },
  };
}
