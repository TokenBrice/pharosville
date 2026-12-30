import * as THREE from "three";
import type { EngineContext } from "../engine/types";
import { lampJitter, lampRank, type LampWaveParams } from "./lamp-wave";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";

/**
 * 'lights' service: the harbour's many small lights (windows, quay lamps, pier heads, harbour lights,
 * riding lights). Each light gets, by kind: a projected light pool on the ground/planks, a bloomed
 * sprite, a shimmering pillar on the water when it stands by the sea, and — when it is among the 16
 * nearest the camera at night — a real point light. Everything scales with uWindowGlow / uNight.
 *
 * Pure data store; the LightsSystem owns the GPU side. Registered early (by the island system) so any
 * later system (fleet riding lights) can add lights during its own init.
 */
export type LightKind =
  | "window" | "lamp" | "arch_lamp" | "pierhead" | "harbourlight" | "riding" | "signal" | "hearth" | "brazier" | "cove_lantern"
  | "outer_lantern" | (string & {});

export interface LightsService {
  add(kind: LightKind, position: THREE.Vector3Like | [number, number, number], color?: string | THREE.Color, radius?: number): number;
  setOn(id: number, on: boolean): void;
  remove(id: number): void;
  /** Move a light (riding lights on moving boats). Cheap; pools are not re-projected for moving kinds. */
  setPosition(id: number, position: THREE.Vector3Like | [number, number, number]): void;
  /**
   * The light's place in the lamplighting wave (05-P3): 0 lit first at dusk (the Pharos) … 1 last (the town
   * edge); at dawn they go out in reverse. A lamplighter can walk the lights in this order. -1 = unknown id.
   */
  rankOf?(id: number): number;
  /** Scale one light's whole output (pool, sprite, pillar, point light) 0..1, for fades. Default 1. */
  setIntensity?(id: number, k: number): void;
}

export interface KindSpec {
  color: string;
  /** Light-pool radius on the ground (m); 0 = none. */
  pool: number;
  /** Pool peak (E/π, linear) at full glow. */
  poolK: number;
  /** Sprite core size (m) and HDR brightness; size 0 = no sprite. */
  sprite: number;
  spriteK: number;
  /** Real point-light intensity (three units) when promoted. 0 = never promoted. */
  point: number;
  /** Mounting height above the surface it lights (for the pool height test). */
  mount: number;
  /**
   * D11 analytical light (a reading's lantern, the keeper's vigil): shows its state at once, on the clock's glow alone,
   * never a lamp's moment in the lamp round or the arrival beat (lamp-wave.ts). No pool: pools take the round where
   * they fall.
   */
  analytic?: true;
  /**
   * P1-13 the bead's night-ladder rung (a ratio of the finished beacon B) when it is not the decorative wick core
   * (NIGHT_LUMINANCE_LADDER.wickCore): the outer-port constellation prints its beads on the outer-port rung.
   */
  rung?: number;
}

/**
 * The decorative lanterns' rich honey amber (lamp, arch_lamp, outer_lantern): the lantern glass's own tint, H 36.1°,
 * outside the warm-hue guard (the old #FFAE57 sat at H 31.1°, S 1.0) and never alarm scarlet.
 */
export const LANTERN_HONEY = "#ffbe5c";

