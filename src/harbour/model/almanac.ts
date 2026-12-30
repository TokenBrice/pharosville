/**
 * THE WATCH ALMANAC: the harbour's natural phenomena for the visitor's day, deterministic (seeded by the date alone) and
 * never a market signal. It says only what the calendar and the record hold:
 *   season      the meteorological season of the visitor's hemisphere (calendar month)
 *   dry         the Mediterranean ground year's dryness (world/ground-year drySeasonAt: the falls run thin, the turf cures)
 *   moon        the mean synodic phase at local noon (astronomical; no ephemeris corrections) and its illuminated share
 *   tide        spring tides near new and full moon, neap tides near the quarters (the sea's own rhythm; never the
 *               harbour's "tide gauge", which is a supply reading)
 *   kigo        the day's season word, one of its season's list, picked by a hash of the date (the same all day, for
 *               everyone on that date)
 *   anniversaries   wrecks whose FULL death date falls on today (the cove's lit tōrō)
 *   remembered      wrecks with a month-only death date in today's month (the cove's unprinted washi strips)
 * Pure: the caller passes the day; unit-tested in almanac.test.ts. `lines` is its plain-text reading (a DOM list).
 */
import { drySeasonAt } from "../world/ground-year";
import { anniversaryToday, monthRemembranceToday, yearsSince } from "./anniversary";

export type AlmanacSeason = "spring" | "summer" | "autumn" | "winter";
export type MoonName = "new moon" | "waxing crescent" | "first quarter" | "waxing gibbous" | "full moon" | "waning gibbous" | "last quarter" | "waning crescent";
export type TideName = "spring tides" | "neap tides" | "middling tides";

/** Mean synodic month (days) and a reference new moon (2000-01-06 18:14 UTC). */
export const SYNODIC_DAYS = 29.530588853;
export const NEW_MOON_EPOCH_MS = Date.UTC(2000, 0, 6, 18, 14);
/** Phase window (share of the month either side of new / full, or of a quarter) that reads as spring / neap tides. */
export const TIDE_WINDOW = 0.07;

/** The day's season words, per season (northern-equivalent order; the southern hemisphere shifts by six months). */
export const ALMANAC_KIGO: Readonly<Record<AlmanacSeason, readonly string[]>> = {
  spring: ["haze over the moles", "spring tide pools", "swallows return", "warm rain on the quays", "plum wind", "long dusk"],
  summer: ["cicadas on the Acropolis", "still noon water", "evening cool", "sea fireflies", "salt on the stones", "the dry wind"],
  autumn: ["first rains", "clear moon", "geese crossing", "the falls run full", "red leaves in the garden", "cold dew"],
  winter: ["short day", "the north wind", "frost on the decks", "winter moon", "quiet harbour", "the long night"],
};

export interface AlmanacWreck { id: string; symbol: string; name?: string; deathDate: string }
export interface AlmanacRemembrance { id: string; symbol: string; years: number | null }

export interface WatchAlmanac {
  /** The visitor's calendar day, YYYY-MM-DD. */
  dateKey: string;
  season: AlmanacSeason;
  /** 0 (green turf) … 1 (height of the dry season). */
  dry: number;
  moon: { phase: number; name: MoonName; illumination: number };
  tide: TideName;
  kigo: string;
  anniversaries: AlmanacRemembrance[];
  remembered: AlmanacRemembrance[];
  /** The almanac in plain words, one line each. */
  lines: string[];
}

