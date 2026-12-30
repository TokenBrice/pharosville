/**
 * The harbourmaster's watch (12-M7b, opt-in `W`, D-5) and the idle breath (12-M7a). Pure logic, unit-tested.
 *
 * Watch subjects are ranked from named model fields, at most one per reason, in this order:
 *  - the Pharos: its lamp burns amber or red (readings.psi.lamp, the PSI band), from a current stability reading;
 *  - mover: the largest absolute 24 h supply change (|supply − Σ circulatingPrevDay|), at least WATCH_MOVER_MIN_USD;
 *  - the Shoals: at least WATCH_SHOALS_MIN boats off peg (readings.shoals), from current peg readings;
 *  - depeg: the worst current depeg (activeDepeg, largest |pegDeviationBps|);
 *  - the Storm-signal Station: its shapes are hoisted (readings.weather.band Watch or worse), from current stress readings;
 *  - alert: the worst individual DEWS Alert-or-worse coin (band, then score), from current stress readings, even when
 *    the supply-weighted aggregate weather is CALM (a small coin can be in distress on a clear day);
 *  - launch: the largest coin with the model’s qualified maiden flag;
 *  - Wreck Cove: a dead coin's anniversary today (a full recorded death date, the panel's "anniversary today").
 * A landmark speaks its own hover tag's words (facts.ts), so the watch, the tag and the panel say the same thing, and
 * it is a stop only while its reading is current (A15); every stop also needs current fleet readings.
 * The watch is never started by idleness; the idle breath never travels.
 *
 * The Eight Views of PharosVille (Hakkei, Phase 4): each stop carries its print title (HAKKEI_TITLE), and only a
 * ranked stop has one, so a title is printed exactly while the reading that makes the stop holds. Nothing here
 * invents a view: no title without its stop, no stop without its current reading.
 *
 * Eight views, every day (eightViews): the qualified conditions come first; the remaining stations are filled with
 * timeless vantages of the archipelago (the Pharos at evening, the arch from the waterline, the floating atlas, the
 * garden's still water, the grand harbour at Ethereum, …). A vantage is a place, never a claim: its line is that
 * place's own live tag reading, and it is offered only while the fleet readings are current.
 */
import { PHAROSVILLE_ENDPOINT_REGISTRY } from "@shared/lib/pharosville-endpoint-registry";
import type { CameraPreset } from "../engine/camera-rig";
import { FRESHNESS_RATIOS } from "@shared/lib/status-thresholds";
import { isCoreBoat, type DewsBand, type EndpointKey, type HarbourModel } from "../model/types";
import { anniversaryToday, worldToday } from "../model/anniversary";
import { harbourFact, landmarkFact, seaGapLine, stationFact } from "./facts";
import { coverageLabel, hasObservations, readingCoverage } from "./source-state";
import { money } from "./format";
import { PLACE_NAME } from "./places";

export const WATCH_MOVER_MIN_USD = 1e6;
/** Dwell at each subject (s) once the glide has landed. */
export const WATCH_DWELL_S = 20;
/** P2-C the opt-in Long Watch: a slower, contemplative dwell at each subject (s). */
export const LONG_WATCH_DWELL_S = 45;

/** The Shoals are a stop of their own from this many boats off peg (one is the depeg stop's ship). */
export const WATCH_SHOALS_MIN = 2;

export interface WatchCoin {
  id: string; symbol: string; supply: number | null; activeDepeg: boolean; pegDeviationBps: number | null; prevDay: number | null; maiden: boolean;
  /** The coin's own DEWS band and score (current stress readings only). */
  dews?: DewsBand | null; dewsScore?: number | null;
}
/** A qualified live condition: a stop exists only while its reading holds. */
export type WatchCondition = "mover" | "depeg" | "launch" | "pharos" | "shoals" | "station" | "anniversary" | "alert";
/** A condition, or a timeless vantage filling the Eight Views. */
export type WatchReason = WatchCondition | "vantage";
/**
 * A ship (`id` = coin id) or a landmark (`id` = its landmark id, `name` = its place name). `hakkeiTitle`: the stop's
 * print title among the Eight Views (HAKKEI_TITLE), present on every ranked stop since a stop exists only while its
 * reading holds.
 */
