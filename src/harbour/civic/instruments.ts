import * as THREE from "three";
import type { EventKind } from "../model/events";
import { woodblockSolid } from "../world/materials";
import { toWorld, type LoadedPlot } from "./assemble";

/**
 * THE DORMANT ACROPOLIS, AWAKE (P2-B): the instruments the civic GLBs already carry as empty anchors, brought to life
 * from live data. One instanced draw of plain bronze rods for all of them:
 *   registry.bell             the bell's clapper swings and rings softly once a CONFIRMED registry event (a grade, a
 *                             hull class, a launch; a death tolls twice) enters the Day Book; still otherwise
 *   keeperslog.vane           the weathervane's arrow turns smoothly into the live wind (the gust service's heading);
 *                             a calm or missing wind holds it where it stands
 *   chartroom.telescope_tip   the glass slews to the highest-attention subject: the moment being staged, else an
 *                             observed active depeg (the Shoals), else a lit PSI (the Pharos), else it rests seaward
 * Reduced motion: no swing at all, and the vane and the glass are re-posed at once (no slew). Each instrument no-ops
 * (draws nothing) when its anchor is absent. (customs.clock is a painted dial in the board atlas: civic-system.)
 */

/** Confirmed Day Book kinds that ring the Registry's bell (deaths toll twice). */
export const BELL_EVENTS: ReadonlySet<EventKind> = new Set<EventKind>(["grade", "hull-class", "launch", "death"]);
/** One toll's length (s), its swing period (s) and peak (rad); at most this many tolls queue at once. */
export const BELL_TOLL_S = 6;
export const BELL_PERIOD_S = 1.6;
export const BELL_SWING = 0.3;
export const BELL_MAX_TOLLS = 3;
/** Below this wind strength (0..1) the vane holds: no wind to read. */
export const VANE_CALM = 0.03;
/** The vane's and the glass's easing rates (1/s). */
export const VANE_RATE = 1.2;
export const SCOPE_RATE = 0.45;

/** The clapper's swing (rad) `t` s into a toll: a damped swing windowed to rest exactly at BELL_TOLL_S. */
export function bellSwing(t: number): number {
  if (!(t > 0) || t >= BELL_TOLL_S) return 0;
  return BELL_SWING * Math.sin((2 * Math.PI * t) / BELL_PERIOD_S) * Math.exp(-t / 2.2) * (1 - t / BELL_TOLL_S);
}

/**
 * The tolls owed for the Day Book (newest first) since `seen`, the newest entry already rung (null: none yet): one per
 * registry entry, two for a death, capped. `newest` is the id to remember next.
 */
export function registryTolls(book: ReadonlyArray<{ id: string; kind: EventKind }>, seen: string | null): { tolls: number; newest: string | null } {
  let tolls = 0;
  for (const e of book) {
    if (e.id === seen) break;
    if (BELL_EVENTS.has(e.kind)) tolls += e.kind === "death" ? 2 : 1;
  }
  return { tolls: Math.min(BELL_MAX_TOLLS, tolls), newest: book[0]?.id ?? seen };
}

/** The vane's yaw (arrow along (sin y, cos y)) pointing INTO a wind blowing toward (dx, dz); null when calm / unknown. */
export function vaneYaw(dx: number, dz: number, amp: number): number | null {
  if (!(amp >= VANE_CALM) || !(Math.hypot(dx, dz) > 1e-6)) return null;
  return Math.atan2(-dx, -dz);
}

/** Exponential approach of an angle to its target along the short way round. */
export function easeAngle(cur: number, target: number, dt: number, rate: number): number {
  let d = target - cur;
  d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
  return cur + d * (1 - Math.exp(-rate * Math.max(0, dt)));
}

export type ScopeSubject = "shoals" | "pharos" | "slipway" | "cove" | "customs";

/** What the chart room's glass watches: the staged moment's place, else an active depeg, else a lit PSI, else nothing. */
export function scopeSubject(o: { current: EventKind | null; depeg: boolean; psiLit: boolean }): ScopeSubject | null {
  switch (o.current) {
    case "depeg": case "recovery": return "shoals";
    case "launch": return "slipway";
    case "death": return "cove";
    case "flow-hour": return "customs";
    case "psi-band": case "dews-band": return "pharos";
    default: break;
  }
  return o.depeg ? "shoals" : o.psiLit ? "pharos" : null;
}

/** World placements of the instruments (null: that anchor is absent). */
export interface InstrumentSites {
  /** the bell's hanging point, and the axis it swings about (the bell frame's across) */
  bell: { at: THREE.Vector3; axis: THREE.Vector3 } | null;
  /** the vane's spindle top */
  vane: THREE.Vector3 | null;
  /** the glass's pivot, and its resting yaw (seaward, the chart room's front) */
  scope: { at: THREE.Vector3; rest: number } | null;
}

