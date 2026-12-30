/**
 * The night glints: which lamps throw a broken ink reflection on the sea, how far each reaches and how bright it may
 * print. LightsSystem owns one NightGlints and picks once a frame.
 */
import * as THREE from "three";
import type { QualityTier } from "../engine/quality";
import type { EngineContext } from "../engine/types";
import type { OceanService } from "../ocean/ocean-system";
import { WB_FINISHED_BEACON, woodblockGlobals } from "../world/shaders/woodblock";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { GLINT_CANDIDATE_STRIDE, MAX_NIGHT_GLINTS, type DynPool } from "./dyn-pool";
import { lampGlow } from "./lamp-wave";
import type { LightRecord, LightsStore } from "./lights-service";

interface NightGlintKindSpec { prom: number; reach: number; gain: number }
/** P1-14 (v3 only, glintReachFor): every decorative lamp's night glint reaches at least this far over the water (m). */
export const GLINT_REACH_M = 85;
const GLINT_SPECS: Record<string, NightGlintKindSpec> = {
  harbourlight: { prom: 2.6, reach: 110, gain: 1.65 },
  pierhead: { prom: 2.2, reach: 90, gain: 1.35 },
  brazier: { prom: 2.1, reach: 95, gain: 1.25 },
  lamp: { prom: 1.3, reach: GLINT_REACH_M, gain: 0.95 },
  arch_lamp: { prom: 1.3, reach: GLINT_REACH_M, gain: 0.95 },   // v2 only: v3 hands them to wbArchMirror
  outer_lantern: { prom: 1.6, reach: GLINT_REACH_M, gain: 0.95 },
  signal: { prom: 1.4, reach: 60, gain: 1.05 },
};
const DEFAULT_GLINT_SPEC: NightGlintKindSpec = { prom: 1.0, reach: GLINT_REACH_M, gain: 0.78 };
const glintSpecFor = (kind: string): NightGlintKindSpec => GLINT_SPECS[kind] ?? DEFAULT_GLINT_SPEC;
/** The legacy (v2) glint reaches the P1-14 GLINT_REACH_M floor replaced on v3 only: lamps 65 m, any other kind 52 m. */
export const LEGACY_GLINT_REACH = { lamp: 65, other: 52 } as const;

/** A kind's night-glint reach (m): v3 keeps every decorative lamp at >= GLINT_REACH_M, v2 its legacy reach. */
export function glintReachFor(kind: string, version: number | undefined): number {
  const { reach } = glintSpecFor(kind);
  if (version === 3 || reach !== GLINT_REACH_M) return reach;
  return kind === "lamp" || kind === "arch_lamp" ? LEGACY_GLINT_REACH.lamp : LEGACY_GLINT_REACH.other;
}

/**
 * P1-14 Atlas glint reservation: once the camera climbs past `atlasMix` (Atlas Night), `high` / `medium` of the tier's
 * 16 / 8 night glint slots are held for the outer ports' lamps (an outer lantern, or any lamp `outerM` m or more from
 * the Pharos: the chain-harbour pierheads), so the outer coves are never starved by the Heart's lamps. Slots the outer
 * lamps do not fill return to the general pick.
 */
export const GLINT_ATLAS_RESERVE = { atlasMix: 0.35, high: 4, medium: 2, outerM: 340 } as const;

/**
 * The v3 sea's woodblock night-glint fold (ocean/shaders/surface.ts mirrors it): the summed glint light L prints as
 * min(L / (1 + L), ceiling) × (0.015 + 0.2 × ribbon) × window glow, scene-linear (× the exposure on screen).
 */
export const OCEAN_GLINT_FOLD = { ceiling: 0.55, gain: 0.215 } as const;

/**
 * P1-14: the largest luminance a glint's colour may carry so its finished reflection stays on the water-reflection rung
 * (<= 0.18 B) through the sea's fold at this exposure (Infinity when the fold's own ceiling already holds it). The fold is
 * concave, so a capped luminance bounds every channel mix (Jensen).
 */
export function glintLumaCap(exposure: number, beacon: number = WB_FINISHED_BEACON): number {
  const f = NIGHT_LUMINANCE_LADDER.waterReflection * beacon / (OCEAN_GLINT_FOLD.gain * Math.max(exposure, 1e-3));
  return f >= OCEAN_GLINT_FOLD.ceiling ? Infinity : f / (1 - f);
}

/**
 * v3: the Heptastadion's hanging arch lamps, named explicitly (layout kind "arch_lamp", P1-13; the old `lamp` above
 * 18 m heuristic also caught elevated outer-port and Acropolis lamps). Their single water reflection is the sea's
 * wbArchMirror, so they throw no night glint, no pillar and no pool into the shared (sea-sampled) pool texture: their
 * pools bake into the woodblock surfaces' own arch pool instead (coffers and deck keep their warm light).
 */