export interface WatchStop {
  id: string; kind: "boat" | "landmark" | "harbour" | "view"; reason: WatchReason; line: string; name?: string; hakkeiTitle?: string;
  /** A vantage seen from a named camera view (the arch from the Waterline, the archipelago from the Atlas). */
  view?: "waterline" | "atlas";
}
/** The landmark stops a reading supports now (watchLandmarks), each already in its tag's words. */
export type WatchLandmarks = Partial<Record<"pharos" | "shoals" | "station" | "anniversary", string>>;

/** The Eight Views of PharosVille: one woodblock print title per watch station, printed only at a live stop. */
export const HAKKEI_TITLE: Readonly<Record<WatchCondition, string>> = {
  pharos: "Evening Glow at The Pharos",
  mover: "Returning Sails at The Red Passage",
  shoals: "Reefed Canvas on The Shoals",
  depeg: "Distressed Keel on The Reef",
  station: "Squall Warning at The Storm Mast",
  launch: "Maiden Sail from The Shipyard",
  anniversary: "Lanterns on Wreck Cove",
  alert: "Storm Pennant under a Clear Sky",
};

/** DEWS bands at Alert or worse, worst first. */
export const ALERT_BANDS: readonly DewsBand[] = ["DANGER", "WARNING", "ALERT"];
const bandRank = (b: DewsBand | null | undefined) => (b ? ALERT_BANDS.indexOf(b) : -1);
/** The coins at DEWS Alert or worse, worst first (band, then score, then supply), from any list carrying bands. */
export function alertCoins<T extends { id: string; dews?: DewsBand | null; dewsScore?: number | null; supply?: number | null }>(coins: readonly T[]): T[] {
  return coins.filter((c) => bandRank(c.dews) >= 0).sort((a, b) => bandRank(a.dews) - bandRank(b.dews)
    || (b.dewsScore ?? -1) - (a.dewsScore ?? -1) || (b.supply ?? -1) - (a.supply ?? -1) || a.id.localeCompare(b.id));
}
const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

const LANDMARK_ID = { pharos: "pharos", shoals: "shoals", station: "storm-mast", anniversary: "wreck-cove" } as const;
const landmarkStop = (reason: keyof typeof LANDMARK_ID, line: string): WatchStop =>
  ({ id: LANDMARK_ID[reason], kind: "landmark", reason, line, name: PLACE_NAME[LANDMARK_ID[reason]], hakkeiTitle: HAKKEI_TITLE[reason] });