export const KINDS: Record<string, KindSpec> = {
  window: { color: "#FFAE57", pool: 4.2, poolK: 0.22, sprite: 0, spriteK: 0, point: 0, mount: 2.6 },
  lamp: { color: LANTERN_HONEY, pool: 6.5, poolK: 0.42, sprite: 0.55, spriteK: 14, point: 26, mount: 4.6 },
  /**
   * P1-13 the Heptastadion's hanging bridge lanterns (layout kind "arch_lamp", world.ts): a `lamp` in every visual and
   * pool respect, named explicitly so the lights system routes ONLY these into the arch pool and the sea's one
   * wbArchMirror reflection (never an elevated outer-port or Acropolis lamp that merely hangs above 18 m).
   */
  arch_lamp: { color: LANTERN_HONEY, pool: 6.5, poolK: 0.42, sprite: 0.55, spriteK: 14, point: 26, mount: 4.6 },
  pierhead: { color: "#FFD9A0", pool: 6.0, poolK: 0.42, sprite: 0.6, spriteK: 16, point: 26, mount: 4.6 },
  harbourlight: { color: "#FF5A3C", pool: 4.0, poolK: 0.35, sprite: 1.0, spriteK: 26, point: 30, mount: 4.0 },
  riding: { color: "#FFF2D6", pool: 0, poolK: 0, sprite: 0.32, spriteK: 18, point: 0, mount: 0 },
  /** The storm signal's red lanterns (readings/storm-cones.ts): a riding light's glow on each hoisted shape, analytical. */
  signal: { color: "#FF4430", pool: 0, poolK: 0, sprite: 0.32, spriteK: 18, point: 0, mount: 0, analytic: true },
  /** The Pharos keeper's vigil lamp (05-P4): a tiny cool pinprick while the fire is banked (PSI unlit), analytical. */
  vigil: { color: "#DCE6F2", pool: 0, poolK: 0, sprite: 0.16, spriteK: 22, point: 0, mount: 0, analytic: true },
  // 08-T9: hinterland hearths (farm doors, the windmill, the hill sanctuary, wayside lamps): warm, small and dim —
  // well under the town's lamps, never promoted to a point light
  hearth: { color: "#FF9A48", pool: 3.2, poolK: 0.16, sprite: 0.34, spriteK: 8, point: 0, mount: 1.8 },
  /** Ceremonial Pharos courtyard braziers (decorative, non-analytic): restrained warm amber pools and tight ember cores
   *  (the courtyard coal's own amber, world/lighthouse-system COURTYARD_COAL: hue ≥ 36°, outside the One Scarlet guard,
   *  never the harbour light's or the storm signal's red). */
  brazier: { color: "#f0b860", pool: 14.0, poolK: 0.30, sprite: 0.16, spriteK: 1.35, point: 18, mount: 2.8 },
  /**
   * P0-14 / VIS-COVE-A1: Wreck Cove's memorial-post, warden's-hut and lifeboat-station lanterns. A quiet warm pool and
   * bead, never a real point light: as `lamp`s the 22 of them took all 16 PointLight slots and blew out the lifeboat
   * station's PBR whitewash 0.6 m away. (The 16 slots stay mounted for the town's lamps; nothing recompiles.)
   */
  cove_lantern: { color: "#FFB36B", pool: 4.5, poolK: 0.18, sprite: 0.28, spriteK: 6, point: 0, mount: 4.6 },
  /**
   * P1-13 the outer-port night constellation (port-monuments.ts: a fixed 4 bronze lychnos lamps on each monument plaza's
   * corners): a warm honey pool and a bead on the outer-port rung (0.18 B), never a real point light (MAX_POINT stays
   * 16 for the town), dimmed by the stale-data fog and never keyed to supply. Atlas retention: they are seen from Atlas
   * pitch, where every decorative pool keeps only OVERVIEW_LAMPS (0.4) of its light (uLampFar), so their pool weight
   * (poolK 1.9 × honey Y 0.589 × 0.4 = 0.45) still lifts the pool centre over both woodblock pool steps (0.36) there;
   * the woodblock pool prints at most the 0.15 B lantern-pool rung, so up close it simply saturates on it (Law 4).
   */
  outer_lantern: { color: LANTERN_HONEY, pool: 5.0, poolK: 1.9, sprite: 0.5, spriteK: 10, point: 0, mount: 2.4, rung: NIGHT_LUMINANCE_LADDER.outerPort },
};
const DEFAULT_KIND = KINDS.lamp;

export interface LightRecord {
  kind: LightKind;
  spec: KindSpec;
  position: THREE.Vector3;
  color: THREE.Color;
  radius: number;
  on: boolean;
  alive: boolean;
  spatialDirty: boolean;
  /** Output scale 0..1 (setIntensity). */
  k: number;
  /** Intensity last baked into the pooled lightmap (NaN until first pool upload). */
  poolK: number;
}