export function isArchLamp(version: number | undefined, kind: string): boolean {
  return version === 3 && kind === "arch_lamp";
}

/** The frame's night-glint pick: the tier's slots, their scratch and the vectors the sea reads. */
export class NightGlints {
  private store!: LightsStore;
  private dynPool!: DynPool;
  private version: number | undefined;
  private budget = MAX_NIGHT_GLINTS;
  /** P1-14: glint slots held for the outer ports at Atlas altitude (GLINT_ATLAS_RESERVE by tier). */
  private reserve: number = GLINT_ATLAS_RESERVE.high;
  private readonly score = new Float64Array(MAX_NIGHT_GLINTS);
  private readonly idx = new Int32Array(MAX_NIGHT_GLINTS);
  private readonly pos = Array.from({ length: MAX_NIGHT_GLINTS }, () => new THREE.Vector4());
  private readonly col = Array.from({ length: MAX_NIGHT_GLINTS }, () => new THREE.Vector4());

  /** `overWater`: does store light `i` stand near open water (always true without a ground field)? */
  constructor(private readonly overWater: (i: number) => boolean) {}

  bind(store: LightsStore, dynPool: DynPool, version: number | undefined): void {
    this.store = store;
    this.dynPool = dynPool;
    this.version = version;
  }

  setTier(tier: QualityTier): void {
    this.budget = tier === "high" ? 16 : tier === "medium" ? 8 : 0;
    this.reserve = tier === "high" ? GLINT_ATLAS_RESERVE.high : tier === "medium" ? GLINT_ATLAS_RESERVE.medium : 0;
  }

  /** Publish no glints. */
  clear(ocean: OceanService | undefined): void {
    ocean?.bindNightGlints?.(this.pos, this.col, 0);
  }

  /**
   * Select up to `budget` (16 High / 8 Med / none on Low) prominent waterfront, pierhead, brazier and riding lights
   * near open water for broken ink reflections in the ocean shader. P1-14: past GLINT_ATLAS_RESERVE.atlasMix, the first
   * `reserve` slots (4 High / 2 Med) go to the outer ports' lamps; (v3) every glint reaches >= GLINT_REACH_M and
   * carries at most glintLumaCap() luminance, so its finished reflection stays on the 0.18 B water rung.
   * Strictly allocation-free.
   */
  pick(ctx: EngineContext, g: number, farScale: number, ocean: OceanService | undefined): void {
    const dynCount = this.dynPool.glintCount;
    const dynData = this.dynPool.glintData;
    const want = Math.min(this.budget, MAX_NIGHT_GLINTS);
    if (!ocean?.bindNightGlints || g <= 0.02 || want <= 0) {
      this.dynPool.clearGlints();
      this.clear(ocean);
      return;
    }
    const focus = ctx.rig.target;
    const camPos = ctx.camera.position;
    const L = this.store.lights;
    const w = this.store.wave;
    const bestI = this.idx;
    // P1-14: the outer ports' reserved slots first ([0, nOuter)), then the general pick ([nOuter, want))
    const reserve = woodblockGlobals.uAtlasMix.value > GLINT_ATLAS_RESERVE.atlasMix ? Math.min(want, this.reserve) : 0;
    let nOuter = 0;
    if (reserve > 0) {
      for (let i = 0; i < L.length; i++) {
        if (!this.isOuter(L[i])) continue;
        const score = this.scoreOf(i, g, focus, camPos);
        if (score >= 0) nOuter = this.insert(score, i, 0, nOuter, reserve);
      }
    }
    let n = 0;
    const room = want - nOuter;
    for (let i = 0; i < L.length; i++) {
      if (nOuter > 0 && this.isOuter(L[i]) && this.reserved(i, nOuter)) continue;
      const score = this.scoreOf(i, g, focus, camPos);
      if (score >= 0) n = this.insert(score, i, nOuter, n, room);
    }
    for (let ci = 0; ci < dynCount; ci++) {
      const o = ci * GLINT_CANDIDATE_STRIDE;
      const gx = dynData[o], gy = dynData[o + 1], gz = dynData[o + 2];
      const gr = dynData[o + 4], gg = dynData[o + 5], gb = dynData[o + 6], prom = dynData[o + 7];
      const lum = gr * 0.2126 + gg * 0.7152 + gb * 0.0722;
      if (gy <= 0.1 || gy > 45 || lum <= 0.01) continue;
      const dfx = gx - focus.x, dfy = gy - focus.y, dfz = gz - focus.z;
      const dcx = gx - camPos.x, dcy = gy - camPos.y, dcz = gz - camPos.z;
      const d2 = (dfx * dfx + dfy * dfy + dfz * dfz) * 0.75 + (dcx * dcx + dcy * dcy + dcz * dcz) * 0.25;
      const score = (d2 + 100) / (prom * prom * (0.3 + 0.7 * Math.min(1.5, lum)));
      n = this.insert(score, -(ci + 1), nOuter, n, room);
    }
    n += nOuter;
    // v3: the reflection rung (0.18 B) through the sea's fold at today's exposure
    const lumCap = this.version === 3 ? glintLumaCap(woodblockGlobals.uWbExposure.value, woodblockGlobals.uWbLadderRef.value) : Infinity;
    for (let k = 0; k < n; k++) {
      const idx = bestI[k];
      if (idx < 0) {
        const o = (-idx - 1) * GLINT_CANDIDATE_STRIDE;
        this.pos[k].set(dynData[o], dynData[o + 1], dynData[o + 2], this.version === 3 ? Math.max(dynData[o + 3], GLINT_REACH_M) : dynData[o + 3]);
        this.col[k].set(dynData[o + 4], dynData[o + 5], dynData[o + 6], dynData[o + 7]);
      } else {
        const l = L[idx];
        const { prom, gain } = glintSpecFor(l.kind);
        const reach = glintReachFor(l.kind, this.version);
        const rawGlow = l.spec.analytic ? g : lampGlow(g, this.store.rankAt(l.position), w.spread);
        const glow = THREE.MathUtils.smoothstep(rawGlow, 0.02, 0.55) * l.k;
        const scale = glow * gain * (l.spec.analytic ? 1 : farScale);
        this.pos[k].set(l.position.x, l.position.y, l.position.z, reach);
        this.col[k].set(l.color.r * scale, l.color.g * scale, l.color.b * scale, prom);
      }
      const c = this.col[k];
      const lum = c.x * 0.2126 + c.y * 0.7152 + c.z * 0.0722;
      if (lum > lumCap) { const s = lumCap / lum; c.x *= s; c.y *= s; c.z *= s; }
    }
    this.dynPool.clearGlints();
    ocean.bindNightGlints(this.pos, this.col, n);
  }