export function rankWatch(coins: readonly WatchCoin[], current: { fleet: boolean; peg: boolean; stress?: boolean } = { fleet: true, peg: true }, landmarks: WatchLandmarks = {}): WatchStop[] {
  const out: WatchStop[] = [];
  const taken = new Set<string>();
  const add = (c: WatchCoin | undefined, reason: WatchCondition, line: string) => { if (c && !taken.has(c.id)) { taken.add(c.id); out.push({ id: c.id, kind: "boat", reason, line, hakkeiTitle: HAKKEI_TITLE[reason] }); } };
  const place = (reason: keyof WatchLandmarks) => { const line = landmarks[reason]; if (line && current.fleet) out.push(landmarkStop(reason, line)); };
  place("pharos");

  let mover: WatchCoin | undefined, dMax = WATCH_MOVER_MIN_USD;
  for (const c of coins) {
    if (!current.fleet || c.supply == null || c.prevDay == null) continue;
    const d = Math.abs(c.supply - c.prevDay);
    if (d >= dMax) { dMax = d; mover = c; }
  }
  if (mover?.supply != null && mover.prevDay != null) add(mover, "mover", `biggest supply change in 24 h among comparable coins (${money(mover.supply - mover.prevDay, { signed: true })})`);
  if (current.peg) place("shoals");

  let depeg: WatchCoin | undefined, bMax = -1;
  for (const c of coins) {
    if (!current.fleet || !current.peg || !c.activeDepeg || c.pegDeviationBps == null) continue;
    const b = Math.abs(c.pegDeviationBps);
    if (b > bMax) { bMax = b; depeg = c; }
  }
  if (depeg) add(depeg, "depeg", `worst depeg now (${Math.round(depeg.pegDeviationBps ?? 0)} bps off peg)`);
  place("station");

  // an individual early warning, eligible even when the aggregate weather is calm
  if (current.fleet && current.stress) {
    const alerts = alertCoins(coins);
    const worst = alerts.find((c) => !taken.has(c.id));
    if (worst?.dews) add(worst, "alert", `DEWS ${titleCase(worst.dews)}${worst.dewsScore != null ? ` ${Math.round(worst.dewsScore)}` : ""} · ${alerts.length} ${alerts.length === 1 ? "coin" : "coins"} at Alert or worse`);
  }

  let launch: WatchCoin | undefined;
  for (const c of coins) if (current.fleet && c.maiden && c.supply != null && c.supply > (launch?.supply ?? 0)) launch = c;
  if (launch) add(launch, "launch", "new to the register this week");
  place("anniversary");
  return out;
}

/** Age the installed model's evidence; newer feed rows must never be joined to older boats. */
function currentSource(model: HarbourModel | null, key: EndpointKey, nowMs: number): boolean {
  const truth = model?.truth[key];
  return truth?.state === "current" && truth.sourceUpdatedAtMs != null
    && Math.max(0, (nowMs - truth.sourceUpdatedAtMs) / 1000) <= PHAROSVILLE_ENDPOINT_REGISTRY[key].metaMaxAgeSec * FRESHNESS_RATIOS.DEGRADED;
}
export function watchSources(model: HarbourModel | null, nowMs: number): { fleet: boolean; peg: boolean } {
  return { fleet: currentSource(model, "stablecoins", nowMs), peg: currentSource(model, "pegSummary", nowMs) };
}
/** Current stress (DEWS) readings, aged like the others. */
export const stressCurrent = (model: HarbourModel | null, nowMs: number): boolean => currentSource(model, "stress", nowMs);

/** Wreck Cove's line on a dead coin's anniversary, in the panel's words; null when no recorded death falls today. */
export function anniversaryLine(model: HarbourModel | null, today: Date): string | null {
  const dead = (model?.readings?.wrecks ?? []).filter((w) => anniversaryToday(w.deathDate, today));
  if (!dead.length) return null;
  if (dead.length === 1) return `${dead[0].symbol} died on this day in ${dead[0].deathDate.slice(0, 4)}: anniversary today`;
  return `${dead.map((w) => `${w.symbol} (${w.deathDate.slice(0, 4)})`).join(", ")} died on this day: anniversaries today`;
}

/**
 * The landmarks whose current readings make them worth a stop, each in its hover tag's words (never a reason the
 * readings do not give): the Pharos while its lamp burns amber or red, the Shoals from WATCH_SHOALS_MIN boats off peg,
 * the Storm-signal Station while its shapes are hoisted, Wreck Cove on a recorded death's anniversary (the visitor's
 * calendar, `today`). A stale, aged or missing reading is no stop.
 */
