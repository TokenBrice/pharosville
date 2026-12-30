/**
 * The UI store: one immutable snapshot for React (useSyncExternalStore) plus a per-frame callback
 * list for things that must track the world exactly (tag positions, chart labels). The frame
 * callbacks run inside the engine frame (a WorldSystem registered last), after the camera rig and
 * the sim have advanced and before the composer renders, so DOM tags never lag the hulls.
 */
import { bySupply } from "../model/supply";
import * as THREE from "three";
import { CHAIN_META, resolveChainId } from "@shared/lib/chains";
import { canonicalPlaceId, formatSubject, parseRestrikeSearch, pickToSubject, subjectToPick, type SubjectLink } from "@shared/lib/selection-link";
import { isAwaitingReveal, primaryPointer, TOUCH_COMMIT_PX } from "../engine/input";
import { altitudeAt, glideSeconds, glideTravel, screenGroundOffset, type CameraPreset, type ChaseSample } from "../engine/camera-rig";
import type { Engine } from "../engine/engine";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { isCoreBoat, isTokenizedFund, type Boat, type HarbourModel, type PsiComponentsReading } from "../model/types";
import { PANEL_LANDMARKS, whereabouts, type Whereabouts } from "./facts";
import { terrainOccludes } from "./pick-visibility";
import { UIPicking } from "./picking";
import { civicTop, inPoly, INSPECTABLE_PLACES, islandAt, placeName, plotFor, seaZones, zoneFor } from "./places";
import { boundsCenter, buildPlaceIndex, cycleEntry, HARBOUR_FOCUS_RANGE, inBounds, parseSubjectAliases, placeFor, SUBJECT_ALIAS_PARAMS, type PlaceEntry } from "./place-index";
import { arrivalAnchors, eightViews, hakkeiFrame, hakkeiPoseFor, idleBreath, incidentPoseFor, LONG_WATCH_DWELL_S, watchBreath, watchSources, WATCH_DWELL_S, type WatchStop } from "./watch";
import { CHART_LENSES, type ChartLens } from "./picking";
import type { ProofLens, ProofLensInput } from "../engine/woodblock-post";
import { money } from "./format";
import { PLACE_NAME } from "./places";
import { truthCopy } from "./truth-copy";
import { postcardReceipt, type PostcardFrame } from "./postcard";
import { renderedPresentation } from "./presentation";
import { duskWeight, nextPalette, registerPaletteTokens, type Palette } from "./palette";
import { ElementMeasurements } from "./measurements";
import { footprintBounds, moveToView, onCurvePose, releaseKeyOrbit, shortestYaw, stepKeyOrbit, usableSpace, type CameraView, type ScreenRect, type SubjectBounds } from "./camera-moves";
import { readShortcuts } from "./shortcuts";
import { LEDGER_PANES_MIN_PX, newLedgerContext, type LedgerContext, type LedgerTab, type LedgerView } from "./ledger-state";
import { deadSummaries } from "../model/obituary";
import { yardCoins } from "./yard";
import { RouteLine, type Itinerary } from "../fleet/route-line";
import { landmarkHover } from "../world/landmark-hover";
import { preloadDetails } from "./details";
import { PH_APPROACHING, PH_CASTING_OFF, PH_SAILING } from "../sim/sim";
import { ensureMotionService, getCove, getLayout, getModel, getSim, sameHit, type MotionService, type PickHit, type PickingService } from "./services";

export interface UIState {
  model: HarbourModel | null;
  hover: PickHit | null;
  shipChoices: PickHit[];
  selected: PickHit | null;
  searchOpen: boolean;
  ledgerOpen: boolean;
  ledger?: LedgerContext;
  ledgerOrigin?: boolean;
  guideStop?: number | null;
  chartMode: boolean;
  reducedMotion: boolean;
  /** Slow clock (1 Hz) for text that changes as boats sail. */
  tick: number;
  /** The boat the camera is following (F), if any. */
  follow: string | null;
  /** The screen-reader live line for keyboard moves ([ / ] stepping, follow). */
  announce: string;
  /** A postcard frame is being taken: the overlay UI steps aside. */
  capturing: boolean;
  /** The harbourmaster's watch (W): the current stop's coin and why it is shown, or null. */
  watch: { symbol: string; line: string; inspectable?: boolean } | null;
  /** The current watch stop's Eight Views print title (watch.ts HAKKEI_TITLE), only while that stop's reading holds. */
  watchTitle?: string | null;
  /** The overlay palette (palette.ts): the night bridge after dusk, from the clock's night factor. Absent reads as day. */
  palette?: Palette;
  /** The visitor's own Still world (Sound options), as the motion service reports it; its slip shows while it is on. */
  still?: boolean;
  /** A failed subject link answers once in the polite, transient slip. */
  linkNotice?: string | null;
  /** The focus stack, outermost first: Archipelago › Island › Harbour | Ship (the breadcrumb; Backspace climbs). */
  focusTrail?: FocusCrumb[];
  /** The vessel whose whole voyage is framed (Show voyage), or null. */
  voyage?: string | null;
  /** P2-C the Reader's Loupe: on (the brass button, or Alt held over the canvas) and what it reads, nearest first. */
  loupe?: boolean;
  loupeNotes?: LoupeNote[];
  /** P2-C the Chart Lens (P2-A draws it) and the press-proof lens the woodblock press prints. */
  chartLens?: ChartLens;
  proofLens?: ProofLens;
  /** P2-C the 30 Hz vigil cadence (engine.setVigilMode), the Long Watch pacing and a paused watch. */
  vigil?: boolean;
  longWatch?: boolean;
  watchPaused?: boolean;
  /** P2-C a pan let go of Follow: the slip offers to resume her (never under reduced motion). */
  resumeFollow?: { id: string; symbol: string } | null;
  /** P3-A the reader lowered the Prism of the Pharos (it stands by default while the Pharos's record is open). */
  prismOff?: boolean;
}

/** P2-C one subject inside the Reader's Loupe: its name and the reading it carries (empty when none is current). */
export interface LoupeNote { key: string; hit: PickHit; label: string; detail: string }
/** P2-C the loupe's radius (CSS px) and how many subjects it letters at most; notes refresh at this period (ms). */
export const LOUPE_RADIUS_PX = 110;
export const LOUPE_NOTES_MAX = 4;
export const LOUPE_NOTES_MS = 250;
/** P2-C how long the "Resume following" slip waits before it leaves by itself (ms). */
export const RESUME_FOLLOW_MS = 12000;
/** P2-C wake.ts ARRIVAL_EVENT, repeated so the overlay never imports the arrival chunk (tested equal). */
export const ARRIVAL_EVENT_NAME = "pv:arrival-anchor";
/** P2-C proof lens names (the polite line). */
const PROOF_LABEL: Readonly<Record<ProofLens, string>> = { full: "Full colour", sumi: "Sumi-zuri", aizuri: "Aizuri-e" };

export type FocusLevel = "archipelago" | "island" | "harbour" | "ship" | "place";
/** One level of the focus stack: what it is called and what selecting it opens (null: the whole archipelago). */
export interface FocusCrumb { level: FocusLevel; label: string; subject: PickHit | null }
const ARCHIPELAGO: FocusCrumb = { level: "archipelago", label: "Archipelago", subject: null };

/** Guide stop (0…4) → where its glide lands: the Pharos, Ethereum Harbour, the Shoals, the Storm Station, the Atlas. */
export const GUIDE_FLIGHTS: ReadonlyArray<PickHit | "atlas"> = [
  { kind: "landmark", id: "pharos" }, { kind: "harbour", id: "Ethereum" }, { kind: "landmark", id: "shoals" }, { kind: "landmark", id: "storm-mast" }, "atlas",
];

/** The guide stop that explains a selection (the panel's "How to read this"), or null. */
export function guideStopFor(hit: PickHit): number | null {
  if (hit.kind === "boat" || hit.kind === "harbour") return 1;
  if (hit.kind !== "landmark") return null;
  return hit.id === "pharos" || hit.id === "chartroom" ? 0
    : hit.id === "far-ports" || hit.id === "the-roads" || hit.id === "registry" || hit.id === "warehouse" || hit.id === "reserve-anchorage" ? 1
      : hit.id === "shoals" ? 2 : hit.id === "storm-mast" ? 3 : hit.id === "keeperslog" ? 4 : null;
}

/**
 * Close framing for a vessel (m) by hull class: the sail stands tall beside the panel, bigger hulls a little further
 * out (the rig's minimum distance still holds).
 */
export const VESSEL_DISTANCE: Readonly<Record<string, number>> = { flagship: 145, large: 130, medium: 118, small: 108, boat: 98, skiff: 90 };
/** Double-click / double-tap on open water: zoom toward the point by this factor (Shift: away). */
export const WATER_ZOOM = 2.2;

// Identifiers and research intent survive size-gate teardown; no readings or runtime are retained.
let readingSession: { selected: PickHit | null; ledger: LedgerContext; ledgerOpen: boolean; origin: boolean; fly: boolean; url: string; pending: SubjectLink | null } | null = null;

type FrameFn = (frame: FrameState) => void;

/** Touch: hold this long (still) for the hover tag. */
const LONG_PRESS_MS = 480;
/** Touch: a finger that travels further than this is panning, not tapping. */
const TAP_SLOP_PX = TOUCH_COMMIT_PX;
/** Touch: a second tap on open water landing this soon (after the first lifts) and this close flies home. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP_PX = 40;

/** Right-hand panel footprint (width + margins) the camera keeps clear when it flies to a selection. */
export const PANEL_CLEARANCE_PX = 392;
/** Below this viewport width the panel is a bottom sheet (harbour-ui.css) of at most this share of the height. */
export const SHEET_BELOW_PX = 900;
export const SHEET_FRACTION = 0.5;

/** Arrow / WASD pan speed (screen px/s) and the +/− zoom step. */
const KEY_PAN_PX_S = 520;
const KEY_ZOOM = 1.25;
/**
 * The watch's ship-keeping spring (1/s): a critically damped spring lags about 2/ω ≈ 1.2 s behind a steady sail. (Follow
 * itself is the rig's CHASE director mode: a three-quarter stern chase with velocity look-ahead.)
 */
export const FOLLOW_OMEGA = 1.7;
/** A chain harbour lands with this soft tilt δ above the altitude curve (degrees): a heroic look down into the basin. */
export const HARBOUR_TILT_DEG = 4;
/** The watch frames each subject from this far (m). */
const WATCH_DIST = 260;

/** One place, one id: a landmark pick under an alias id (the Red Passage's "passage") answers as its canonical place. */
export const canonicalHit = <T extends PickHit | null>(hit: T): T =>
  hit?.kind === "landmark" && canonicalPlaceId(hit.id) !== hit.id ? { ...hit, id: canonicalPlaceId(hit.id) } : hit;

/** The pick a watch stop frames and pins: its ship, landmark or harbour (a view of the whole archipelago pins none). */
const watchHit = (stop: WatchStop): PickHit | null => stop.kind === "view" ? null : { kind: stop.kind, id: stop.id };

/** Exact critically damped spring step toward (gx, gz), independent of frame duration. */
export function springStep(p: { x: number; z: number; vx: number; vz: number }, gx: number, gz: number, omega: number, dt: number): void {
  const k = Math.exp(-omega * dt);
  const dx = p.x - gx, dz = p.z - gz;
  const bx = p.vx + omega * dx, bz = p.vz + omega * dz;
  p.x = gx + (dx + bx * dt) * k; p.z = gz + (dz + bz * dt) * k;
  p.vx = (p.vx - omega * bx * dt) * k; p.vz = (p.vz - omega * bz * dt) * k;
}

const BACKING_ARC_STEPS = 15;

/** Gentle curved backing arcs on the water from a selected tokenized fund to each live backed core stablecoin. */
export function backingItinerary(
  fund: Boat,
  pose: { ids: readonly string[]; position: ArrayLike<number> },
  allowId?: (id: string) => boolean,
): Itinerary | null {
  const backedIds = fund.fundMeta?.backedIds;
  if (!backedIds?.length) return null;
  const fi = pose.ids.indexOf(fund.id);
  if (fi < 0) return null;
  const fx = pose.position[fi * 3], fz = pose.position[fi * 3 + 2];
  const legs: Itinerary["legs"] = [];
  const ports: Itinerary["ports"] = [];
  for (const id of backedIds) {
    if (allowId && !allowId(id)) continue;
    const bi = pose.ids.indexOf(id);
    if (bi < 0) continue;
    const bx = pose.position[bi * 3], bz = pose.position[bi * 3 + 2];
    const dx = bx - fx, dz = bz - fz, dist = Math.hypot(dx, dz);
    if (dist < 0.5) continue;
    const bow = Math.min(24, dist * 0.12) * (legs.length % 2 === 0 ? 1 : -1);
    const cx = (fx + bx) * 0.5 - (dz / dist) * bow;
    const cz = (fz + bz) * 0.5 + (dx / dist) * bow;
    const pts = new Float32Array((BACKING_ARC_STEPS + 1) * 2);
    for (let k = 0; k <= BACKING_ARC_STEPS; k++) {
      const t = k / BACKING_ARC_STEPS, u = 1 - t;
      pts[k * 2] = u * u * fx + 2 * u * t * cx + t * t * bx;
      pts[k * 2 + 1] = u * u * fz + 2 * u * t * cz + t * t * bz;
    }
    legs.push({ pts, current: true });
    ports.push([bx, bz]);
  }
  return legs.length ? { legs, ports, backing: true } : null;
}