const pad = (n: number) => String(n).padStart(2, "0");
export const almanacDateKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** FNV-1a of the date key: the day's seed. */
export function almanacSeed(dateKey: string): number {
  let h = 2166136261;
  for (let i = 0; i < dateKey.length; i++) { h ^= dateKey.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Meteorological season of a calendar month (0 = January); the southern hemisphere is six months on. */
export function almanacSeason(month: number, southern = false): AlmanacSeason {
  const m = ((month + (southern ? 6 : 0)) % 12 + 12) % 12;
  return m >= 2 && m <= 4 ? "spring" : m >= 5 && m <= 7 ? "summer" : m >= 8 && m <= 10 ? "autumn" : "winter";
}

/** Mean moon phase 0..1 (0 new, 0.5 full) at an instant. */
export function moonPhaseAt(ms: number): number {
  const days = (ms - NEW_MOON_EPOCH_MS) / 86_400_000;
  return ((days / SYNODIC_DAYS) % 1 + 1) % 1;
}

export function moonName(phase: number): MoonName {
  const names: MoonName[] = ["new moon", "waxing crescent", "first quarter", "waxing gibbous", "full moon", "waning gibbous", "last quarter", "waning crescent"];
  return names[Math.floor(((phase + 1 / 16) % 1) * 8)];
}

/** Spring tides near new / full moon, neap tides near the quarters, else middling. */
export function tideFor(phase: number): TideName {
  const toSyzygy = Math.min(phase % 0.5, 0.5 - (phase % 0.5));
  if (toSyzygy <= TIDE_WINDOW) return "spring tides";
  const toQuarter = Math.abs((phase % 0.5) - 0.25);
  return toQuarter <= TIDE_WINDOW ? "neap tides" : "middling tides";
}

/** Day of the year phase (0 = 1 January) on the northern-equivalent calendar (the ground year's uSeasonPhase). */
function yearPhase(d: Date, southern: boolean): number {
  // calendar dates, not elapsed local time: a DST change makes one local day 23 h, another 25 h
  const y = d.getFullYear(), start = Date.UTC(y, 0, 1);
  const p = (Date.UTC(y, d.getMonth(), d.getDate()) - start) / (Date.UTC(y + 1, 0, 1) - start);
  return southern ? (p + 0.5) % 1 : p;
}

export function watchAlmanac(today: Date, wrecks: readonly AlmanacWreck[] = [], opts: { southern?: boolean } = {}): WatchAlmanac {
  const southern = opts.southern ?? false;
  const dateKey = almanacDateKey(today);
  const noon = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12).getTime();
  const phase = moonPhaseAt(noon);
  const season = almanacSeason(today.getMonth(), southern);
  const words = ALMANAC_KIGO[season];
  const kigo = words[almanacSeed(dateKey) % words.length];
  const seen = new Set<string>();
  const anniversaries: AlmanacRemembrance[] = [], remembered: AlmanacRemembrance[] = [];
  // grouped cleanly: one entry per coin (a duplicated record never doubles a lantern), in symbol order
  for (const w of [...wrecks].sort((a, b) => a.symbol.localeCompare(b.symbol) || a.id.localeCompare(b.id))) {
    if (seen.has(w.id)) continue;
    if (anniversaryToday(w.deathDate, today)) { seen.add(w.id); anniversaries.push({ id: w.id, symbol: w.symbol, years: yearsSince(w.deathDate, today) }); }
    else if (monthRemembranceToday(w.deathDate, today)) { seen.add(w.id); remembered.push({ id: w.id, symbol: w.symbol, years: yearsSince(w.deathDate, today) }); }
  }
  const dry = drySeasonAt(yearPhase(today, southern));
  const illumination = (1 - Math.cos(2 * Math.PI * phase)) / 2;
  const tide = tideFor(phase);
  const name = moonName(phase);
  const ago = (r: AlmanacRemembrance) => (r.years != null ? `${r.symbol} (${r.years} ${r.years === 1 ? "year" : "years"})` : r.symbol);
  const lines = [
    `${season[0].toUpperCase()}${season.slice(1)} · ${kigo}`,
    `${name[0].toUpperCase()}${name.slice(1)}, ${Math.round(illumination * 100)}% lit · ${tide}`,
    dry >= 0.5 ? "The dry season: the falls run thin" : dry > 0.05 ? "The ground is drying" : "The wet season: the falls run full",
  ];
  if (anniversaries.length) lines.push(`Lanterns for ${anniversaries.map(ago).join(", ")}`);
  if (remembered.length) lines.push(`Remembered this month: ${remembered.map(ago).join(", ")}`);
  return { dateKey, season, dry, moon: { phase, name, illumination }, tide, kigo, anniversaries, remembered, lines };
}