export function watchLandmarks(model: HarbourModel | null, nowMs: number, today: Date = worldToday()): WatchLandmarks {
  const r = model?.readings, out: WatchLandmarks = {};
  if (!model || !r) return out;
  const psi = r.psi;
  if (currentSource(model, "stability", nowMs) && psi.lit && !psi.stale && psi.score != null && (psi.lamp === "amber" || psi.lamp === "red")) out.pharos = landmarkFact("pharos", model, null).fact;
  if (currentSource(model, "pegSummary", nowMs) && r.shoals.length >= WATCH_SHOALS_MIN) out.shoals = landmarkFact("shoals", model, null).fact;
  const line = stationFact(model);
  if (currentSource(model, "stress", nowMs) && r.weather.band != null && r.weather.band !== "CALM" && !line.endsWith("unavailable.")) out.station = line;
  const anniversary = anniversaryLine(model, today);
  if (anniversary) out.anniversary = anniversary;
  return out;
}

export function modelWatch(model: HarbourModel | null, nowMs: number, today: Date = worldToday()): WatchStop[] {
  return rankWatch((model?.boats ?? []).filter((b) => isCoreBoat(b) && b.state !== "wrecked").map((b) => ({ id: b.id, symbol: b.symbol, supply: b.supply, prevDay: b.supplyPrevDay ?? null, maiden: b.maiden, activeDepeg: b.activeDepeg, pegDeviationBps: b.pegDeviationBps, dews: b.dews, dewsScore: b.dewsScore })),
    { ...watchSources(model, nowMs), stress: stressCurrent(model, nowMs) }, watchLandmarks(model, nowMs, today));
}

/** The Eight Views. */
export const HAKKEI_COUNT = 8;

/**
 * The timeless vantages that fill the Eight Views, in the order they are offered. Each names its place and speaks
 * that place's live tag reading (never a claim of its own); `skip` names the condition that already shows the place.
 */
export const VANTAGES: ReadonlyArray<{ title: string; stop: Omit<WatchStop, "reason" | "line" | "hakkeiTitle">; skip?: WatchCondition }> = [
  { title: "Evening Glow at The Pharos", stop: { id: "pharos", kind: "landmark", name: PLACE_NAME.pharos }, skip: "pharos" },
  { title: "Arch of the Heptastadion", stop: { id: "heptastadion-arch", kind: "landmark", name: PLACE_NAME["heptastadion-arch"], view: "waterline" } },
  { title: "The Floating Atlas", stop: { id: "atlas", kind: "view", name: "The Archipelago", view: "atlas" } },
  { title: "Still Water in Stroll Garden", stop: { id: "stroll-garden", kind: "landmark", name: PLACE_NAME["stroll-garden"] } },
  { title: "Grand Harbour at Ethereum", stop: { id: "Ethereum", kind: "harbour", name: "Ethereum Harbour" } },
  { title: "Clearing Weather at The Storm Mast", stop: { id: "storm-mast", kind: "landmark", name: PLACE_NAME["storm-mast"] }, skip: "station" },
  { title: "Night Rain on The Far Ports", stop: { id: "far-ports", kind: "landmark", name: PLACE_NAME["far-ports"] } },
  { title: "Autumn Moon over Reserve Anchorage", stop: { id: "reserve-anchorage", kind: "landmark", name: PLACE_NAME["reserve-anchorage"] } },
  // ninth: offered only when a vantage above has nothing to say; its print (HAKKEI_POSE) also frames the live Shoals
  // condition, which is keyed to it by place (hakkeiPoseFor)
  { title: "Wild Geese over The Shoals", stop: { id: "shoals", kind: "landmark", name: PLACE_NAME.shoals }, skip: "shoals" },
];

/**
 * P3-06 the Eight Views as eight prints (VIS-CAM-03): each print's authored framing, keyed by its title, so a condition
 * and a vantage of one place share it (the Pharos' Evening Glow). Each field overrides the stop's selection framing (rig
 * convention: pitch > 0 looks down, the eye at +(sin yaw, cos yaw)·d): `target` an absolute aim, `lift` metres above
 * it, `third` the subject on the left (−1) or right (+1) third, `towardLight` the lens turned to the sun (the moon at
 * night) so the subject stands against the lit sky. The Arch and the Atlas keep their named views (stop.view).
 */