export class LightsStore implements LightsService {
  readonly lights: LightRecord[] = [];
  private readonly free: number[] = [];
  /** Bumped when a pooled light's baked-pool contribution changes: the pool projection re-renders and attributes re-upload. */
  version = 0;
  /** Bumped on non-pooled add/remove/on-off: full attribute re-upload only, no pool repaint. */
  attrVersion = 0;
  /** Bumped on setIntensity only: colour/sprite attribute update, no pool repaint. */
  intensityVersion = 0;
  /** Bumped on setPosition of non-pooled lights only (position attribute re-upload, pools untouched). */
  moveVersion = 0;
  /**
   * A pooled light's fade moved off the level its pool was baked at (an intermediate setIntensity, e.g. the outer ports'
   * quantised fog dim): the lights system calls settlePools() once the fade holds still, re-projecting the pool once.
   */
  poolStale = false;
  /** The lamplighting wave's parameters (the lights system keeps them current). */
  readonly wave: LampWaveParams = { x: 0, z: 0, footY: 0, rMin: 20, rMax: 400, hTop: 92, spread: 0, fromEdge: 0 };

  private isPooled(l: LightRecord): boolean {
    return l.spec.pool > 0 && l.radius > 0;
  }

  rankOf(id: number): number {
    const l = this.lights[id];
    return l && l.alive ? this.rankAt(l.position) : -1;
  }

  rankAt(p: THREE.Vector3Like): number {
    return lampRank(p.x, p.y, p.z, lampJitter(p.x, p.z), this.wave);
  }

  add(kind: LightKind, position: THREE.Vector3Like | [number, number, number], color?: string | THREE.Color, radius?: number): number {
    const spec = KINDS[kind] ?? DEFAULT_KIND;
    const rec: LightRecord = {
      kind, spec,
      position: Array.isArray(position) ? new THREE.Vector3(...position) : new THREE.Vector3(position.x, position.y, position.z),
      color: color instanceof THREE.Color ? color.clone() : new THREE.Color(color ?? spec.color),
      radius: radius ?? spec.pool,
      on: true, alive: true, spatialDirty: true, k: 1, poolK: Number.NaN,
    };
    const id = this.free.length ? this.free.pop()! : this.lights.length;
    this.lights[id] = rec;
    if (this.isPooled(rec)) this.version++; else this.attrVersion++;
    return id;
  }

  setOn(id: number, on: boolean): void {
    const l = this.lights[id];
    if (l && l.alive && l.on !== on) {
      l.on = on;
      if (this.isPooled(l)) this.version++; else this.attrVersion++;
    }
  }

  setIntensity(id: number, k: number): void {
    const l = this.lights[id];
    const v = Math.min(1, Math.max(0, k));
    if (l && l.alive && l.k !== v) {
      l.k = v;
      this.intensityVersion++;
      // Keep intermediate fade frames off the 2048² pool pass, but re-bake once when a pooled light
      // settles at full brightness or dark after being baked at a different intensity (e.g. HoverLantern
      // added at k=0 that fades to 1); any other level re-bakes once it holds still (settlePools).
      if (this.isPooled(l) && Number.isFinite(l.poolK)) {
        if ((v === 1 && l.poolK < 1) || (v === 0 && l.poolK > 0)) this.version++;
        else if (v !== l.poolK) this.poolStale = true;
      }
    }
  }

  /** Re-bakes the pools (version bump) if a pooled light still sits off its baked level; true when it did. */
  settlePools(): boolean {
    if (!this.poolStale) return false;
    this.poolStale = false;
    if (!this.lights.some((l) => l.alive && this.isPooled(l) && Number.isFinite(l.poolK) && l.k !== l.poolK)) return false;
    this.version++;
    return true;
  }

  remove(id: number): void {
    const l = this.lights[id];
    if (!l || !l.alive) return;
    l.alive = false; l.on = false;
    this.free.push(id);
    if (this.isPooled(l)) this.version++; else this.attrVersion++;
  }

  setPosition(id: number, p: THREE.Vector3Like | [number, number, number]): void {
    const l = this.lights[id];
    if (!l || !l.alive) return;
    const x = Array.isArray(p) ? p[0] : p.x, y = Array.isArray(p) ? p[1] : p.y, z = Array.isArray(p) ? p[2] : p.z;
    if (l.position.x === x && l.position.y === y && l.position.z === z) return;
    l.position.set(x, y, z);
    l.spatialDirty = true;
    if (this.isPooled(l)) this.version++; else this.moveVersion++;
  }
}

/** The shared 'lights' service (created on first use). */
export function getLightsStore(ctx: EngineContext): LightsStore {
  let s = ctx.services.get("lights");
  if (!s) { s = new LightsStore(); ctx.services.set("lights", s); }
  return s;
}