export class HarbourUIStore {
  private state: UIState;
  private readonly listeners = new Set<() => void>();
  private readonly frameFns = new Set<FrameFn>();
  private readonly frameWrites = new Set<FrameFn>();
  private readonly picker: UIPicking;
  get picking(): PickingService { return this.picker; }
  readonly motion: MotionService;
  private pointer: { x: number; y: number; dirty: boolean; inside: boolean } = { x: 0, y: 0, dirty: false, inside: false };
  private lastPickAt = 0;
  private lastTick = 0;
  private dragging = false;
  private down: { x: number; y: number; t: number } | null = null;
  private lastPointerType = "";
  private readonly touch = {
    ids: new Set<number>(), x: 0, y: 0, at: 0, moved: false, multi: false, long: false,
    timer: 0 as ReturnType<typeof setTimeout> | 0,
    lastTap: null as { x: number; y: number; at: number } | null,
  };
  /** Where the pointer was first seen; hovering starts only once it has travelled from there. */
  private seen: { x: number; y: number } | null = null;
  private readonly cleanups: Array<() => void> = [];
  private readonly route: RouteLine;
  private backingCache: { id: string; coords: number[]; it: Itinerary | null } | null = null;
  /** The framing the visitor landed on: Home / double-click on open water flies back to it. */
  private readonly home: CameraPreset;
  private readonly devStale = import.meta.env.DEV ? new URLSearchParams(location.search).get("stale") : null;
  private staleSrc: HarbourModel | null = null;
  private staleOut: HarbourModel | null = null;
  private pendingSubject: SubjectLink | null = parseSubjectAliases(location);
  private detailsReady = false;
  private detailsStarted = false;
  private detailsFailed = false;
  private detailsGen = 0;
  private pendingEpoch: number;
  private pendingLedger = false;
  private disposed = false;
  private normalizeSubject = true;
  private linkNoticeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly engine: Engine) {
    const ctx = engine.ctx;
    this.picker = new UIPicking(ctx);
    this.motion = ensureMotionService(ctx);
    const { rig, camera } = ctx;
    this.home = {
      target: [rig.target.x, rig.target.y, rig.target.z], distance: rig.distance, fovDeg: camera.fov,
      pitchDeg: THREE.MathUtils.radToDeg(rig.pitch), yawDeg: THREE.MathUtils.radToDeg(rig.yaw),
    };
    registerPaletteTokens();
    if (readingSession?.url !== location.href) readingSession = null;
    this.pendingEpoch = rig.inputEpoch;
    this.state = {
      model: this.readModel(), hover: null, shipChoices: [], selected: null, searchOpen: false, ledgerOpen: false, chartMode: this.pendingSubject!.chart,
      ledger: readingSession?.ledger ?? newLedgerContext(), ledgerOrigin: false, guideStop: null,
      reducedMotion: this.motion.reduced, tick: 0, follow: null, announce: "", capturing: false, watch: null,
      palette: nextPalette(null, ctx.uniforms.uNight.value, ctx.uniforms.uSunDir ? duskWeight(ctx.uniforms.uNight.value, ctx.uniforms.uSunDir.value.y) : 0), still: this.motion.still,
      loupe: false, loupeNotes: [], chartLens: "off", proofLens: "full", vigil: !!(engine as { vigilMode?: boolean }).vigilMode, longWatch: false, watchPaused: false,
      resumeFollow: null,
    };
    if (readingSession) this.pendingSubject = readingSession.pending;
    if (!this.pendingSubject?.alias) this.writeSubject(this.pendingSubject?.subject ? subjectToPick(this.pendingSubject.subject) : readingSession?.selected ?? null, "replace");
    const pop = () => {
      readingSession = null;
      const intent = parseSubjectAliases(location);
      this.set({ chartMode: intent.chart, linkNotice: null }, false);
      // Back / Forward supersede a flight still under way: the camera rests where it stands until the subject resolves
      if (this.ctx.rig.gliding) this.ctx.rig.stop();
      this.select(null, { history: "none" });
      this.pendingSubject = intent;
      this.pendingEpoch = this.ctx.rig.inputEpoch;
      this.pendingLedger = this.state.ledgerOpen;
      this.normalizeSubject = false;
      this.restoreReadingSession();
    };
    addEventListener("popstate", pop);
    this.cleanups.push(() => { removeEventListener("popstate", pop); clearTimeout(this.linkNoticeTimer); });
    this.cleanups.push(this.motion.subscribe((reduced) => { this.set({ reducedMotion: reduced, still: this.motion.still }); if (reduced) { this.setFollow(null); this.ctx.rig.stop(); this.keyVel.x = this.keyVel.y = 0; } }));
    this.attachPointer(ctx.renderer.domElement);
    this.attachKeys(ctx.renderer.domElement);
    this.attachLoupeKeys();
    const arrival = (e: Event) => this.arrivalCue((e as CustomEvent<{ step?: number }>).detail?.step ?? -1);
    addEventListener(ARRIVAL_EVENT_NAME, arrival);
    this.cleanups.push(() => { removeEventListener(ARRIVAL_EVENT_NAME, arrival); clearTimeout(this.resumeTimer); });
    this.route = new RouteLine(ctx, (id) => {
      const sim = getSim(this.ctx);
      if (!sim) return null;
      const b = this.boat(id);
      if (b && isTokenizedFund(b)) return this.backingFor(b, sim.pose);
      if (this.state.model?.truth.stablecoins.state === "stale") return null;
      return sim.itineraryOf?.(id) ?? null;
    });
    this.cleanups.push(() => this.route.dispose());
    const resize = () => { this.measurements.invalidate(ctx.renderer.domElement); };
    addEventListener("resize", resize);
    this.cleanups.push(() => removeEventListener("resize", resize));
    engine.add(this.system());
  }

  get ctx(): EngineContext { return this.engine.ctx; }

  // ------------------------------------------------------------------ store protocol

  getSnapshot = (): UIState => this.state;
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  set(patch: Partial<UIState>, syncUrl = true): void {
    if (syncUrl && patch.chartMode != null && patch.chartMode !== this.state.chartMode) {
      this.commitUrl(new URL(location.href), "replace", patch.chartMode);
    }
    // Opening research takes camera intent; the ledger must never trigger an unsolicited flight.
    if (patch.ledgerOpen && (this.pendingSubject || readingSession)) this.pendingLedger = true;
    if (patch.ledgerOpen && this.state.selected) this.selectionEpoch = null;
    let changed = false;
    for (const k in patch) if ((patch as Record<string, unknown>)[k] !== (this.state as unknown as Record<string, unknown>)[k]) { changed = true; break; }
    if (!changed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }
  onFrame(fn: FrameFn): () => void { this.frameFns.add(fn); return () => this.frameFns.delete(fn); }
  onFrameWrite(fn: FrameFn): () => void { this.frameWrites.add(fn); return () => this.frameWrites.delete(fn); }

  // ------------------------------------------------------------------ the frame hook

  private system(): WorldSystem {
    return {
      name: "ui",
      init: () => undefined,
      update: (frame) => this.frame(frame),
      dispose: () => undefined,
    };
  }

  private frame(frame: FrameState): void {
    if (this.disposed || this.printing) return; // Never project labels or steer selections from the print rig.
    this.picking.beginFrame();
    this.syncKeylines();
    const model = this.readModel();
    if (model !== this.state.model) this.set({ model });
    this.syncPrism();
    this.restoreReadingSession();
    this.refreshPanelSpace();
    if (frame.nowMs - this.lastTick >= 1000) {
      this.lastTick = frame.nowMs;
      // the night bridge follows the clock's night factor (never a reading), with hysteresis (palette.ts)
      const u = this.ctx.uniforms;
      this.set({ tick: this.state.tick + 1, palette: nextPalette(this.state.palette, u.uNight.value, u.uSunDir ? duskWeight(u.uNight.value, u.uSunDir.value.y) : 0) });
    }
    // hover: re-pick on pointer motion, and every 120 ms while still (boats sail out from under it)
    if (!this.ledgerHover && this.pointer.inside && !this.hoverHeld && !this.dragging && !this.state.capturing && !this.state.watch && (this.pointer.dirty || frame.nowMs - this.lastPickAt > 120)) {
      this.pointer.dirty = false;
      this.lastPickAt = frame.nowMs;
      const hit = this.picking.pick(this.pointer.x, this.pointer.y);
      this.setHover(hit);
    }
    try {
      landmarkHover(this.ctx.uniforms).step(frame.delta, this.ctx.uniforms.uNight.value);
      if (this.ctx.rig.inputEpoch !== this.seenEpoch) { this.seenEpoch = this.ctx.rig.inputEpoch; this.noteInput(); }
      this.watchFrame(frame.delta);
      this.breathFrame(frame.delta);
      (this.picking as Partial<UIPicking>).stepHover?.(frame.delta, this.state.reducedMotion);
      this.loupeFrame(frame.nowMs);
      this.routeFrame(frame.delta);
      this.keyPanFrame(frame.delta);
      stepKeyOrbit(this.ctx.rig, frame.delta, this.state.reducedMotion);
      this.followFrame();
      for (const fn of this.frameFns) fn(frame);
      // All overlay reads/projections finish before the first style write.
      for (const fn of this.frameWrites) fn(frame);
    } finally {
      this.picking.endFrame();
    }
  }

  /**
   * The model as the UI reads it. Dev only: `?stale=1` (or `?stale=mintBurn,chains`) fogs the world
   * through the readings system; the same override marks those endpoints stale here, so the dot, the
   * wordmark and the panel footers say what the fog says.
   */
  private readModel(): HarbourModel | null {
    const m = getModel(this.ctx);
    if (!m || !this.devStale) return m;
    if (m === this.staleSrc) return this.staleOut;
    const keys = this.devStale === "1" ? ["stablecoins"] : this.devStale.split(",");
    const truth = { ...m.truth };
    for (const k of Object.keys(truth) as Array<keyof typeof truth>) {
      if (keys.includes(k)) truth[k] = { ...truth[k], state: "stale", ageSec: Math.max(truth[k].ageSec ?? 0, 2 * 3600) };
    }
    this.staleSrc = m;
    this.staleOut = { ...m, truth };
    return this.staleOut;
  }

  private hoverHeld = false;
  private suppressedHover: PickHit | null = null;
  holdHover(held: boolean): void {
    this.hoverHeld = held;
    if (!held && !this.pointer.inside && this.state.hover) this.setHover(null);
  }
  private ledgerHover: "ledger" | "keyboard" | null = null;

  private setHover(hit: PickHit | null): void {
    if (this.suppressedHover) {
      if (sameHit(hit, this.suppressedHover)) return;
      this.suppressedHover = null;
    }
    if (sameHit(hit, this.state.hover) && (!hit?.at || hit.at.every((v, i) => v === this.state.hover?.at?.[i]))) return;
    this.picking.setHover(hit);
    this.ctx.renderer.domElement.style.cursor = hit && this.isOpenable(hit) ? "pointer" : "";
    this.set({ hover: hit });
  }

  private attachPointer(el: HTMLCanvasElement): void {
    const move = (e: PointerEvent) => {
      if (isAwaitingReveal()) return;
      if (e.pointerType === "touch") { this.touchMove(e); return; }
      if (this.touch.ids.size) return;
      // Chrome sends pointermoves for a cursor that merely rests over the page at load (and on layout
      // changes; a resting hand jitters it by a pixel): only a pointer that has really travelled may hover.
      if (!this.pointer.inside) {
        if (!this.seen) this.seen = { x: e.clientX, y: e.clientY };
        if (Math.hypot(e.clientX - this.seen.x, e.clientY - this.seen.y) < 6) return;
      }
      this.pointer.x = e.clientX; this.pointer.y = e.clientY; this.pointer.dirty = true; this.pointer.inside = true;
      this.noteInput();
      if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 5) {
        this.dragging = true;
        this.setHover(null);
      }
    };
    const down = (e: PointerEvent) => {
      if (isAwaitingReveal()) return;
      // the canvas now owns the keyboard's place keys (Backspace climbs the focus stack)
      this.canvasFocused = true;
      if (!primaryPointer(e)) return;
      this.lastPointerType = e.pointerType;
      this.noteInput();
      if (this.state.watch) this.stopWatch();
      if (e.pointerType === "touch") { this.touchDown(e); return; }
      if (e.button === 0) this.down = { x: e.clientX, y: e.clientY, t: performance.now() };
    };
    const up = (e: PointerEvent) => {
      if (isAwaitingReveal()) return;
      if (e.pointerType === "touch") { this.touchUp(e); return; }
      const d = this.down;
      this.down = null;
      const wasDrag = this.dragging;
      this.dragging = false;
      if (!d || wasDrag || e.button !== 0) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5 || performance.now() - d.t > 600) return;
      const choices = e.pointerType === "pen" ? this.picking.choices?.(e.clientX, e.clientY) ?? [] : [];
      if (choices.length > 1) { this.set({ shipChoices: choices }); return; }
      const hit = this.picking.pick(e.clientX, e.clientY, e.pointerType === "pen");
      if (hit && this.isOpenable(hit)) this.select(hit);
      else if (!hit) this.select(null);
    };
    const cancel = (e: PointerEvent) => {
      if (isAwaitingReveal()) return;
      if (e.pointerType === "touch") this.touchCancel(e);
      this.down = null; this.dragging = false;
    };
    const blur = () => {
      this.touch.ids.clear(); this.touch.multi = true; clearTimeout(this.touch.timer);
      this.down = null; this.dragging = false; this.keyDirs.clear();
      this.keyVel.x = this.keyVel.y = 0;
      releaseKeyOrbit(this.ctx.rig);
      this.pointer.inside = false;
    };
    window.addEventListener("blur", blur);
    el.addEventListener("lostpointercapture", cancel);
    const leave = (e: PointerEvent) => {
      if (isAwaitingReveal()) return;
      if (e.pointerType === "touch") return; // a lifted finger keeps the tag it asked for
      this.pointer.inside = false; this.seen = null;
      if (e.relatedTarget instanceof Element && e.relatedTarget.closest(".hb-tag-anchor")) { this.hoverHeld = true; return; }
      this.setHover(null);
    };
    // double-click: swoop to the subject under the pointer; on open water zoom ×2.2 toward it (Shift: out)
    const dbl = (e: MouseEvent) => {
      if (isAwaitingReveal()) return;
      if (this.lastPointerType === "touch") return; // touch has its own double tap
      const hit = this.picking.pick(e.clientX, e.clientY);
      if (hit && this.isOpenable(hit)) { if (!sameHit(hit, this.state.selected)) this.select(hit); else this.flyTo(hit); return; }
      if (!hit) this.zoomToward(e.clientX, e.clientY, e.shiftKey ? WATER_ZOOM : 1 / WATER_ZOOM);
    };
    el.addEventListener("dblclick", dbl);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel);
    el.addEventListener("pointerleave", leave);
    this.cleanups.push(() => {
      window.removeEventListener("blur", blur);
      el.removeEventListener("lostpointercapture", cancel);
      clearTimeout(this.touch.timer);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("dblclick", dbl);
    });
  }

  // ------------------------------------------------------------------ keyboard: places, the focus stack, north

  /** The visitor last pointed at the world (a press on the canvas), and has not since moved focus into the overlay. */
  private canvasFocused = false;

  /**
   * Backspace (and Escape with a subject open and no sheet or dialog
   * above it) climbs the focus stack. N faces north and 0 rises to the archipelago (character shortcuts: they honour
   * the visitor's shortcut setting). Typing, dialogs and consumed events are left alone.
   */
  private attachKeys(canvas: HTMLCanvasElement): void {
    const typing = (t: EventTarget | null) => t instanceof Element && !!t.closest("input,textarea,select,[contenteditable]");
    const worldFocus = () => this.canvasFocused && (document.activeElement === document.body || document.activeElement === canvas || document.activeElement === null);
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (isAwaitingReveal()) return;
      // a modal, the help sheet or the guide keeps its own keys
      if (document.querySelector("dialog[open], .hb-help, .hb-guide")) return;
      const s = this.state;
      if (e.key === "Backspace" && !worldFocus() && document.activeElement?.id !== "hb-panel-title") return;
      if (e.key === "Escape" && (!worldFocus() || document.querySelector(".hb-compare"))) return;
      if (e.key === "Backspace") { e.preventDefault(); this.noteInput(); this.focusUp(); return; }
      if (e.key === "Escape") {
        if (!s.selected || s.searchOpen || s.ledgerOpen || s.shipChoices.length || s.watch || s.guideStop != null) return;
        e.preventDefault(); e.stopImmediatePropagation(); this.noteInput(); this.focusUp(); return;
      }
      if (e.repeat || e.shiftKey || !readShortcuts()) return;
      if (e.key === "n" || e.key === "N") { e.preventDefault(); this.faceNorth(); }
      else if (e.key === "0") { e.preventDefault(); this.goToArchipelago(); }
    };
    // focus moving into the overlay hands the keys back to it
    const focusIn = (e: FocusEvent) => { if (e.target instanceof Element && e.target !== canvas && e.target !== document.body) this.canvasFocused = false; };
    addEventListener("keydown", key, true);
    document.addEventListener("focusin", focusIn);
    this.cleanups.push(() => { removeEventListener("keydown", key, true); document.removeEventListener("focusin", focusIn); });
  }

  // ------------------------------------------------------------------ touch: tap, long press, double tap

  /**
   * Touch has no hover. A tap selects what it lands on (or shows the tag of a hover-only landmark); a
   * long press shows the tag without opening anything; a double tap on open water flies home. Pans and
   * pinches (engine/input.ts) are never taps: a gesture that moved or ever had two fingers down is not.
   */
  private touchDown(e: PointerEvent): void {
    const t = this.touch;
    this.pointer.inside = false; this.pointer.dirty = false; this.seen = null;
    t.ids.add(e.pointerId);
    clearTimeout(t.timer);
    if (t.ids.size > 1) { t.multi = true; return; }
    t.multi = false; t.moved = false; t.long = false;
    t.x = e.clientX; t.y = e.clientY; t.at = performance.now();
    if (this.state.hover) this.setHover(null);
    t.timer = setTimeout(() => {
      if (t.multi || t.moved || !t.ids.size) return;
      t.long = true;
      this.setHover(this.picking.pick(t.x, t.y));
    }, LONG_PRESS_MS);
  }

  private touchMove(e: PointerEvent): void {
    const t = this.touch;
    if (!t.ids.has(e.pointerId) || t.moved) return;
    if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > TAP_SLOP_PX) { t.moved = true; clearTimeout(t.timer); }
  }

  private touchUp(e: PointerEvent): void {
    this.touchMove(e);
    const t = this.touch;
    if (!t.ids.delete(e.pointerId) || t.ids.size) return;
    clearTimeout(t.timer);
    if (t.multi || t.moved || t.long) return;
    const now = performance.now();
    const choices = this.picking.choices?.(e.clientX, e.clientY) ?? [];
    if (choices.length > 1) { t.lastTap = null; this.set({ shipChoices: choices }); return; }
    const hit = this.picking.pick(e.clientX, e.clientY, true);
    const prev = t.lastTap;
    t.lastTap = hit ? null : { x: e.clientX, y: e.clientY, at: now };
    if (!hit && prev && t.at - prev.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < DOUBLE_TAP_SLOP_PX) {
      t.lastTap = null;
      this.zoomToward(e.clientX, e.clientY, 1 / WATER_ZOOM);
      return;
    }
    if (!hit) { this.select(null); return; }
    if (this.isOpenable(hit)) this.select(hit);
    else this.setHover(hit);
  }

  private touchCancel(e: PointerEvent): void {
    const t = this.touch;
    t.ids.delete(e.pointerId);
    t.multi = true;
    clearTimeout(t.timer);
  }

  // ------------------------------------------------------------------ actions

  isOpenable(hit: PickHit): boolean {
    const id = hit.kind === "landmark" ? canonicalPlaceId(hit.id) : hit.id;
    return hit.kind !== "landmark" || PANEL_LANDMARKS.has(id) || INSPECTABLE_PLACES.has(id);
  }

  select(target: PickHit | null, opts: { fly?: boolean; fromLedger?: boolean; history?: "push" | "replace" | "none" } = {}): void {
    const hit = canonicalHit(target);
    this.pendingSubject = null;
    this.detailsGen++;
    this.detailsStarted = this.detailsFailed = false;
    if (!sameHit(hit, this.state.selected)) this.offerResume(null);
    if (opts.history !== "none") readingSession = null;
    this.writeSubject(hit, opts.history ?? "push");
    if (this.state.watch) this.stopWatch();
    if (!sameHit(hit, this.state.selected) || !hit) this.setFollow(null);
    this.picking.setSelected(hit);
    if (hit?.kind !== "boat" || hit.id !== this.backingCache?.id) this.backingCache = null;
    this.route.show(hit?.kind === "boat" ? hit.id : null);
    this.set({ selected: hit, ledgerOrigin: !!opts.fromLedger, searchOpen: false, guideStop: null, shipChoices: [], linkNotice: null, focusTrail: this.trailFor(hit), voyage: null, ...(hit && opts.fly !== false ? { ledgerOpen: false } : {}) });
    this.selectionEpoch = hit && opts.fly !== false ? this.ctx.rig.inputEpoch : null;
    // the director's FOCUS follows the selection: the old subject is let go, a flown-to one is taken up (flyTo)
    this.ctx.rig.focusOn(null);
    if (hit && opts.fly !== false) this.flyTo(hit);
  }

  private writeSubject(hit: PickHit | null, mode: "push" | "replace" | "none"): void {
    if (mode === "none") return;
    const subject = hit && pickToSubject(hit);
    if (subject?.kind === "chain") subject.id = resolveChainId(subject.id) ?? subject.id;
    const raw = subject && formatSubject(subject), url = new URL(location.href);
    if (raw) url.searchParams.set("sel", raw); else url.searchParams.delete("sel");
    // a friendly alias (?coin=, ?chain=, …) is canonicalized once into sel; unrelated parameters stay
    for (const alias of SUBJECT_ALIAS_PARAMS) url.searchParams.delete(alias);
    this.commitUrl(url, mode, this.state.chartMode, true);
  }

  private commitUrl(url: URL, mode: "push" | "replace", chartMode: boolean, consumeSubject = false): void {
    if (chartMode) url.searchParams.set("chart", "1"); else url.searchParams.delete("chart");
    const hash = new URLSearchParams(url.hash.slice(1));
    if (hash.has("chart") || (consumeSubject && hash.has("sel"))) {
      hash.delete("chart");
      if (consumeSubject) hash.delete("sel");
      url.hash = hash.toString();
    }
    if (url.href === location.href) return;
    try { history[mode === "push" ? "pushState" : "replaceState"](history.state, "", url); }
    catch { /* Keep local navigation usable if history is restricted. */ }
  }

  private subjectNotice(line: string): void {
    this.set({ linkNotice: line });
    clearTimeout(this.linkNoticeTimer);
    this.linkNoticeTimer = setTimeout(() => this.set({ linkNotice: null }), 3500);
  }

  private selectionEpoch: number | null = null;
  private readonly measurements = new ElementMeasurements();
  private readonly panels = new Map<"panel" | "ledger" | "mark", HTMLElement>();
  private spaceKey = "";
  private space: ScreenRect | null = null;
  /** The same free area 12 px in from every edge, read by the hover tag so it never runs under an open sheet or the corner strip. */
  tagSpace: ScreenRect | null = null;

  measurePanel(kind: "panel" | "ledger" | "mark", element: HTMLElement): () => void {
    this.panels.set(kind, element);
    return () => { this.measurements.forget(element); if (this.panels.get(kind) === element) this.panels.delete(kind); };
  }

  private refreshPanelSpace(reframe = true): void {
    const canvas = this.ctx.renderer.domElement, size = this.measurements.get(canvas);
    const width = size.w || canvas.clientWidth || innerWidth, height = size.h || canvas.clientHeight || innerHeight;
    const overlays: ScreenRect[] = [];
    let mark: ScreenRect | null = null;
    for (const [kind, element] of this.panels) {
      if (kind === "mark") { // the corner strip bounds tags only, never the camera's framing
        const { w, h } = this.measurements.get(element);
        if (w && h) mark = { left: 14, right: 14 + w, top: 14, bottom: 14 + h };
        continue;
      }
      if (kind === "ledger" && (!this.state.ledgerOpen || (this.state.selected && width < LEDGER_PANES_MIN_PX))) continue;
      if (kind === "panel" && !this.state.selected) continue;
      const { w, h } = this.measurements.get(element);
      if (!w || !h) continue;
      overlays.push(kind === "ledger" ? { left: 14, right: 14 + w, top: 14, bottom: height - 14 }
        : width < SHEET_BELOW_PX ? { left: 0, right: width, top: height - h, bottom: height }
          : { left: width - 14 - w, right: width - 14, top: 14, bottom: 14 + h });
    }
    const space = usableSpace(width, height, overlays), key = `${width},${height},${space.left},${space.right},${space.top},${space.bottom}`;
    this.space = space;
    this.tagSpace = usableSpace(width, height, mark ? [...overlays, mark] : overlays, 12);
    if (key === this.spaceKey) return;
    this.spaceKey = key;
    if (reframe && this.state.selected && !this.state.follow && this.selectionEpoch === this.ctx.rig.inputEpoch) {
      const sel = this.state.selected;
      if (sel.kind === "boat" && sel.id === this.state.voyage) this.frameVoyage(sel.id);
      else this.flyTo(sel);
    }
  }

  /** The place-index entry a selection lands on (harbours, the set pieces, the named waters); the Pharos keeps its tower. */
  private placeEntry(hit: PickHit): PlaceEntry | null {
    if ((hit.kind !== "harbour" && hit.kind !== "landmark") || (hit.kind === "landmark" && hit.id === "pharos")) return null;
    return placeFor(buildPlaceIndex(getLayout(this.ctx)), hit);
  }

  /**
   * The heading a landing takes: the wanted yaw by the shortest arc when the rig orbits freely; otherwise the nearest
   * heading the rig permits (its ±range about its base), so the first orbit after landing never snaps.
   */
  private landingYaw(want: number): number {
    const rig = this.ctx.rig;
    if (rig.yawRange >= Math.PI - 1e-6) return shortestYaw(rig.yaw, want);
    const base = rig.yaw - rig.yawOffset, rel = Math.atan2(Math.sin(want - base), Math.cos(want - base));
    return base + THREE.MathUtils.clamp(rel, -rig.yawRange, rig.yawRange);
  }

  /**
   * A framing of `subject` in the measured free rectangle, landing on the altitude curve at (at least) `distance`; `max`
   * caps how far the fit may stand back and `tiltDeg` is a soft tilt δ above the curve (curve rigs only).
   */
  private landing(subject: SubjectBounds, distance: number, yawRad: number, opts: { max?: number; tiltDeg?: number } = {}): CameraPreset {
    const { rig, camera, renderer } = this.ctx;
    const width = renderer.domElement.clientWidth || innerWidth, height = renderer.domElement.clientHeight || innerHeight;
    const knots = rig.hasAltitudeCurve ? getLayout(this.ctx)?.camera.altitudeKnots : null;
    return onCurvePose(subject, this.space ?? usableSpace(width, height, []), width, height,
      { distance, yawDeg: THREE.MathUtils.radToDeg(yawRad), pitchDeg: THREE.MathUtils.radToDeg(rig.pitch), fovDeg: camera.fov },
      knots, { min: rig.minDistance, max: Math.max(rig.minDistance, Math.min(rig.maxDistance, opts.max ?? Infinity)) }, opts.tiltDeg ?? 0);
  }

  /** A pose with the altitude curve's pitch and fov at its distance (unchanged without a curve). */
  private onCurve(p: CameraPreset): CameraPreset {
    const knots = this.ctx.rig.hasAltitudeCurve ? getLayout(this.ctx)?.camera.altitudeKnots : null;
    if (!knots?.length) return p;
    const a = altitudeAt(knots, p.distance);
    return { ...p, pitchDeg: a.pitchDeg, fovDeg: a.fovDeg };
  }

  /** The close framing distance for a vessel (m), by hull class. */
  private vesselDistance(id: string): number {
    return VESSEL_DISTANCE[this.boat(id)?.hullClass ?? ""] ?? 110;
  }

  private subjectBounds(hit: PickHit): SubjectBounds | null {
    // an island, a harbour (island + marina), a set piece or a named water: the place index's bounds
    const entry = this.placeEntry(hit);
    if (entry) return { center: boundsCenter(entry.bounds), radius: entry.bounds.radius };
    const w = this.picking.worldPosition(hit);
    if (!w) return null;
    const layout = getLayout(this.ctx);
    if (hit.kind === "boat") {
      const b = this.boat(hit.id), top = b && layout ? (layout.deckY ?? 1.2) + (layout.hull.mastAboveDeck[b.hullClass] ?? 8) : 16;
      const length = b && layout ? layout.hull.loa[b.hullClass] / 2 : 12;
      return { center: [w[0], top / 2, w[2]], radius: Math.hypot(top / 2, length ?? 12) };
    }
    if (hit.kind === "landmark" && hit.id === "pharos") return { center: [w[0], w[1] + 45, w[2]], radius: 62 };
    if (hit.kind === "wreck") {
      const mark = getCove(this.ctx)?.mark(hit.id);
      if (mark) return { center: [mark.x, mark.y + mark.top / 2, mark.z], radius: Math.hypot(mark.top / 2, mark.len / 2) };
    }
    const plot = hit.kind === "landmark" ? plotFor(layout, hit.id) : null;
    if (plot) return { center: [w[0], w[1] + civicTop(plot.kind) / 2, w[2]], radius: Math.hypot(civicTop(plot.kind) / 2, plot.footprint[0] / 2, plot.footprint[1] / 2) };
    if (hit.kind === "harbour") {
      const pier = layout?.piers.find((p) => p.chain === hit.id);
      const bounds = pier && footprintBounds(pier.segments.flatMap((s) => [s.a, s.b]), 16);
      if (bounds && pier) { bounds.radius += Math.max(...pier.segments.map((s) => s.width)) / 2; return bounds; }
    }
    if (hit.kind === "landmark") {
      const reserveZone = (layout?.zones as Record<string, { polygon?: [number, number][] } | undefined> | undefined)?.reserveAnchorage?.polygon;
      const polygon = seaZones(layout).find((z) => z.id === hit.id)?.polygon
        ?? (hit.id === "shoals" ? layout?.zones.shoals?.polygon : hit.id === "wreck-cove" ? layout?.zones.wreckCove?.polygon : hit.id === "far-ports" ? layout?.zones.farPorts?.polygon : hit.id === "reserve-anchorage" ? reserveZone : undefined);
      const bounds = polygon && footprintBounds(polygon, 16);
      if (bounds) return bounds;
    }
    const landmark = layout?.landmarks.find((l) => l.id === hit.id);
    return { center: [w[0], w[1] + 8, w[2]], radius: landmark?.footprint ?? (hit.kind === "harbour" ? 24 : 16) };
  }

  /**
   * Selection and Follow use the same measured free rectangle, and every landing is ON the altitude curve (its pitch
   * and fov at the landing distance). A chain harbour lands on its island + marina at its harbour-facing heading; a
   * set piece or a named water on its place-index bounds; a vessel close in (VESSEL_DISTANCE by hull class), its sail
   * standing beside the panel; anything else at its usual distance. `distance` overrides (Follow keeps the zoom).
   */
  private selectionPose(hit: PickHit, distance?: number): CameraPreset | null {
    const subject = this.subjectBounds(hit);
    if (!subject) return null;
    const rig = this.ctx.rig, entry = this.placeEntry(hit);
    const facing = entry && (entry.kind === "harbour" || entry.id === "heptastadion-arch");
    const yaw = facing ? this.landingYaw(entry.harbourFacingYawRad) : rig.yaw;
    const close = hit.kind === "yard" ? 170 : hit.kind === "wreck" ? 160 : hit.kind === "harbour" ? 300
      : hit.id === "reserve-anchorage" ? 320 : hit.id === "warehouse" ? 280
        : hit.id === "slipway" ? 340 : hit.id === "pharos" ? 440 : 300;
    const d = distance ?? (entry ? entry.focusDistance : hit.kind === "boat" ? this.vesselDistance(hit.id) : Math.min(Math.max(rig.distance, close * 0.75), close));
    // a chain harbour is an intimate, heroic harbour view: never so far out that the Atlas tier shows inside it
    if (entry?.kind === "harbour" && distance === undefined) return this.landing(subject, d, yaw, { max: HARBOUR_FOCUS_RANGE[1], tiltDeg: HARBOUR_TILT_DEG });
    return this.landing(subject, d, yaw);
  }

  /** The vessel's whole static voyage: her position, then each circuit stop's harbour (the Far Ports for a chain without a pier). */
  private voyagePoints(b: Boat): Array<[number, number]> {
    const L = getLayout(this.ctx), pts: Array<[number, number]> = [];
    const here = this.picking.worldPosition({ kind: "boat", id: b.id });
    if (here) pts.push([here[0], here[2]]);
    for (const stop of b.circuit) {
      const pier = stop.chain ? L?.piers.find((p) => p.chain === stop.chain) : null;
      if (pier) { pts.push([pier.gate[0], pier.gate[1]]); continue; }
      const far = L?.landmarks.find((l) => l.id === "far-ports");
      if (far) pts.push([far.position[0], far.position[2]]);
    }
    for (const [x, z] of getSim(this.ctx)?.itineraryOf?.(b.id)?.ports ?? []) pts.push([x, z]);
    return pts;
  }

  private frameVoyage(id: string): boolean {
    const b = this.boat(id);
    const bounds = b ? footprintBounds(this.voyagePoints(b), 16) : null;
    if (!b || !bounds) return false;
    this.moveTo(this.landing({ center: bounds.center, radius: bounds.radius + 30 }, this.ctx.rig.minDistance, this.ctx.rig.yaw));
    return true;
  }

  /**
   * Show voyage: pull back just far enough to fit the vessel's whole static circuit (her position and every port she
   * calls at, the route's port ticks) beside the folio panel. The ports are the chains holding her reported supply,
   * never an observed transfer. Selects her first when she is not the subject.
   */
  showVesselVoyage(id: string): boolean {
    if (!this.boat(id)) return false;
    if (!(this.state.selected?.kind === "boat" && this.state.selected.id === id)) this.select({ kind: "boat", id }, { fly: false });
    this.stopWatch(); this.setFollow(null);
    this.refreshPanelSpace(false);
    if (!this.frameVoyage(id)) return false;
    this.selectionEpoch = this.ctx.rig.inputEpoch;
    const b = this.boat(id)!, ports = new Set(b.circuit.map((c) => c.chain ?? "far")).size;
    this.set({ voyage: id, announce: `${b.symbol}’s voyage: ${ports} ${ports === 1 ? "port" : "ports"}.` });
    return true;
  }

  flyTo(target: PickHit): void {
    const hit = canonicalHit(target);
    // a followed vessel is framed by the chase itself: a flight would only take the camera from it
    if (hit.kind === "boat" && hit.id === this.state.follow) return;
    this.refreshPanelSpace(false);
    const pose = this.selectionPose(hit);
    if (!pose) return;
    this.moveTo(pose);
    this.focusSubject(hit, pose);
  }

  /**
   * FOCUS (the director mode) on a subject just flown to: orbit pivots on it, zoom-in stops short of it, and a long pan
   * (or zooming out well past its framing) lets it go. Ships are never a focus: they sail away from any fixed pivot
   * (Follow is their mode). Large areas (a harbour, a named water, a district) keep the rig's own closest zoom.
   */
  private focusSubject(hit: PickHit, pose: CameraPreset): void {
    const rig = this.ctx.rig;
    if (hit.kind === "boat") { rig.focusOn(null); return; }
    const subject = this.subjectBounds(hit);
    if (!subject) { rig.focusOn(null); return; }
    const kind = this.placeEntry(hit)?.kind;
    const area = kind === "harbour" || kind === "zone" || kind === "district" || kind === "island";
    rig.focusOn({ center: subject.center, radius: subject.radius, fitDistance: pose.distance, ...(area ? { minDistance: rig.minDistance } : {}) });
  }

  updateLedger(patch: Partial<LedgerContext>): void { this.set({ ledger: { ...this.state.ledger!, ...patch } }); }
  updateLedgerView(tab: LedgerTab, patch: Partial<LedgerView>): void {
    const ledger = this.state.ledger!;
    this.updateLedger({ views: { ...ledger.views, [tab]: { ...ledger.views[tab], ...patch } } });
  }
  readLedger(hit: PickHit, locate = false): void {
    this.hoverLedger(null);
    if (!locate) this.stopAutomation();
    this.updateLedgerView(this.state.ledger!.tab, { row: hit.id });
    this.set({ ledgerOpen: !locate });
    this.select(hit, { fly: locate, fromLedger: true });
  }
  returnToLedger(): void {
    this.select(null, { fly: false });
    this.updateLedger({ returning: true });
    this.set({ ledgerOpen: true, ledgerOrigin: false });
  }
  coinsOnChain(chain: string): void {
    this.updateLedger({ tab: "Coins", filters: { ...newLedgerContext().filters, chain }, returning: false });
    this.updateLedgerView("Coins", { query: "", scroll: 0, row: null });
    this.select(null, { fly: false });
    this.set({ ledgerOpen: true, ledgerOrigin: false });
  }
  hoverLedger(hit: PickHit | null, owner: "ledger" | "keyboard" = "ledger"): void {
    if (!hit && this.ledgerHover && this.ledgerHover !== owner) return;
    this.ledgerHover = hit ? owner : null;
    this.setHover(hit);
  }
  /**
   * The five-stop guide, on request only. Each stop glides the camera to its subject (the Pharos, Ethereum Harbour,
   * the Shoals, the Storm-signal Station, then the Atlas; a cut under reduced motion); a subject the visitor is
   * reading from its panel ("How to read this") stays where it is.
   */
  startGuide(stop = 0): void {
    this.stopAutomation();
    const at = Math.max(0, Math.min(GUIDE_FLIGHTS.length - 1, stop));
    this.set({ guideStop: at });
    this.guideFlight(at);
  }
  closeGuide(): void { this.set({ guideStop: null }); }

  private guideFlight(stop: number): void {
    const sel = this.state.selected, to = GUIDE_FLIGHTS[stop], layout = getLayout(this.ctx);
    if (!to || !layout || (sel && guideStopFor(sel) === stop)) return;
    this.selectionEpoch = null;
    if (to === "atlas") { this.ctx.rig.focusOn(null); moveToView(this.ctx.rig, layout, "atlas", this.state.reducedMotion); return; }
    const pose = this.selectionPose(to);
    if (!pose) return;
    this.moveTo(pose);
    this.focusSubject(to, pose);
  }

  // ------------------------------------------------------------------ the focus stack and the place keys

  /** The focus stack for a selection: Archipelago › Island › Harbour | Ship (or › Place). */
  private trailFor(hit: PickHit | null): FocusCrumb[] {
    if (!hit) return [ARCHIPELAGO];
    const L = getLayout(this.ctx), index = buildPlaceIndex(L), out: FocusCrumb[] = [ARCHIPELAGO];
    const hostAt = (x: number, z: number) => index.find((e) => e.kind === "district" && inBounds(e.bounds, x, z, 10))
      ?? index.find((e) => e.kind === "harbour" && inBounds(e.bounds, x, z, 10)) ?? null;
    if (hit.kind === "boat") {
      const p = this.picking.worldPosition(hit), host = p ? index.find((e) => e.kind === "harbour" && inBounds(e.bounds, p[0], p[2], 10)) : null;
      if (host) out.push({ level: "island", label: host.label, subject: host.subject });
      out.push({ level: "ship", label: this.boat(hit.id)?.symbol ?? hit.id, subject: hit });
      return out;
    }
    const entry = placeFor(index, hit);
    if (hit.kind === "harbour") {
      out.push({ level: "island", label: entry?.label ?? hit.id, subject: { kind: "harbour", id: hit.id } });
      // pointed at the marina (a pier deck or the harbour's water): one level deeper than the island
      if (hit.at && !islandAt(L, hit.at[0], hit.at[2])) out.push({ level: "harbour", label: entry?.subtitle ?? `${hit.id} Harbour`, subject: hit });
      return out;
    }
    if (entry) { out.push({ level: entry.kind === "zone" ? "place" : "island", label: hit.id === "pharos-crag" ? placeName(L, hit.id) : entry.label, subject: hit }); return out; }
    const p = hit.kind === "landmark" && hit.id !== "pharos" ? this.picking.worldPosition(hit) : null, host = p ? hostAt(p[0], p[2]) : null;
    if (host) out.push({ level: "island", label: host.label, subject: host.subject });
    out.push({ level: "place", label: hit.kind === "landmark" ? placeName(L, hit.id) : hit.id, subject: hit });
    return out;
  }

  /** Backspace / Escape on the world: up one level of the focus stack (a ship → her island → the archipelago). */
  focusUp(): void {
    const trail = this.state.focusTrail ?? this.trailFor(this.state.selected);
    const parent = trail.length > 1 ? trail[trail.length - 2] : null;
    // (a marina climbs to its own island: the same harbour, framed whole)
    if (parent?.subject) this.select(parent.subject);
    else this.goToArchipelago();
  }

  /** 0: the whole archipelago (the Atlas, nothing selected). */
  goToArchipelago(): void {
    if (this.state.selected) this.select(null);
    this.goToView("atlas");
  }

  private cycled: PlaceEntry | null = null;
  /** Programmatic navigation: the next / previous place round the arc, selected and swooped to. */
  cyclePlace(dir: 1 | -1): void {
    const index = buildPlaceIndex(getLayout(this.ctx));
    const current = placeFor(index, this.state.selected) ?? (this.cycled && index.includes(this.cycled) ? this.cycled : null);
    const next = cycleEntry(index, current, dir);
    if (!next) return;
    this.cycled = next;
    this.select(next.subject, { history: "replace" });
    this.set({ announce: `${next.kind === "harbour" ? next.subtitle ?? next.label : next.label}, ${next.order + 1} of ${index.length}.` });
  }

  /** N: turn to face canonical north (the layout's base heading), keeping the zoom and the point looked at. */
  faceNorth(): void {
    const rig = this.ctx.rig, base = rig.yaw - rig.yawOffset;
    this.stopWatch();
    this.moveTo({ target: [rig.target.x, rig.target.y, rig.target.z], distance: rig.pendingDistance, fovDeg: rig.pendingFov,
      pitchDeg: THREE.MathUtils.radToDeg(rig.pendingPitch), yawDeg: THREE.MathUtils.radToDeg(shortestYaw(rig.yaw, base)) });
    this.set({ announce: "Facing north." });
  }

  /**
   * Zoom by `factor` toward the sea point under (clientX, clientY): a homothety about that point (it stays under the
   * pointer), landing on the altitude curve; a cut under reduced motion. Falls back to the rig's cursor zoom.
   */
  zoomToward(clientX: number, clientY: number, factor: number): void {
    const rig = this.ctx.rig;
    this.stopWatch();
    this.selectionEpoch = null;
    const p = (this.picking as Partial<UIPicking>).groundAt?.(clientX, clientY) ?? null;
    if (!p) {
      const el = this.ctx.renderer.domElement, r = el.getBoundingClientRect(), h = el.clientHeight || innerHeight;
      rig.zoomAt(factor, clientX - r.left - (el.clientWidth || innerWidth) / 2, clientY - r.top - h / 2, h);
      return;
    }
    const d0 = rig.distance, d1 = THREE.MathUtils.clamp(d0 * factor, rig.minDistance, rig.maxDistance), k = d1 / d0;
    const t = rig.target;
    const pose = this.onCurve({ target: [p[0] + (t.x - p[0]) * k, p[1] + (t.y - p[1]) * k, p[2] + (t.z - p[2]) * k], distance: d1,
      fovDeg: rig.pendingFov, pitchDeg: THREE.MathUtils.radToDeg(rig.pendingPitch), yawDeg: THREE.MathUtils.radToDeg(rig.yaw) });
    // the homothety above is exact only while pitch and lens hold; on the altitude curve both change with the distance,
    // so solve the target from the LANDED pose's own ray (d1, pitch1, fov1): the clicked point ends under the pointer
    const el = this.ctx.renderer.domElement, r = el.getBoundingClientRect();
    const w = el.clientWidth || innerWidth, h = el.clientHeight || innerHeight;
    const off = screenGroundOffset(clientX - r.left - w / 2, clientY - r.top - h / 2, h, THREE.MathUtils.degToRad(pose.pitchDeg),
      THREE.MathUtils.degToRad(pose.yawDeg), pose.distance, pose.target[1], pose.fovDeg, getLayout(this.ctx)?.seaLevel ?? 0);
    if (off) {
      const b = rig.bounds;
      pose.target = [THREE.MathUtils.clamp(p[0] - off.x, b.min.x, b.max.x), pose.target[1], THREE.MathUtils.clamp(p[2] - off.z, b.min.y, b.max.y)];
    }
    this.moveTo(pose, { ms: 700 });
  }

  private restoreReadingSession(): void {
    const saved = readingSession, model = this.state.model;
    const intent = this.pendingSubject;
    if ((!saved && !intent) || !model?.hasFleet || model.truth.stablecoins.state !== "current") return;
    const candidate = intent?.subject ? subjectToPick(intent.subject) : saved?.selected ?? null;
    const hit = !intent?.subject && candidate?.kind === "harbour" ? { ...candidate, id: resolveChainId(candidate.id) ?? candidate.id } : candidate;
    if (hit || intent?.obsolete) {
      if (!getLayout(this.ctx)) return;
      if (!this.detailsReady && !this.detailsStarted && !this.detailsFailed) {
        this.detailsStarted = true;
        const gen = ++this.detailsGen;
        void preloadDetails().then(() => {
          if (!this.disposed && gen === this.detailsGen) this.detailsReady = true;
        }, () => {
          if (this.disposed || gen !== this.detailsGen) return;
          this.detailsStarted = false;
          this.detailsFailed = true;
          if (this.pendingSubject || saved) this.subjectNotice("The subject details could not load. Reload to try again.");
        });
      }
      if (!this.detailsReady) return;
    }
    this.pendingSubject = null;
    readingSession = null;
    let target = hit;
    if (hit?.kind === "boat" && !model.boats.some((b) => b.id === hit.id) && model.variantsByParent) {
      for (const [parentId, variants] of Object.entries(model.variantsByParent)) {
        if (variants.some((v) => v.id === hit.id) && model.boats.some((b) => b.id === parentId)) {
          target = { kind: "boat", id: parentId };
          break;
        }
      }
    }
    if (hit?.kind === "boat" && target === hit && (intent?.alias === "coin" || intent?.alias === "ship") && !model.boats.some((b) => b.id === hit.id)) {
      const matches = model.boats.filter((b) => b.symbol.toLowerCase() === hit.id.toLowerCase());
      if (matches.length === 1) target = { kind: "boat", id: matches[0].id };
    }
    const valid = !target ? false : target.kind === "boat" ? model.boats.some((b) => b.id === target.id)
      : target.kind === "wreck" ? deadSummaries().has(target.id) || model.readings.wrecks.some((w) => w.id === target.id)
        : target.kind === "yard" ? yardCoins(this.ctx).some((c) => c.id === target.id)
          : target.kind === "harbour" ? Object.hasOwn(CHAIN_META, target.id) && model.harbours.some((h) => resolveChainId(h.chain) === target.id)
            : PANEL_LANDMARKS.has(target.id) || INSPECTABLE_PLACES.has(target.id);
    if (saved && !this.pendingLedger) this.set({ ledgerOpen: saved.ledgerOpen });
    const resolved = target?.kind === "harbour" && valid ? { ...target, id: model.harbours.find((h) => resolveChainId(h.chain) === target.id)!.chain } : target;
    const restrikeOwnsCamera = typeof location !== "undefined" && !!parseRestrikeSearch(location.search);
    if (valid) this.select(resolved, {
      fly: !restrikeOwnsCamera && !this.pendingLedger && this.pendingEpoch === this.ctx.rig.inputEpoch && (saved?.fly ?? true),
      fromLedger: !!saved?.origin,
      history: (target !== hit || intent?.alias) && this.normalizeSubject ? "replace" : "none",
    });
    else if (hit || intent?.obsolete || intent?.invalid) {
      this.select(null, { history: "none" });
      if (this.normalizeSubject) this.writeSubject(null, "replace");
      this.subjectNotice(intent?.obsolete ? "This place is no longer in the harbour." : "This subject is unavailable in the current harbour.");
    }
  }

  /** A programmatic camera move: a glide, or a cut under reduced motion. */
  moveTo(p: CameraPreset, opts?: { ms?: number; lift?: number }): void {
    if (this.state.reducedMotion) this.ctx.rig.applyPreset(p, true);
    else this.ctx.rig.glideTo(p, opts);
  }

  /** The landing framing for the current aspect (a tablet may have turned round since). */
  homeView(): CameraPreset {
    const fitted = this.ctx.services.get("home-view");
    return fitted?.() ?? this.home;
  }

  /**
   * Fly back to the framing the visitor landed on: an unhurried glide (at least 1.6 s, the crane lift
   * on long hops). Already home, it answers with a breath: a 4 % push-in and back ("here you are").
   */
  goHome(): void {
    this.stopAutomation();
    this.selectionEpoch = null;
    const p = this.homeView(), rig = this.ctx.rig;
    if (this.state.reducedMotion) { rig.applyPreset(p, true); return; }
    const settled = !rig.gliding && Math.abs(rig.distance - p.distance) < 1
      && Math.abs(rig.target.x - p.target[0]) < 1 && Math.abs(rig.target.z - p.target[2]) < 1;
    if (settled) { rig.glideTo(p, { ms: 1600, lift: -0.04 }); return; }
    const travel = glideTravel(rig.target.x, rig.target.z, rig.distance, p.target[0], p.target[2], p.distance);
    rig.glideTo(p, { ms: Math.max(1600, glideSeconds(travel) * 1000) });
  }

  /**
   * 1 / 2 / 3 and the strip's altitude buttons: a full-pose miegakure glide to the Waterline, Passage or Atlas
   * (a cut under reduced motion). False when the layout has no such pose (v1/v2 have no waterline).
   */
  goToView(view: CameraView): boolean {
    const layout = getLayout(this.ctx);
    if (!layout) return false;
    this.stopAutomation();
    this.selectionEpoch = null;
    return moveToView(this.ctx.rig, layout, view, this.state.reducedMotion);
  }

  /** The help sheet's orbit buttons: the same 5° step as Q / E (engine/input.ts), on altitude-curve harbours only. */
  orbitStep(dir: 1 | -1): void {
    if (!this.ctx.rig.hasAltitudeCurve) return;
    // orbiting keeps a Follow (only a pan or Escape lets go)
    this.stopWatch();
    this.ctx.rig.orbit(dir * Math.PI / 36);
  }

  /**
   * P3-A the Prism of the Pharos: its four rays stand only while the Pharos's record is open over a current, lit PSI
   * with all its components; anything else (closed, stale, unlit, missing) hands the beam null (0 draws).
   */
  private prismFor: PsiComponentsReading | null | undefined = undefined;
  private syncPrism(): void {
    const { selected, model, prismOff } = this.state;
    const psi = model?.readings.psi;
    const raw = !prismOff && selected?.kind === "landmark" && selected.id === "pharos" && model?.truth.stability.state === "current" && psi?.lit ? psi.components ?? null : null;
    const hasRay = raw != null && [raw.severity, raw.breadth, raw.stressBreadth, raw.trend].some((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) > 1e-4);
    const c = hasRay ? raw : null;
    if (c === this.prismFor) return;
    this.prismFor = c;
    this.ctx.services.get("beam")?.setPrism?.(c);
  }

  /** Hand the hovered / selected ships to the woodblock press's hidden-line keylines (a no-op on v1/v2). */
  private syncKeylines(): void {
    const targets = this.ctx.services.get("post")?.keylineTargets;
    if (!targets) return;
    const { hover, selected } = this.state;
    targets.selected = selected?.kind === "boat" ? selected.id : null;
    targets.hovered = hover?.kind === "boat" ? hover.id : null;
  }

  /** Cached backing-arc itinerary: skips geometry rebuilds when endpoints have moved <= 0.5 m. */
  private backingFor(fund: Boat, pose: { ids: readonly string[]; position: ArrayLike<number> }): Itinerary | null {
    const backedIds = fund.fundMeta?.backedIds;
    if (!backedIds?.length) return null;
    const fi = pose.ids.indexOf(fund.id);
    if (fi < 0) return null;
    const liveCore = (id: string) => { const x = this.boat(id); return !!x && isCoreBoat(x) && x.state !== "wrecked"; };
    const coords = [pose.position[fi * 3], pose.position[fi * 3 + 2]];
    for (const id of backedIds) {
      if (!liveCore(id)) continue;
      const bi = pose.ids.indexOf(id);
      if (bi >= 0) coords.push(pose.position[bi * 3], pose.position[bi * 3 + 2]);
    }
    const prev = this.backingCache;
    if (prev && prev.id === fund.id && prev.coords.length === coords.length
      && prev.coords.every((c, k) => Math.abs(c - coords[k]) <= 0.5)) {
      return prev.it;
    }
    const it = backingItinerary(fund, pose, liveCore);
    this.backingCache = { id: fund.id, coords, it };
    return it;
  }

  /** The selected boat's rounds on the water (fleet/route-line.ts). */
  private routeFrame(dt: number): void {
    const sel = this.state.selected, sim = getSim(this.ctx);
    const i = sel?.kind === "boat" && sim ? sim.pose.ids.indexOf(sel.id) : -1;
    const at: [number, number] | null = i >= 0 && sim ? [sim.pose.position[i * 3], sim.pose.position[i * 3 + 2]] : null;
    this.route.update(dt, !this.ctx.rig.gliding, this.state.reducedMotion, at);
  }

  // ------------------------------------------------------------------ idle breath and the watch (W)

  private lastInputAt = performance.now();
  private seenEpoch = 0;
  private readonly breathGoal = { k: 0, dx: 0, dz: 0 };

  /** Any visitor input: the idle clock restarts (and a breath under way eases out). */
  noteInput(): void { this.lastInputAt = performance.now(); }

  /**
   * Idle breath (12-M7a): after 3 min with no input and nothing open, the view breathes ±3 % and a few
   * metres round where it rests over a 90 s sine; any input lets it ease back out. Render-only (the rig's
   * breath offset): it never travels and never moves the goal. Still under reduced motion.
   */
  private breathFrame(dt: number): void {
    const s = this.state, rig = this.ctx.rig;
    if (s.watchPaused) return;
    const active = !s.reducedMotion && !s.selected && !s.follow && !s.watch && !s.searchOpen && !s.ledgerOpen && !rig.gliding;
    const g = this.breathGoal, w = this.watchRun, stop = w?.stops[w.i];
    // P2-C the watch's dwell drift: resting on a place (a ship is kept in view by the spring instead), never in a flight
    const dwell = !!w && !!stop && stop.kind !== "boat" && !s.reducedMotion && !rig.gliding && !s.selected && !s.searchOpen && !s.ledgerOpen;
    if (dwell) watchBreath(w!.dwell, g, !!s.longWatch);
    else if (active) idleBreath((performance.now() - this.lastInputAt) / 1000, g); else g.k = g.dx = g.dz = 0;
    const b = rig.breath, k = s.reducedMotion ? 1 : 1 - Math.exp(-dt * 2.5);
    b.k += (g.k - b.k) * k; b.dx += (g.dx - b.dx) * k; b.dz += (g.dz - b.dz) * k;
    if (Math.abs(b.k) < 1e-5 && Math.abs(b.dx) < 1e-3 && Math.abs(b.dz) < 1e-3) b.k = b.dx = b.dz = 0;
  }

  private watchRun: {
    stops: WatchStop[]; i: number; dwell: number; epoch: number; spring: { x: number; z: number; vx: number; vz: number };
    /** P2-C an incident print's aim, offset from the ship it keeps in view (0 for the plain framing). */
    off?: { x: number; z: number } | undefined;
  } | null = null;

  private watchRanked: { model: HarbourModel | null; second: number; stops: WatchStop[] } | null = null;
  private watchStops(): WatchStop[] {
    const model = this.state.model, second = Math.floor(Date.now() / 1000);
    if (this.watchRanked?.model !== model || this.watchRanked.second !== second) this.watchRanked = { model, second, stops: eightViews(model, Date.now()) };
    return this.watchRanked.stops;
  }

  private watchEmpty(): string {
    const current = watchSources(this.state.model, Date.now());
    return truthCopy({ kind: "watch", waiting: !current.fleet || !current.peg });
  }

  toggleWatch(): void { if (this.state.watch) this.stopWatch(); else this.startWatch(); }

  /** W: glide between the day's data-ranked subjects, ~20 s at each, pinning the hover tag. Opt-in only. */
  startWatch(): void {
    const stops = this.watchStops();
    if (!stops.length) { this.set({ announce: this.watchEmpty() }); return; }
    if (this.state.selected) this.select(null, { history: "none" });
    this.setFollow(null);
    this.offerResume(null);
    // A held key or a coasting pan would otherwise cancel the first stop on the next frame.
    this.keyDirs.clear();
    this.keyVel.x = this.keyVel.y = 0;
    this.set({ ledgerOpen: false, searchOpen: false, guideStop: null });
    const rig = this.ctx.rig;
    this.watchRun = { stops, i: -1, dwell: 0, epoch: rig.inputEpoch, spring: { x: rig.target.x, z: rig.target.z, vx: 0, vz: 0 } };
    // the director labels the camera WATCH: an outside automation steers it
    rig.setWatch(true);
    this.watchNext();
  }

  stopWatch(cancelMotion = true): void {
    if (!this.watchRun && !this.state.watch) return;
    this.watchRun = null;
    this.ctx.rig.setWatch(false);
    if (cancelMotion) this.ctx.rig.stop();
    this.setHover(null);
    this.set({ watch: null, watchTitle: null, watchPaused: false, announce: "Watch ended." });
  }

  /** P2-C pause or resume the watch's dwell (the camera rests; nothing moves on until resumed). */
  toggleWatchPause(): void {
    if (!this.watchRun) return;
    const paused = !this.state.watchPaused;
    this.set({ watchPaused: paused, announce: paused ? "Watch paused." : "Watch resumed." });
  }

  /** P2-C the opt-in Long Watch: a slower, contemplative dwell at each view. */
  toggleLongWatch(): void {
    const on = !this.state.longWatch;
    this.set({ longWatch: on, announce: on ? `Long Watch: ${LONG_WATCH_DWELL_S} seconds at each view.` : `Watch pace: ${WATCH_DWELL_S} seconds at each view.` });
  }

  /** P2-C the current stop's dwell share (0…1; 0 in flight), or null without a watch. */
  watchProgress(): number | null {
    const w = this.watchRun;
    if (!w) return null;
    if (this.ctx.rig.gliding) return 0;
    return Math.min(1, w.dwell / (this.state.longWatch ? LONG_WATCH_DWELL_S : WATCH_DWELL_S));
  }

  stopAutomation(): void {
    this.stopWatch(); this.setFollow(null); this.ctx.rig.stop();
    this.keyVel.x = this.keyVel.y = 0;
    releaseKeyOrbit(this.ctx.rig);
  }

  dismissHover(): boolean {
    if (!this.state.hover) return false;
    const hit = this.state.hover;
    this.hoverHeld = false; this.setHover(null); this.suppressedHover = hit;
    return true;
  }

  watchPrevious(): void { this.watchNext(-1); }

  /** Inspect the current stop: a deliberate subject change, so it takes a history entry (Back returns to the watch's harbour). */
  inspectWatch(): void {
    const stop = this.watchRun?.stops[this.watchRun.i], hit = stop && watchHit(stop);
    if (hit && this.watchStops().some((s) => s.id === stop.id && s.reason === stop.reason)) this.select(hit, { history: "push" });
  }

  /**
   * O7-I4, the moment slip's Look: on request only, an off-screen subject gets a glide (a cut when motion is still)
   * and its tag shows. A subject already in the free area stays where it is; nothing opens.
   */
  look(hit: PickHit): void {
    const subject = this.subjectBounds(hit);
    if (!subject) return;
    this.stopWatch(); this.setFollow(null);
    const { camera, renderer } = this.ctx;
    const width = renderer.domElement.clientWidth || innerWidth, height = renderer.domElement.clientHeight || innerHeight;
    const space = this.space ?? usableSpace(width, height, []);
    camera.updateMatrixWorld();
    const p = new THREE.Vector3(...subject.center).project(camera);
    const x = ((p.x + 1) / 2) * width, y = ((1 - p.y) / 2) * height;
    if (!(Math.abs(p.z) <= 1 && x >= space.left && x <= space.right && y >= space.top && y <= space.bottom)) {
      const pose = this.selectionPose(hit);
      if (pose) this.moveTo(pose);
    }
    this.setHover(hit);
  }

  /** What a stop is called on the watch's controls: a ship's symbol, a landmark's place name. */
  private watchName(stop: WatchStop): string | null {
    return stop.kind === "boat" ? this.boat(stop.id)?.symbol ?? null : stop.name ?? null;
  }

  watchNext(direction: 1 | -1 = 1): void {
    const w = this.watchRun;
    if (!w) return;
    const previous = w.stops[w.i];
    w.stops = this.watchStops();
    if (!w.stops.length) { this.stopWatch(); this.set({ announce: this.watchEmpty() }); return; }
    const n = w.stops.length, step = direction === 1 ? 1 : n - 1;
    const at = previous ? w.stops.findIndex((s) => s.id === previous.id && s.reason === previous.reason) : -1;
    let i = at < 0 ? (direction === 1 ? 0 : n - 1) : (at + step) % n;
    // every stop is tried once: a destination this layout cannot frame is passed by, never the end of the tour
    for (let tries = 0; tries < n; tries++, i = (i + step) % n) {
      if (!this.watchGo(w.stops[i])) continue;
      w.i = i;
      w.dwell = 0;
      return;
    }
    this.stopWatch();
  }

  /** Frame one watch stop and pin its tag; false when this layout has no way to frame it. */
  private watchGo(stop: WatchStop): boolean {
    const name = this.watchName(stop), hit = watchHit(stop), layout = getLayout(this.ctx);
    if (!name) return false;
    const { rig, camera } = this.ctx;
    // a vantage seen from a named view glides to that view first (the arch from the Waterline, the archipelago from the
    // Atlas); its subject's own anchor is not needed for that
    const viewed = !!stop.view && !!layout && moveToView(rig, layout, stop.view, this.state.reducedMotion);
    if (!viewed) {
      if (!hit) return false;
      // a ship is framed from WATCH_DIST and kept in view; a place is framed as its selection would be (as its print,
      // HAKKEI_POSE by title or by place: hakkeiPoseFor, where it has one), and holds still
      const incident = incidentPoseFor(stop);
      let pose = stop.kind !== "boat" || incident ? this.selectionPose(hit) : null;
      const print = pose && (incident ?? hakkeiPoseFor(stop)), anchor = print && this.subjectBounds(hit)?.center;
      if (pose && print && anchor) {
        // turned to the light = to the painted disc (the glint's virtual light: the dome's sun, or its moon at night),
        // not the shadow key, which can stand well off the painted moon
        const el = this.ctx.renderer.domElement, light = this.ctx.services.get("sky")?.shared.uGlintDir.value ?? this.ctx.uniforms.uSunDir.value;
        pose = hakkeiFrame(pose, anchor, print, {
          minDistance: rig.minDistance, maxDistance: rig.maxDistance, bounds: rig.bounds, light, yaw: (y) => this.landingYaw(y),
          aspect: (el.clientWidth || innerWidth) / Math.max(1, el.clientHeight || innerHeight),
        });
      }
      const w = this.watchRun, at = stop.kind === "boat" && pose ? this.picking.worldPosition(hit) : null;
      if (w) w.off = at && pose ? { x: pose.target[0] - at[0], z: pose.target[2] - at[2] } : undefined;
      if (!pose) {
        const pos = this.picking.worldPosition(hit);
        if (!pos) return false;
        pose = this.onCurve({
          target: [pos[0], 0, pos[2]], distance: THREE.MathUtils.clamp(WATCH_DIST, rig.minDistance, rig.maxDistance), fovDeg: camera.fov,
          pitchDeg: THREE.MathUtils.radToDeg(rig.pitch), yawDeg: THREE.MathUtils.radToDeg(rig.yaw),
        });
      }
      this.moveTo(pose);
    }
    this.picking.setHover(hit);
    this.set({ hover: hit, watch: { symbol: name, line: stop.line, ...(stop.kind === "view" ? { inspectable: false } : {}) }, watchTitle: stop.hakkeiTitle ?? null, announce: `Watch: ${name}, ${stop.line}.` });
    return true;
  }

  private watchFrame(dt: number): void {
    const w = this.watchRun, rig = this.ctx.rig;
    if (!w) return;
    if (rig.inputEpoch !== w.epoch) { this.stopWatch(false); return; }
    const stops = this.watchStops();
    const previous = w.stops[w.i];
    const supported = stops.findIndex((s) => s.id === previous?.id && s.reason === previous.reason);
    if (!stops.length) {
      this.stopWatch(); this.set({ announce: this.watchEmpty() }); return;
    }
    w.stops = stops;
    if (supported < 0) {
      if (this.state.reducedMotion || this.state.watchPaused) { this.stopWatch(); return; }
      w.i = -1; this.watchNext(); return;
    }
    w.i = supported;
    const stop = stops[supported], name = this.watchName(stop);
    if (name && (this.state.watch?.line !== stop.line || this.state.watch?.symbol !== name || (this.state.watchTitle ?? null) !== (stop.hakkeiTitle ?? null))) {
      this.set({ watch: { symbol: name, line: stop.line, ...(stop.kind === "view" ? { inspectable: false } : {}) }, watchTitle: stop.hakkeiTitle ?? null });
    }
    if (rig.gliding) { Object.assign(w.spring, { x: rig.target.x - (w.off?.x ?? 0), z: rig.target.z - (w.off?.z ?? 0), vx: 0, vz: 0 }); return; }
    if (this.state.reducedMotion || this.state.watchPaused) return;
    w.dwell += dt;
    if (w.dwell >= (this.state.longWatch ? LONG_WATCH_DWELL_S : WATCH_DWELL_S)) { this.watchNext(); return; }
    // keep her in view while she sails (the follow spring, no panel to clear); a landmark stays where it was framed
    if (stop.kind !== "boat") return;
    const p = this.picking.worldPosition({ kind: "boat", id: w.stops[w.i].id });
    if (!p) return;
    springStep(w.spring, p[0], p[2], FOLLOW_OMEGA, dt);
    rig.steer(w.spring.x + (w.off?.x ?? 0), w.spring.z + (w.off?.z ?? 0));
  }

  // ------------------------------------------------------------------ postcard (P)

  private printing = false;
  private captureCount = 0;
  private readonly captures = new AbortController();
  private readonly postcardFns = new Set<() => void>();
  onPostcard(fn: () => void): () => void { this.postcardFns.add(fn); return () => this.postcardFns.delete(fn); }
  requestPostcard(): void { for (const fn of this.postcardFns) fn(); }

  /** The print's title: the selected ship or place (the focus trail's last crumb), else the altitude's own name. */
  private printViewLabel(): string {
    try {
      const crumb = this.state.selected ? (this.state.focusTrail ?? this.trailFor(this.state.selected)).at(-1) : null;
      if (crumb?.label && crumb.subject) return crumb.label;
    } catch { /* a layout still arriving: fall back to the altitude */ }
    const mix = (this.ctx?.rig as { atlasMix?: number } | undefined)?.atlasMix;
    return typeof mix === "number" && mix > 0.5 ? "Floating Atlas" : "The Red Passage";
  }

  /** Copy pixels and provenance inside the same successful composer render, at display resolution. */
  async captureFrame(low = false, cancel?: AbortSignal, opts?: { skipDelay?: boolean }): Promise<PostcardFrame> {
    const lifetime = this.captures.signal;
    lifetime.throwIfAborted();
    this.captureCount++;
    this.setHover(null);
    this.set({ capturing: true });
    try {
      // let the hover lift fade from the hulls (~250 ms) before the first shutter (skipped on subsequent Ōban tiles)
      if (!low && !opts?.skipDelay) await new Promise((r) => setTimeout(r, 320));
      lifetime.throwIfAborted();
      const signal = this.ctx.signal;
      signal?.throwIfAborted(); cancel?.throwIfAborted();
      return await new Promise<PostcardFrame>((resolve, reject) => {
        const src = this.ctx.renderer.domElement;
        const aspect = 1.6;
        let cover: HTMLCanvasElement | undefined, restore: (() => void) | undefined;
        const finish = () => {
          unsubscribe(); clearTimeout(timeout);
          lifetime.removeEventListener("abort", abort);
          signal?.removeEventListener("abort", abort); cancel?.removeEventListener("abort", abort);
          restore?.(); this.printing = false;
          // The engine has already queued the next live render before this callback.
          if (cover) requestAnimationFrame(() => cover?.remove());
        };
        const abort = () => { finish(); reject(new DOMException("Capture cancelled", "AbortError")); };
        const timeout = setTimeout(() => { finish(); reject(new Error("No completed postcard frame")); }, 5000);
        const unsubscribe = this.engine.onRendered((rendered) => {
          try {
            if (low && !cover) {
              // Hold the last live image over the WebGL canvas for the single alternate render.
              cover = document.createElement("canvas");
              cover.width = src.width; cover.height = src.height;
              cover.getContext("2d")!.drawImage(src, 0, 0);
              cover.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
              cover.setAttribute("aria-hidden", "true");
              src.after(cover);
              restore = this.engine.printFrom({ target: [-163, 33, -108], distance: 127, pitchDeg: 1.7, yawDeg: 40, fovDeg: 56 }, aspect);
              this.printing = true;
              return;
            }
            if (low && terrainOccludes(this.ctx.services.get("ground") ?? null, this.ctx.camera.position, ...this.ctx.rig.target.toArray())) {
              throw new Error("Low view obstructed");
            }
            const receipt = postcardReceipt(this.readModel(), this.ctx.timeOfDay.clockHour, Date.now(),
              renderedPresentation(rendered, this.ctx.services.get("readiness"), this.ctx.services.get("simulation-status")?.unavailable === true),
              this.state.selected, this.state.chartMode, low ? "Low Harbour View" : this.printViewLabel(), this.ctx.timeOfDay.hour);
            const frame = document.createElement("canvas");
            if (low) {
              // The lens is always 16:10. Resolve back to that ratio without enlarging either axis.
              frame.width = Math.min(src.width, Math.round(src.height * aspect));
              frame.height = Math.round(frame.width / aspect);
              frame.getContext("2d")!.drawImage(src, 0, 0, frame.width, frame.height);
            } else {
              frame.width = src.width; frame.height = src.height;
              frame.getContext("2d")!.drawImage(src, 0, 0);
            }
            resolve({ frame, receipt });
          } catch (error) { reject(error); }
          finish();
        });
        lifetime.addEventListener("abort", abort, { once: true });
        signal?.addEventListener("abort", abort, { once: true });
        cancel?.addEventListener("abort", abort, { once: true });
      });
    } finally { if (--this.captureCount === 0 && !this.disposed) this.set({ capturing: false }); }
  }

  // ------------------------------------------------------------------ keyboard camera

  private readonly keyDirs = new Set<string>();
  private readonly keyVel = { x: 0, y: 0 };

  /** Arrows / WASD held: pan at a steady screen speed, eased in and out (one pan per frame). */
  keyPan(dir: "up" | "down" | "left" | "right", held: boolean): void {
    if (held) this.keyDirs.add(dir); else this.keyDirs.delete(dir);
  }

  private keyPanFrame(dt: number): void {
    const d = this.keyDirs, v = this.keyVel;
    const tx = (d.has("left") ? 1 : 0) - (d.has("right") ? 1 : 0);
    const ty = (d.has("up") ? 1 : 0) - (d.has("down") ? 1 : 0);
    if (!tx && !ty && Math.abs(v.x) < 1 && Math.abs(v.y) < 1) { v.x = v.y = 0; return; }
    const len = Math.hypot(tx, ty) || 1;
    const gx = tx / len * KEY_PAN_PX_S, gy = ty / len * KEY_PAN_PX_S;
    const k = this.state.reducedMotion ? 1 : 1 - Math.exp(-dt * 8);
    const dx = this.state.reducedMotion ? gx * dt : gx * dt + (v.x - gx) * k / 8;
    const dy = this.state.reducedMotion ? gy * dt : gy * dt + (v.y - gy) * k / 8;
    v.x += (gx - v.x) * k; v.y += (gy - v.y) * k;
    const vh = this.ctx.renderer.domElement.clientHeight || innerHeight;
    const [wx, wz] = this.ctx.rig.dragToWorld(dx, dy, vh);
    this.ctx.rig.pan(wx, wz);
  }

  /** + / −: accumulate steps on the pending distance with a 150 ms chase (a cut under reduction). */
  keyZoom(dir: 1 | -1): void {
    const rig = this.ctx.rig;
    // zooming keeps a Follow (only a pan or Escape lets go)
    if (this.state.watch) this.stopWatch();
    rig.zoom(dir > 0 ? 1 / KEY_ZOOM : KEY_ZOOM, 1 / 0.15, this.state.reducedMotion);
  }

  private stepList: string[] = [];
  private stepAt = 0;
  private stepEpoch = -1;

  /**
   * [ / ]: step through the hulls in view, largest first. The list is taken on the first press and kept
   * while the visitor keeps stepping (the camera moves with each step); a pan, zoom or a pause of 15 s
   * takes a fresh one.
   */
  stepHull(dir: 1 | -1): void {
    const now = performance.now(), rig = this.ctx.rig;
    if (!this.stepList.length || now - this.stepAt > 15000 || rig.inputEpoch !== this.stepEpoch) this.stepList = this.hullsInView();
    this.stepAt = now;
    this.stepEpoch = rig.inputEpoch;
    const list = this.stepList.filter((id) => this.boat(id));
    if (!list.length) { this.set({ announce: "No ships in view." }); return; }
    const cur = this.state.selected?.kind === "boat" ? list.indexOf(this.state.selected.id) : -1;
    const i = cur < 0 ? (dir > 0 ? 0 : list.length - 1) : (cur + dir + list.length) % list.length;
    const b = this.boat(list[i]);
    this.select({ kind: "boat", id: list[i] }, { history: "replace" });
    if (b) this.set({ announce: `${b.symbol}, ${i + 1} of ${list.length} in view.` });
  }

  /** Boats whose hull is on screen and not hidden behind the island, biggest supply first. */
  hullsInView(): string[] {
    const sim = getSim(this.ctx);
    if (!sim) return [];
    const cam = this.ctx.camera;
    cam.updateMatrixWorld();
    const v = new THREE.Vector3(), out: Array<{ id: string; s: number }> = [];
    for (let i = 0; i < sim.pose.count; i++) {
      v.set(sim.pose.position[i * 3], 1, sim.pose.position[i * 3 + 2]).project(cam);
      if (v.z >= 1 || Math.abs(v.x) > 0.95 || Math.abs(v.y) > 0.95) continue;
      const id = sim.pose.ids[i];
      if (this.picking.hidden(id)) continue;
      out.push({ id, s: this.boat(id)?.supply ?? -1 });
    }
    return out.sort((a, b) => b.s - a.s).map((o) => o.id);
  }

  // ------------------------------------------------------------------ follow (F): the rig's CHASE

  /** The rig's pan counter when the chase began: only a pan (never an orbit, a tilt or a zoom) lets Follow go. */
  private readonly fol = { pan: 0, detach: 0 };
  private resumeTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * The chased vessel as the rig samples her each frame: her position (offset as her selection frames her, beside the
   * folio panel), her velocity under way (the chase's look-ahead), her heading (its three-quarter stern bearing) and
   * whether she lies at a berth (the chase then turns slowly round her). Null once she has left the water.
   */
  private chaseSource(id: string): () => ChaseSample | null {
    return () => {
      const sim = getSim(this.ctx);
      const i = sim ? sim.pose.ids.indexOf(id) : -1;
      if (!sim || i < 0) return null;
      const p = sim.pose, x = p.position[i * 3], z = p.position[i * 3 + 2];
      const headings = p.heading as Float32Array | undefined, speeds = p.speed as Float32Array | undefined;
      const heading = headings ? headings[i] : 0, speed = speeds ? speeds[i] : 0, ph = p.phase[i];
      const underWay = ph === PH_SAILING || ph === PH_CASTING_OFF || ph === PH_APPROACHING;
      const phase = ph === PH_CASTING_OFF ? "casting-off" as const : underWay ? "sailing" as const : "berthed" as const;
      const pose = this.selectionPose({ kind: "boat", id }, this.ctx.rig.pendingDistance);
      const w = this.picking.worldPosition({ kind: "boat", id });
      const ox = pose && w ? pose.target[0] - w[0] : 0, oz = pose && w ? pose.target[2] - w[2] : 0;
      return {
        x: x + ox, y: pose ? pose.target[1] : 0, z: z + oz,
        vx: underWay ? speed * Math.sin(heading) : 0, vz: underWay ? speed * Math.cos(heading) : 0,
        heading, berthed: !underWay, phase,
      };
    };
  }

  /**
   * Start or stop following a boat: the rig's CHASE director mode (a critically damped three-quarter stern chase with
   * velocity look-ahead). Hidden under reduced motion (the world is still). A docked vessel can be followed too: the
   * chase settles on her and turns gently round her berth until she casts off.
   */
  setFollow(id: string | null): void {
    if (id && this.state.reducedMotion) return;
    if (id === this.state.follow) return;
    const rig = this.ctx.rig;
    if (id) {
      this.selectionEpoch = rig.inputEpoch;
      this.set({ ledgerOpen: false });
      rig.focusOn(null);
      rig.setChaseTarget(this.chaseSource(id), id);
      this.fol.pan = rig.panEpoch;
      this.fol.detach = rig.chaseDetachEpoch;
      this.offerResume(null);
    } else if (this.state.follow && rig.mode === "chase") rig.setChaseTarget(null);
    const b = id ? this.boat(id) : null;
    this.set({ follow: id, announce: b ? `Following ${b.symbol}.` : this.state.follow ? "Stopped following." : this.state.announce });
  }

  /** F: follow the selected vessel (sailing or docked), or let go. */
  toggleFollow(): void {
    const sel = this.state.selected;
    if (this.state.follow) this.setFollow(null);
    else if (sel?.kind === "boat") this.setFollow(sel.id);
  }

  /**
   * Orbiting, tilting and zooming keep following (the visitor inspects her while she sails; a zoom stopped at its clamp
   * is still a zoom); only a pan lets go (the rig's panEpoch), or anything that took the camera from the chase (a new
   * flight, the rail, Home, a vessel gone from the water).
   */
  private followFrame(): void {
    if (!this.state.follow) return;
    const rig = this.ctx.rig;
    if (rig.panEpoch !== this.fol.pan || rig.mode !== "chase") {
      const id = this.state.follow, panned = rig.chaseDetachEpoch !== this.fol.detach;
      this.setFollow(null);
      // P2-C the rig's chaseDetachEpoch: a pan (never a flight, Home or the rail) let go of her; offer her back
      const b = panned && !this.state.reducedMotion ? this.boat(id) : null;
      if (b && b.state !== "wrecked") this.offerResume({ id, symbol: b.symbol });
    }
  }

  /** P2-C show (or clear) the "Resume following" slip; it leaves by itself after RESUME_FOLLOW_MS. */
  private offerResume(r: { id: string; symbol: string } | null): void {
    clearTimeout(this.resumeTimer);
    this.set({ resumeFollow: r });
    if (r) this.resumeTimer = setTimeout(() => { if (!this.disposed) this.set({ resumeFollow: null }); }, RESUME_FOLLOW_MS);
  }

  /** P2-C the slip's Resume: follow her again (if she is still on the water and motion is not still). */
  resumeFollowing(): void {
    const r = this.state.resumeFollow;
    this.offerResume(null);
    if (!r || this.state.reducedMotion || !this.boat(r.id)) return;
    this.stopWatch(false);
    this.setFollow(r.id);
  }
  dismissResume(): void { this.offerResume(null); }

  // ------------------------------------------------------------------ P2-C the 5-second arrival (wake.ts)

  private arrivalHit: PickHit | null = null;
  /**
   * One step of the arrival (wake.ts ARRIVAL_EVENT): tag that anchor (watch.ts arrivalAnchors) unless the visitor is
   * already pointing, reading or watching; −1 lets the last tag go. The tag is the same hover tag, with its own reading.
   */
  arrivalCue(step: number): void {
    const s = this.state;
    if (step < 0) {
      if (this.arrivalHit && sameHit(s.hover, this.arrivalHit)) this.setHover(null);
      this.arrivalHit = null;
      return;
    }
    if (s.reducedMotion || s.selected || s.watch || s.follow || s.searchOpen || s.ledgerOpen || s.shipChoices.length || this.pointer.inside) return;
    const a = arrivalAnchors(s.model, Date.now())[step];
    if (!a) return;
    this.arrivalHit = a.hit;
    this.setHover(a.hit);
    this.set({ announce: `${a.name}: ${a.line}.` });
  }

  // ------------------------------------------------------------------ P2-C lenses, the press proof and the vigil

  /** The Chart Lens (P2-A draws it through the picker); the polite line names it. */
  setChartLens(lens: ChartLens): void {
    (this.picking as Partial<UIPicking>).setChartLens?.(lens);
    const label = CHART_LENSES.find((l) => l.id === lens)?.label ?? lens;
    this.set({ chartLens: lens, announce: lens === "off" ? "Chart lens off." : `Chart lens: ${label}.` });
  }

  /** The press-proof lens the woodblock press prints (full colour, sumi-zuri, aizuri-e); single owner across HUD & Postcard. */
  setProofLens(lens: ProofLensInput): void {
    const canon: ProofLens = lens === "sumi-zuri" ? "sumi" : lens === "aizuri-e" ? "aizuri" : lens === "nishiki-e" ? "full" : lens;
    const wb = (this.ctx?.services?.get("post")?.woodblock
      ?? (this.engine as { post?: { woodblock?: { setProofLens?: (l: ProofLensInput) => void } | null } }).post?.woodblock) as { setProofLens?: (l: ProofLensInput) => void } | null | undefined;
    wb?.setProofLens?.(lens);
    this.set({ proofLens: canon, announce: `Press proof: ${PROOF_LABEL[canon]}.` });
  }

  /** The opt-in 30 Hz vigil cadence while idle (any input restores the full rate for a moment). */
  setVigil(on: boolean): void {
    (this.engine as { setVigilMode?: (v: boolean) => void }).setVigilMode?.(on);
    this.set({ vigil: on, announce: on ? "Vigil: the harbour rests at 30 frames a second while idle." : "Vigil off: full frame rate." });
  }

  // ------------------------------------------------------------------ P2-C the Reader's Loupe

  /** Alt held with the pointer over the canvas (a desktop pointer only). */
  private loupeHeld = false;
  private loupeOn = false;
  private loupeNotesAt = 0;

  toggleLoupe(on = !this.state.loupe): void {
    this.set({ loupe: on, announce: on ? "Reader's loupe on: subjects inside it are listed." : "Reader's loupe off." });
  }

  /** Alt over the canvas holds the loupe (keyboard and touch use the brass button). */
  private attachLoupeKeys(): void {
    const typing = (t: EventTarget | null) => t instanceof Element && !!t.closest("input,textarea,select,[contenteditable]");
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Alt" || e.repeat || typing(e.target) || !this.pointer.inside || this.lastPointerType === "touch") return;
      if (typeof document !== "undefined" && document.querySelector("dialog[open]")) return;
      e.preventDefault();
      this.loupeHeld = true;
    };
    const up = (e: KeyboardEvent) => { if (e.key !== "Alt" || !this.loupeHeld) return; e.preventDefault(); this.loupeHeld = false; };
    const release = () => { this.loupeHeld = false; };
    const onVis = () => { if (typeof document !== "undefined" && document.hidden) this.loupeHeld = false; };
    addEventListener("keydown", down, true);
    addEventListener("keyup", up, true);
    addEventListener("blur", release);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);
    this.cleanups.push(() => {
      removeEventListener("keydown", down, true);
      removeEventListener("keyup", up, true);
      removeEventListener("blur", release);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis);
    });
  }

  /** The loupe's centre (client px) and radius: the pointer over the canvas, else the canvas' centre; null when off. */
  loupeGeometry(cached = false): { x: number; y: number; r: number } | null {
    if (cached) return this.loupeGeom;
    if (!((this.state.loupe || this.loupeHeld) && !this.state.capturing)) return null;
    const rect = this.picker.canvasRect();
    const w = rect.width, h = rect.height;
    const pointer = this.pointer.inside && this.lastPointerType !== "touch";
    return { x: pointer ? this.pointer.x : rect.left + w / 2, y: pointer ? this.pointer.y : rect.top + h / 2, r: LOUPE_RADIUS_PX };
  }

  private loupeGeom: { x: number; y: number; r: number } | null = null;
  private loupeFrame(nowMs: number): void {
    const g = this.loupeGeom = this.loupeGeometry();
    const wb = this.ctx.services.get("post")?.woodblock ?? (this.engine as { post?: { woodblock?: { setLoupe?: (x: number, y: number, r: number, k: number) => void } | null } }).post?.woodblock;
    if (!g) {
      if (this.loupeOn) { this.loupeOn = false; wb?.setLoupe?.(0, 0, 0, 0); if (this.state.loupeNotes?.length) this.set({ loupeNotes: [] }); }
      return;
    }
    const rect = this.picker.canvasRect();
    wb?.setLoupe?.(g.x - rect.left, g.y - rect.top, g.r, 1);
    this.loupeOn = true;
    if (nowMs - this.loupeNotesAt < LOUPE_NOTES_MS) return;
    this.loupeNotesAt = nowMs;
    const notes = this.loupeSubjects(g);
    const prev = this.state.loupeNotes ?? [];
    if (notes.length !== prev.length || notes.some((n, i) => n.key !== prev[i]!.key || n.detail !== prev[i]!.detail)) this.set({ loupeNotes: notes });
  }

  /**
   * The subjects inside the loupe, nearest its centre first (at most LOUPE_NOTES_MAX): ships (symbol and supply, from
   * current fleet readings only), harbours and districts (hoverInfo: vessels inside now and the chain's reported share)
   * and named landmarks. A reading that is not current is said to be so, never filled in.
   */
  private loupeSubjects(g: { x: number; y: number; r: number }): LoupeNote[] {
    const model = this.state.model;
    if (!model) return [];
    const fleetCurrent = model.truth.stablecoins.state === "current";
    const found: Array<LoupeNote & { d: number }> = [];
    const pt = { x: 0, y: 0, visible: false };
    const consider = (hit: PickHit, label: string, detail: () => string) => {
      const p = this.picking.screenPosition(hit, pt);
      if (!p?.visible) return;
      const d = Math.hypot(p.x - g.x, p.y - g.y);
      if (d <= g.r) found.push({ key: `${hit.kind}:${hit.id}`, hit, label, detail: detail(), d });
    };
    for (const b of model.boats) {
      if (b.state === "wrecked" || !isCoreBoat(b)) continue;
      consider({ kind: "boat", id: b.id }, b.symbol, () => (!fleetCurrent ? "fleet readings not current"
        : typeof b.supply === "number" ? `${money(b.supply)} supply` : ""));
    }
    for (const h of model.harbours) {
      const hit: PickHit = { kind: "harbour", id: h.chain };
      consider(hit, `${h.chain} Harbour`, () => {
        const info = (this.picking as Partial<UIPicking>).hoverInfo?.(hit);
        const parts = [info?.vessels != null ? `${info.vessels} ${info.vessels === 1 ? "vessel" : "vessels"} here` : "",
          !fleetCurrent ? "supply readings not current"
            : info?.supplyShare != null ? `${(info.supplyShare * 100).toFixed(1)} % of attributed supply` : ""];
        return parts.filter(Boolean).join(" · ");
      });
    }
    for (const id of Object.keys(PLACE_NAME)) {
      const hit: PickHit = { kind: "landmark", id };
      consider(hit, PLACE_NAME[id]!, () => {
        const info = (this.picking as Partial<UIPicking>).hoverInfo?.(hit);
        return info?.vessels != null ? `${info.vessels} ${info.vessels === 1 ? "vessel" : "vessels"} here` : "";
      });
    }
    found.sort((a, b) => a.d - b.d);
    return found.slice(0, LOUPE_NOTES_MAX).map(({ key, hit, label, detail }) => ({ key, hit, label, detail }));
  }

  // ------------------------------------------------------------------ reads

  boat(id: string): Boat | null {
    return this.state.model?.boats.find((b) => b.id === id) ?? null;
  }

  whereaboutsOf(id: string, includeCircuit = false): Whereabouts {
    const sim = getSim(this.ctx);
    if (!sim) return { kind: "unknown", place: null };
    const i = sim.pose.ids.indexOf(id);
    if (i < 0) return { kind: "unknown", place: null };
    if (sim.routeUnavailable?.has(id)) return { kind: "route-unavailable", place: null };
    const slot = sim.layout.slots[sim.pose.slot[i]] ?? null;
    const place = slot ? sim.layout.pierChains.get(slot.where) ?? null : null;
    const w = whereabouts(sim.pose.phase[i], slot?.where === "far" ? "far" : slot?.kind ?? null, place, sim.pose.outing?.[i] === 1);
    if (includeCircuit) {
      w.staleRoute = sim.frozen || this.state.model?.truth.stablecoins.state === "stale";
      w.order = w.staleRoute ? null : sim.circuitOrderOf?.(id) ?? null;
    }
    return w;
  }

  underWay(): number | null { return getSim(this.ctx)?.stats.underWay ?? null; }

  /** Boats lying in a sea zone right now (by the sim pose), biggest first; null without a sim or zone. */
  boatsInZone(zoneId: string): Boat[] | null {
    const sim = getSim(this.ctx), zone = zoneFor(getLayout(this.ctx), zoneId);
    if (!sim || !zone) return null;
    const out: Boat[] = [];
    for (let i = 0; i < sim.pose.count; i++) {
      if (!inPoly(sim.pose.position[i * 3], sim.pose.position[i * 3 + 2], zone.polygon)) continue;
      const b = this.boat(sim.pose.ids[i]);
      if (b) out.push(b);
    }
    return out.sort((a, b) => bySupply(a, b));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.captures.abort();
    releaseKeyOrbit(this.ctx.rig);
    clearTimeout(this.resumeTimer);
    if (!readingSession) readingSession = { selected: this.state.selected, ledger: this.state.ledger!, ledgerOpen: this.state.ledgerOpen,
      origin: !!this.state.ledgerOrigin, fly: this.selectionEpoch === this.ctx.rig.inputEpoch, url: location.href, pending: this.pendingSubject };
    this.measurements.dispose();
    for (const c of this.cleanups) c();
    this.picking.dispose();
    this.frameFns.clear();
    this.frameWrites.clear();
    this.listeners.clear();
  }
}