export interface HakkeiPose {
  target?: readonly [number, number, number]; distance?: number; pitchDeg?: number; yawDeg?: number; fovDeg?: number;
  lift?: number; third?: -1 | 1; towardLight?: boolean;
}
export const HAKKEI_POSE: Readonly<Partial<Record<string, HakkeiPose>>> = {
  "Evening Glow at The Pharos": { distance: 210, pitchDeg: 9, fovDeg: 36, lift: 9, towardLight: true },
  "Still Water in Stroll Garden": { target: [-158, 6, 70], distance: 125, pitchDeg: 18, yawDeg: -12, fovDeg: 40 },
  "Grand Harbour at Ethereum": { pitchDeg: 7 },
  "Clearing Weather at The Storm Mast": { third: 1 },
  "Night Rain on The Far Ports": { fovDeg: 30 },
  "Autumn Moon over Reserve Anchorage": { towardLight: true },
  "Wild Geese over The Shoals": { pitchDeg: 6, fovDeg: 46 },
};

/**
 * A stop's print framing: its own title's pose, else (a place, not a ship) the pose of that place's vantage, so a
 * live condition at a place shares the place's print (Reefed Canvas on The Shoals → Wild Geese over The Shoals,
 * Squall Warning at The Storm Mast → Clearing Weather at The Storm Mast). A named-view vantage keeps its view.
 */
export function hakkeiPoseFor(stop: Pick<WatchStop, "id" | "kind" | "hakkeiTitle">): HakkeiPose | undefined {
  const own = HAKKEI_POSE[stop.hakkeiTitle ?? ""];
  if (own || stop.kind === "boat") return own;
  const v = VANTAGES.find((x) => x.stop.kind === stop.kind && x.stop.id === stop.id && !x.stop.view);
  return v && HAKKEI_POSE[v.title];
}

/** What a print's framing must respect: the rig's zoom limits and pan clamp (x, z), the viewport and the light. */
export interface HakkeiEnv {
  minDistance: number; maxDistance: number; bounds: { min: { x: number; y: number }; max: { x: number; y: number } };
  /** Viewport width / height. */
  aspect: number;
  /**
   * Direction to the painted sun disc (the painted moon at night), world; with `y`, a print turned to the light also
   * keeps the disc inside the frame's upper field (its pitch looks no lower than the disc's elevation allows).
   */
  light?: { x: number; y?: number; z: number };
  /** The heading the rig may take for a wanted one (radians): the store's landingYaw. */
  yaw?: (want: number) => number;
}

/** A print turned to the light keeps the painted disc within this share of the vertical half-field (clear of the top). */
export const LIGHT_FIELD = 0.8;

/**
 * A print's framing from the stop's selection framing `base` about its subject `anchor`: the authored fields replace
 * the base's; the base's screen offset (its panel-aware fit) turns with the heading and scales with the view; a lens
 * alone keeps the subject's size (the long lens stands back); distance, pitch, lens and aim stay in the rig's limits.
 */