/** A plot's anchor in world space: the manifest's anchor point, else a GLB node of that name (an empty), else null. */
export function anchorWorld(p: LoadedPlot | null, name: string, out = new THREE.Vector3()): THREE.Vector3 | null {
  if (!p) return null;
  const a = p.spec.anchors?.[name];
  if (Array.isArray(a) && a.length >= 3 && a.slice(0, 3).every((v) => typeof v === "number" && Number.isFinite(v))) return toWorld(p.root, a as number[], out);
  const node = p.nodes.get(name);
  if (!node) return null;
  node.updateWorldMatrix(true, false);
  return node.getWorldPosition(out);
}

/** The instrument sites from the loaded plots (matrices current). */
export function instrumentSites(byKind: (k: string) => LoadedPlot | null): InstrumentSites {
  const reg = byKind("registry"), log = byKind("keeperslog"), chart = byKind("chartroom");
  const bellAt = anchorWorld(reg, "bell");
  const vaneAt = anchorWorld(log, "vane");
  const scopeAt = anchorWorld(chart, "telescope_tip");
  const dir = (p: LoadedPlot, x: number, z: number) => new THREE.Vector3(x, 0, z).transformDirection(p.root.matrixWorld);
  let rest = 0;
  if (chart && scopeAt) { const f = dir(chart, 0, 1); rest = Math.atan2(f.x, f.z); }
  return {
    bell: reg && bellAt ? { at: bellAt, axis: dir(reg, 1, 0) } : null,
    // the arrow turns a little above the spindle's top (clear of the finial)
    vane: vaneAt ? vaneAt.setY(vaneAt.y + 0.35) : null,
    scope: scopeAt ? { at: scopeAt, rest } : null,
  };
}

/** Instance slots: the clapper's rod and bob; the vane's shaft, tail fin and head; the glass's tube and eyepiece. */
const CLAPPER = 0, BOB = 1, SHAFT = 2, FIN = 3, HEAD = 4, TUBE = 5, EYE = 6;
export const INSTRUMENT_COUNT = 7;

export interface InstrumentInputs {
  /** the Day Book (newest first) and its version */
  book: ReadonlyArray<{ id: string; kind: EventKind }> | null;
  bookVersion: number;
  /** the wind blowing toward (dx, dz), strength 0..1 (null: no wind service) */
  wind: { dx: number; dz: number; amp: number } | null;
  /** the glass's target (world xz), or null to rest seaward */
  target: { x: number; z: number } | null;
}

export class AcropolisInstruments {
  readonly mesh: THREE.InstancedMesh;
  /** clapper swing (rad), vane yaw, glass yaw (read by tests and captures) */
  swing = 0;
  vane: number;
  scope: number;
  /** tolls still owed, and seconds into the current one (-1 = at rest) */
  private owed = 0;
  private tollT = -1;
  private seen: string | null = null;
  private bookVersion = -1;
  private primed = false;
  private readonly m = new THREE.Matrix4();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  /** rod()'s own basis temporaries (never an argument) */
  private readonly ax = new THREE.Vector3();
  private readonly az = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly q = new THREE.Quaternion();

  constructor(readonly sites: InstrumentSites) {
    const g = new THREE.CylinderGeometry(1, 1, 1, 8, 1);
    g.translate(0, 0.5, 0);
    const mat = woodblockSolid(new THREE.MeshStandardMaterial({ color: "#6A5436", roughness: 0.45, metalness: 0.35 }), "civic-instruments");
    this.mesh = new THREE.InstancedMesh(g, mat, INSTRUMENT_COUNT);
    this.mesh.name = "civic-instruments";
    this.mesh.castShadow = false;
    this.mesh.frustumCulled = false;
    this.vane = 0;
    this.scope = sites.scope?.rest ?? 0;
    this.mesh.visible = !!(sites.bell || sites.vane || sites.scope);
    this.place();
  }

  update(dt: number, moving: boolean, input: InstrumentInputs): void {
    // the bell: a confirmed registry entry since the last look owes a toll (the first look only takes its bearings)
    if (input.book && input.bookVersion !== this.bookVersion) {
      this.bookVersion = input.bookVersion;
      const r = registryTolls(input.book, this.seen);
      if (this.primed && moving) this.owed = Math.min(BELL_MAX_TOLLS, this.owed + r.tolls);
      this.seen = r.newest;
      this.primed = true;
    }
    if (!moving) { this.owed = 0; this.tollT = -1; this.swing = 0; }
    else {
      if (this.tollT < 0 && this.owed > 0) { this.owed--; this.tollT = 0; }
      if (this.tollT >= 0) {
        this.tollT += dt;
        this.swing = bellSwing(this.tollT);
        if (this.tollT >= BELL_TOLL_S) { this.tollT = -1; this.swing = 0; }
      }
    }
    // the vane into the wind (held in a calm or with no reading)
    const w = input.wind, yaw = w ? vaneYaw(w.dx, w.dz, w.amp) : null;
    if (yaw != null) this.vane = moving ? easeAngle(this.vane, yaw, dt, VANE_RATE) : yaw;
    // the glass on its subject, else seaward
    const s = this.sites.scope;
    if (s) {
      const t = input.target;
      const want = t ? Math.atan2(t.x - s.at.x, t.z - s.at.z) : s.rest;
      this.scope = moving ? easeAngle(this.scope, want, dt, SCOPE_RATE) : want;
    }
    this.place();
  }