  /** P1-14: an outer port's lamp for the Atlas reservation (an outer lantern, or a lamp far out from the Pharos). */
  private isOuter(l: LightRecord): boolean {
    if (l.kind === "outer_lantern") return true;
    const w = this.store.wave;
    return Math.hypot(l.position.x - w.x, l.position.z - w.z) >= GLINT_ATLAS_RESERVE.outerM;
  }

  private reserved(i: number, nOuter: number): boolean {
    for (let k = 0; k < nOuter; k++) if (this.idx[k] === i) return true;
    return false;
  }

  /** A store light's glint score (lower = more prominent), or -1 when it throws no night glint. */
  private scoreOf(i: number, g: number, focus: THREE.Vector3, camPos: THREE.Vector3): number {
    const l = this.store.lights[i];
    if (!l.alive || !l.on || l.k <= 0.01) return -1;
    const kind = l.kind;
    if (kind === "window" || kind === "hearth") return -1;
    if (l.position.y <= 0.2 || l.position.y > 45) return -1;
    // v3: the arch lamps' one water reflection is the sea's wbArchMirror (no second grid of glint ovals under it)
    if (isArchLamp(this.version, kind)) return -1;
    if (kind !== "brazier" && kind !== "harbourlight" && kind !== "pierhead" && !this.overWater(i)) return -1;
    const rawGlow = l.spec.analytic ? g : lampGlow(g, this.store.rankAt(l.position), this.store.wave.spread);
    const glow = THREE.MathUtils.smoothstep(rawGlow, 0.02, 0.55) * l.k;
    if (glow <= 0.01) return -1;
    const { prom } = glintSpecFor(kind);
    const d2 = l.position.distanceToSquared(focus) * 0.75 + l.position.distanceToSquared(camPos) * 0.25;
    return (d2 + 100) / (prom * prom * (0.3 + 0.7 * glow));
  }

  /** Insert (score, idx) into the ascending top-`cap` list held at [base, base + n) of the glint arrays; returns n. */
  private insert(score: number, idx: number, base: number, n: number, cap: number): number {
    const S = this.score, I = this.idx;
    if (cap <= 0 || (n === cap && score >= S[base + n - 1])) return n;
    let j = n < cap ? n++ : n - 1;
    while (j > 0 && S[base + j - 1] > score) { S[base + j] = S[base + j - 1]; I[base + j] = I[base + j - 1]; j--; }
    S[base + j] = score; I[base + j] = idx;
    return n;
  }
}