export function hakkeiFrame(base: CameraPreset, anchor: readonly [number, number, number], pose: HakkeiPose, env: HakkeiEnv): CameraPreset {
  const rad = Math.PI / 180, clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  const half = (fovDeg: number) => Math.tan((fovDeg * rad) / 2);
  const fovDeg = clamp(pose.fovDeg ?? base.fovDeg, 20, 70);
  const distance = clamp(pose.distance ?? (base.distance * half(base.fovDeg)) / half(fovDeg), env.minDistance, Math.max(env.minDistance, env.maxDistance));
  const l = env.light;
  let yaw = (pose.yawDeg ?? base.yawDeg) * rad;
  if (pose.towardLight && l && Math.hypot(l.x, l.z) > 0.05) yaw = Math.atan2(-l.x, -l.z);
  if (env.yaw) yaw = env.yaw(yaw);
  let x: number, y: number, z: number;
  if (pose.target) [x, y, z] = pose.target;
  else {
    const k = (distance * half(fovDeg)) / (base.distance * half(base.fovDeg)), turn = yaw - base.yawDeg * rad;
    const ox = base.target[0] - anchor[0], oz = base.target[2] - anchor[2], c = Math.cos(turn), s = Math.sin(turn);
    x = anchor[0] + k * (ox * c + oz * s); y = anchor[1] + k * (base.target[1] - anchor[1]); z = anchor[2] + k * (oz * c - ox * s);
  }
  y += pose.lift ?? 0;
  if (pose.third) {
    // the aim slides along the camera's right (cos yaw, 0, −sin yaw), leaving the subject on that third
    const w = (-pose.third / 3) * distance * half(fovDeg) * env.aspect;
    x += w * Math.cos(yaw); z -= w * Math.sin(yaw);
  }
  let pitchDeg = clamp(pose.pitchDeg ?? base.pitchDeg, 0, 80);
  if (pose.towardLight && l?.y != null && Math.hypot(l.x, l.z) > 0.05) {
    // the disc stands (elevation + pitch) above the frame's centre: keep it within LIGHT_FIELD of the half-field
    const elevDeg = Math.atan2(l.y, Math.hypot(l.x, l.z)) / rad, room = LIGHT_FIELD * (fovDeg / 2) - elevDeg;
    if (elevDeg > 0 && room >= 0) pitchDeg = Math.min(pitchDeg, room);
  }
  return {
    ...base, target: [clamp(x, env.bounds.min.x, env.bounds.max.x), y, clamp(z, env.bounds.min.y, env.bounds.max.y)],
    distance, fovDeg, pitchDeg, yawDeg: yaw / rad,
  };
}

/** The garden's line when it can make no claim about depegs (peg readings stale, aged, unavailable or empty). */
export const GARDEN_NO_PEG = "the garden's still water · no current peg readings, so no claim about depegs";

/** Stroll Garden's line: still water claims no depeg only from current, complete peg readings across every core coin. */
function gardenLine(model: HarbourModel, peg: boolean): string {
  if (!peg || model.truth.pegSummary.state !== "current") return GARDEN_NO_PEG;
  const n = model.readings.shoals.length;
  // Confirmed active depegs stand even if numeric pegDeviationBps rows are absent.
  if (n > 0) return `${n} ${n === 1 ? "coin" : "coins"} off peg beyond the garden's still water`;
  if (!hasObservations(model, "pegSummary")) return GARDEN_NO_PEG;
  const gap = seaGapLine(model);
  if (gap) return `the garden's still water · ${gap}`;
  const cov = readingCoverage(model, "pegSummary");
  if (cov == null) return "still water: no coin observed off peg among covered coins; supply coverage unavailable";
  const allCoreObserved = model.boats.every((b) => !isCoreBoat(b) || b.state === "wrecked" || !b.nullPeg);
  return cov < 1 || !allCoreObserved
    ? `still water: no coin observed off peg among the ${coverageLabel(cov)} of tracked supply with peg readings`
    : "still water: no coin off peg in the current readings";
}

/**
 * A vantage's live line: its place's own tag reading (the archipelago's: its fleet and harbours). `peg` = the peg
 * readings are current and unaged (watchSources): without them the garden claims nothing and the Shoals say nothing.
 */
function vantageLine(model: HarbourModel, stop: Omit<WatchStop, "reason" | "line" | "hakkeiTitle">, peg: boolean, nowMs: number): string {
  if (stop.kind === "harbour") return harbourFact(stop.id, model);
  if (stop.kind === "view") {
    const n = model.boats.filter((b) => b.state !== "wrecked").length, piered = model.harbours.filter((h) => h.piered).length;
    return `${n} ${n === 1 ? "vessel" : "vessels"} across ${piered} chain ${piered === 1 ? "harbour" : "harbours"} and the Far Ports`;
  }
  if (stop.id === "heptastadion-arch") {
    const sailing = model.boats.filter((b) => b.state === "circuit").length;
    return `${sailing} ${sailing === 1 ? "vessel" : "vessels"} on the circuit between the harbours`;
  }
  if (stop.id === "stroll-garden") return gardenLine(model, peg);
  if (stop.id === "shoals" && !peg) return "";
  if (stop.id === "pharos" && !currentSource(model, "stability", nowMs)) return "PSI unavailable.";
  if (stop.id === "storm-mast" && !currentSource(model, "stress", nowMs)) return "Stress readings unavailable.";
  return landmarkFact(stop.id, model, null).fact;
}