  /** Writes every instance (absent instruments are collapsed to nothing). */
  private place(): void {
    const { bell, vane, scope } = this.sites;
    if (bell) {
      // the clapper hangs from the bell's crown and swings about the frame's across
      this.q.setFromAxisAngle(bell.axis, this.swing);
      this.d.set(0, -1, 0).applyQuaternion(this.q);
      this.rod(CLAPPER, bell.at, this.d, 0.62, 0.045, 0.045);
      this.b.copy(bell.at).addScaledVector(this.d, 0.56);
      this.rod(BOB, this.b, this.d, 0.16, 0.11, 0.11);
    } else this.zero(CLAPPER, BOB);
    if (vane) {
      this.d.set(Math.sin(this.vane), 0, Math.cos(this.vane));
      this.b.copy(vane).addScaledVector(this.d, -0.75);
      this.rod(SHAFT, this.b, this.d, 1.5, 0.035, 0.035);
      this.rod(FIN, this.b, this.d, 0.42, 0.015, 0.2);
      this.c.copy(vane).addScaledVector(this.d, 0.68);
      this.rod(HEAD, this.c, this.d, 0.16, 0.08, 0.02);
    } else this.zero(SHAFT, FIN, HEAD);
    if (scope) {
      // a brass glass on its mount, a few degrees above the horizon
      this.d.set(Math.sin(this.scope), 0.08, Math.cos(this.scope)).normalize();
      this.b.copy(scope.at).addScaledVector(this.d, -0.6);
      this.rod(TUBE, this.b, this.d, 1.5, 0.085, 0.085);
      this.c.copy(scope.at).addScaledVector(this.d, -0.85);
      this.rod(EYE, this.c, this.d, 0.28, 0.045, 0.045);
    } else this.zero(TUBE, EYE);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** A rod from `from` along unit `dir`, `len` long, radii `rx` across and `rz` up (makeBasis: no allocation). */
  private rod(i: number, from: THREE.Vector3, dir: THREE.Vector3, len: number, rx: number, rz: number): void {
    // across = dir × up (or any perpendicular when dir is vertical); up' = across × dir
    const x = this.ax.crossVectors(dir, this.up);
    if (x.lengthSq() < 1e-8) x.set(1, 0, 0);
    x.normalize();
    const z = this.az.crossVectors(x, dir).normalize();
    this.m.set(
      x.x * rx, dir.x * len, z.x * rz, from.x,
      x.y * rx, dir.y * len, z.y * rz, from.y,
      x.z * rx, dir.z * len, z.z * rz, from.z,
      0, 0, 0, 1,
    );
    this.mesh.setMatrixAt(i, this.m);
  }

  private zero(...slots: number[]): void {
    this.m.makeScale(0, 0, 0);
    for (const i of slots) this.mesh.setMatrixAt(i, this.m);
  }

  dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

export type ScopeTargets = Record<ScopeSubject, { x: number; z: number } | null>;

/** The glass's subjects in world xz from the layout (any the layout lacks is null: the glass then rests seaward). */
export function scopeTargets(
  layout: { pharos?: { position: readonly number[] } | undefined; zones?: { slipway?: { launchPath?: number[][] } | undefined; wreckCove?: { polygon: ReadonlyArray<readonly number[]> } | undefined } | undefined },
  shoals: readonly number[] | null,
  customs: readonly number[] | null,
): ScopeTargets {
  const lp = layout.zones?.slipway?.launchPath?.[0];
  const cove = layout.zones?.wreckCove?.polygon;
  const ph = layout.pharos?.position;
  return {
    shoals: shoals ? { x: shoals[0], z: shoals[1] } : null,
    pharos: ph ? { x: ph[0], z: ph[2] } : null,
    slipway: lp && lp.length >= 2 ? { x: lp[0], z: lp[1] } : null,
    cove: cove && cove.length ? { x: cove.reduce((a, p) => a + p[0], 0) / cove.length, z: cove.reduce((a, p) => a + p[1], 0) / cove.length } : null,
    customs: customs ? { x: customs[0], z: customs[2] } : null,
  };
}