/**
 * P2-C the outer-port rotation: the seven outer islands' port monuments (layout archipelago.portMonuments, by their exact
 * layout chain names), one a day, offered as a vantage after the Grand Harbour. A place, never a claim: its line is the
 * harbour's own tag reading, and only while the model carries that harbour.
 */
export const OUTER_PORTS: readonly string[] = ["Arbitrum", "BSC", "Base", "Hyperliquid L1", "Polygon", "Solana", "Tron"];
export function outerPortOfDay(today: Date): string {
  const day = Math.floor(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / 864e5);
  return OUTER_PORTS[((day % OUTER_PORTS.length) + OUTER_PORTS.length) % OUTER_PORTS.length]!;
}
export const outerPortTitle = (chain: string): string => `Monument at the Outer Port of ${chain}`;

/**
 * P2-C the incident print: a ship stop for an observed active depeg (the stop exists only while current peg readings
 * confirm it) is framed low and close on her third, as a print of the incident, instead of the plain watch framing.
 */
export const INCIDENT_POSE: HakkeiPose = { pitchDeg: 8, fovDeg: 34, third: -1 };
export function incidentPoseFor(stop: Pick<WatchStop, "kind" | "reason">): HakkeiPose | undefined {
  return stop.kind === "boat" && stop.reason === "depeg" ? INCIDENT_POSE : undefined;
}

/**
 * The Eight Views: the qualified live conditions first (modelWatch), then the timeless vantages until there are
 * HAKKEI_COUNT stops. Only with current fleet readings (no reading, no view at all); a place a condition already
 * shows is not repeated, and a vantage whose place has nothing to say (an empty tag) is left out.
 */
export function eightViews(model: HarbourModel | null, nowMs: number, today: Date = worldToday(), count = HAKKEI_COUNT): WatchStop[] {
  const out = modelWatch(model, nowMs, today).slice(0, count);
  const sources = watchSources(model, nowMs);
  if (!model || !sources.fleet) return out;
  const reasons = new Set(out.map((s) => s.reason)), ids = new Set(out.map((s) => `${s.kind}:${s.id}`));
  const port = outerPortOfDay(today);
  const portStop = model.harbours.some((h) => h.chain === port)
    ? { title: outerPortTitle(port), stop: { id: port, kind: "harbour" as const, name: `${port} Harbour` } } : null;
  const order = portStop ? VANTAGES.flatMap((v) => (v.stop.id === "Ethereum" ? [v, portStop] : [v])) : VANTAGES;
  for (const v of order) {
    if (out.length >= count) break;
    if (("skip" in v && v.skip && reasons.has(v.skip)) || ids.has(`${v.stop.kind}:${v.stop.id}`)) continue;
    const line = vantageLine(model, v.stop, sources.peg, nowMs);
    if (!line) continue;
    out.push({ ...v.stop, reason: "vantage", line, hakkeiTitle: v.title });
  }
  return out;
}

/**
 * P2-C the watch's dwell drift: while the watch rests on a vantage, the view breathes ±1.2 % and a metre or two over a
 * WATCH_BREATH_PERIOD_S sine, easing in over its first 4 s (render-only, the rig's breath; zero under reduced motion,
 * which the store never calls it under). A Long Watch breathes slower.
 */
export const WATCH_BREATH_PERIOD_S = 24;
export const WATCH_BREATH_K = 0.012;
const WATCH_BREATH_M = 1.6;
export function watchBreath(dwellS: number, out: { k: number; dx: number; dz: number }, long = false): typeof out {
  if (!(dwellS > 0)) { out.k = out.dx = out.dz = 0; return out; }
  const ramp = Math.min(1, dwellS / 4), e = ramp * ramp * (3 - 2 * ramp);
  const w = (2 * Math.PI * dwellS) / (WATCH_BREATH_PERIOD_S * (long ? 1.6 : 1));
  out.k = WATCH_BREATH_K * Math.sin(w) * e;
  out.dx = WATCH_BREATH_M * Math.sin(w * 0.5) * e;
  out.dz = WATCH_BREATH_M * 0.6 * Math.sin(w * 0.5 + 1.3) * e;
  return out;
}

/**
 * P2-C the 5-second arrival: three orientation anchors, tagged one after another while the wake drifts (wake.ts) once
 * the fleet is ready: the Pharos (market stability), the largest live flagship, then the Shoals, or Stroll Garden when
 * current peg readings show no coin off peg. Nothing without current fleet readings; a flagship only from them.
 */
export type ArrivalAnchor = { hit: { kind: "landmark" | "boat"; id: string }; name: string; line: string };
export function arrivalAnchors(model: HarbourModel | null, nowMs: number): ArrivalAnchor[] {
  const sources = watchSources(model, nowMs);
  if (!model || !sources.fleet) return [];
  const out: ArrivalAnchor[] = [{ hit: { kind: "landmark", id: "pharos" }, name: PLACE_NAME.pharos ?? "The Pharos", line: "market stability" }];
  let flag: HarbourModel["boats"][number] | null = null;
  for (const b of model.boats) {
    if (!isCoreBoat(b) || b.state === "wrecked" || !(typeof b.supply === "number" && b.supply > 0)) continue;
    if (!flag || b.supply > (flag.supply ?? 0)) flag = b;
  }
  if (flag) out.push({ hit: { kind: "boat", id: flag.id }, name: flag.symbol, line: "the largest ship afloat" });
  const liveCore = model.boats.filter((b) => isCoreBoat(b) && b.state !== "wrecked");
  const allPegObserved = liveCore.length > 0 && liveCore.every((b) => !b.nullPeg && b.pegDeviationBps != null);
  const clear = sources.peg && model.truth.pegSummary.state === "current" && model.readings.shoals.length === 0
    && allPegObserved && model.readings.seaState.uncertain !== true;
  out.push(clear
    ? { hit: { kind: "landmark", id: "stroll-garden" }, name: PLACE_NAME["stroll-garden"] ?? "Stroll Garden", line: "no coin off peg in the current readings" }
    : { hit: { kind: "landmark", id: "shoals" }, name: PLACE_NAME.shoals ?? "The Shoals", line: "where coins off peg gather" });
  return out;
}

/** Idle breath: starts after this much stillness (s), one breath per period (s), ±3 % distance. */
export const IDLE_AFTER_S = 180;
export const BREATH_PERIOD_S = 90;
export const BREATH_K = 0.03;
/** Ground drift amplitude of the breath (m): a few metres round home. */
const BREATH_M = 4;

/** The breath offset after `idleS` seconds without input. Zero before IDLE_AFTER_S; eases in over 20 s. */
export function idleBreath(idleS: number, out: { k: number; dx: number; dz: number }): typeof out {
  const t = idleS - IDLE_AFTER_S;
  if (t <= 0) { out.k = out.dx = out.dz = 0; return out; }
  const ramp = Math.min(1, t / 20), e = ramp * ramp * (3 - 2 * ramp);
  const w = (2 * Math.PI * t) / BREATH_PERIOD_S;
  out.k = BREATH_K * Math.sin(w) * e;
  out.dx = BREATH_M * Math.sin(w * 0.5) * e;
  out.dz = BREATH_M * 0.6 * Math.sin(w * 0.5 + 1.3) * e;
  return out;
}
