import * as THREE from "three";
import type { WorldUniforms } from "../engine/uniforms";
import type { LoadedPlot } from "./assemble";
import { toWorld } from "./assemble";
import { woodblockSolid } from "../world/materials";
import { capUnderLight, civicFireLuma, Embers, Flames, glowMaterial, Smoke, woodblockCivicFireActive, woodblockGlowLevel, type CivicFxOptions } from "./fx";
import { INK_RIBBON_UNDER } from "../beam/shaders/ink-ribbon";

/**
 * THE BURN (D19): coins go down the chute into the great fire bowl; the kiln smokes. Fire size, embers, the
 * coin rate and the plume scale with `level` (civic flows: burn activity, swollen when the 24 h net is
 * negative). When the Burn dominates its plume turns dark and climbs; banked (stale / no reading) the bowl
 * falls to a red bed of embers, no coins, no smoke.
 *
 * v3 woodblock press: the composited fire (coal bed, flame cards, sparks) prints on the Law 4 civic-fire rung
 * (civicFireLuma, <= CIVIC_FIRE_CAP finished linear Y) with the live flow and the flicker still breathing in it. P2-10:
 * the coal bed is honey coal (#f0b860) over a cooler amber grate (#c9933f), breathing on its own slow ember pulse
 * (BURN_COAL_PULSE: < 0.25 Hz, never above 0.8 of the fire's level) while the hono tongues carry the quick flicker;
 * P2-09: the plume is the shared ink ribbon, still turned into the lee off the Customs House stairs (P0-09).
 */

const COINS = 10;
const BURN_GLOW = "#FF6A22";
/** v3 woodblock press honey coal bed & bowl-light amber (#f0b860, H 36.7°: outside the One Scarlet and the warm-hue guard). */
export const BURN_GLOW_WB = "#f0b860";
/** v3 the grate's cooler coals round the bed (#c9933f, H 36.5°): the bed cools outward. */
export const BURN_GRATE_WB = "#c9933f";
/** v3 the coal bed's slow ember pulse: frequency (Hz, under 0.25) and depth (the bed dips at most this share). */
export const BURN_COAL_PULSE = { hz: 0.16, depth: 0.1 } as const;
/** v3 the coal bed's share of the fire's level (a step under the flame cores). */
const COAL_SHARE = 0.8;

/**
 * The lee side for the Burn's plume: the horizontal seaward direction (south-southwest toward the open water of the
 * Red Passage at default yaw = 0) that carries smoke away from the Customs House stairs, Mint, Shipyard and Pharos.
 */
export function plumeLee(burn: readonly [number, number], pharos: readonly [number, number], yawRad: number): [number, number] {
  const rx = Math.cos(yawRad), rz = -Math.sin(yawRad);
  const sx = Math.sin(yawRad), sz = Math.cos(yawRad);
  const side = Math.sign((burn[0] - pharos[0]) * rx + (burn[1] - pharos[1]) * rz) || 1;
  // Bias seaward (+camera-toward) and gently away from the Acropolis slope (-0.5 * side * camera-right).
  const x = sx * 0.866 - rx * side * 0.5;
  const z = sz * 0.866 - rz * side * 0.5;
  const l = Math.hypot(x, z) || 1;
  return [x / l, z / l];
}

/** The wind the plume follows: the real wind, turned toward the lee when it would carry smoke toward the Pharos. */
export function plumeWind(windTo: readonly [number, number], wind: number, lee: readonly [number, number] | null): { to: [number, number]; k: number } {
  if (!lee) return { to: [windTo[0], windTo[1]], k: wind };
  const d = windTo[0] * lee[0] + windTo[1] * lee[1];
  let x = windTo[0], z = windTo[1];
  if (d < 0.6) { const k = (0.6 - d) * 2.2; x += lee[0] * k; z += lee[1] * k; }
  const l = Math.hypot(x, z) || 1;
  // a lean, always: a burn plume standing straight up still crosses the tower behind it
  return { to: [x / l, z / l], k: Math.max(wind, 0.55) };
}

/**
 * The Burn plume's sculpted shape at work level `s` (0..1.4) and Burn dominance `dom` (0..1): rise, girth and drift (m).
 * v3 remediation: a slimmer crown and a shorter downwind run under a taller climb, so the plume (turned seaward, toward
 * the camera, by plumeWind) stays a rising tapered wisp instead of laying over flat toward the eye and folding into a fan.
 */
export function burnPlumeShape(s: number, dom: number): { rise: number; size0: number; size1: number; drift: number } {
  return { rise: 30 + 20 * s + 14 * dom, size0: 2.6 + 1.0 * dom, size1: 6.0 + 3.5 * s + 2.5 * dom, drift: 15 + 9 * s };
}

export class BurnFurnace {
  readonly group = new THREE.Group();
  readonly flames: Flames;
  readonly embers: Embers;
  readonly smoke: Smoke;
  readonly glow: THREE.IUniform<number> = { value: 0.5 };
  /** The bowl's world position (for the light). */
  readonly bowl: THREE.Vector3;
  private readonly core: THREE.Object3D | null;
  private readonly coreScale = new THREE.Vector3(1, 1, 1);
  private readonly glowMat: THREE.Material;
  /** v3: the grate's cooler coals (the same level, the same program as the bed); null on v2. */
  private readonly grateMat: THREE.Material | null = null;
  private readonly coins: THREE.InstancedMesh;
  private readonly chute: [THREE.Vector3, THREE.Vector3];
  private readonly coinT = new Float32Array(COINS).fill(-1);
  private level = 0;
  private primed = false;
  private dom = 0;
  private spawn = 0;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly under = new THREE.Color();
  private readonly e = new THREE.Euler();
  private t = 0;
  /** v3: the Law 4 civic-fire programs and caps. */
  readonly woodblock: boolean;

  constructor(p: LoadedPlot, noise: THREE.Texture, opts: CivicFxOptions = { woodblock: woodblockCivicFireActive() }) {
    this.woodblock = opts.woodblock === true;
    const fx = { woodblock: this.woodblock };
    const { root, nodes, spec } = p;
    const at = (name: string, dy = 0) => {
      const n = spec.nodes.find((x) => x.name === name);
      return n ? toWorld(root, [n.origin[0], n.origin[1] + dy, n.origin[2]]) : null;
    };
    this.bowl = at("fire_core") ?? toWorld(root, [0, 5, 0]);
    this.glowMat = glowMaterial(this.glow, this.woodblock ? BURN_GLOW_WB : BURN_GLOW, "#3A1A10", this.woodblock);
    if (this.woodblock) this.grateMat = glowMaterial(this.glow, BURN_GRATE_WB, "#3A1A10", true);
    this.core = nodes.get("fire_core") ?? null;
    if (this.core) this.coreScale.copy(this.core.scale);
    for (const name of ["fire_core", "grate_glow"]) {
      const m = nodes.get(name) as THREE.Mesh | undefined;
      if (m?.isMesh) { m.material = name === "grate_glow" && this.grateMat ? this.grateMat : this.glowMat; m.castShadow = false; }
    }
    // the flames stand in the bowl, the embers fly from its lip
    this.flames = new Flames(this.bowl.clone().add(new THREE.Vector3(0, 0.6, 0)), noise, 15, 53, fx);
    this.flames.mesh.name = "burn-flames";
    this.embers = new Embers(at("fire_emitter") ?? this.bowl, 140, 61, fx);
    this.embers.points.name = "burn-embers";
    this.smoke = new Smoke([at("smoke_emitter", 0.5) ?? this.bowl.clone().setY(this.bowl.y + 18)], 34, noise, 83, { ...fx, strands: 2, grain: 2.4, edgeInk: 0.3 });
    this.smoke.mesh.name = "burn-smoke";

    // coins down the chute: little gold discs
    const disc = new THREE.CylinderGeometry(0.32, 0.32, 0.07, 10);
    const gold = new THREE.MeshStandardMaterial({ color: new THREE.Color("#E3B04A"), metalness: 0.85, roughness: 0.3, emissive: new THREE.Color("#7A4A10"), emissiveIntensity: 0.4 });
    gold.name = "hb_civic_coin";
    // Decision #5: the coins are solids (MRT on the v3 press); the fire, embers, smoke and glow stay Pass-B overlays
    woodblockSolid(gold, "hb_civic_coin");
    this.coins = new THREE.InstancedMesh(disc, gold, COINS);
    this.coins.name = "burn-coins";
    this.coins.frustumCulled = false;
    for (let i = 0; i < COINS; i++) this.coins.setMatrixAt(i, this.zero);
    const a = at("coin_chute"), b = at("coin_chute_end");
    this.chute = [a ?? this.bowl.clone(), b ?? this.bowl.clone()];
    this.group.name = "burn-fx";
    this.group.add(this.flames.mesh, this.embers.points, this.smoke.mesh, this.coins);
  }

  /**
   * @param level 0..~1.4 burn work level (0 = banked)
   * @param dominance -1 (the Burn dominates) … +1
   */
  update(dt: number, level: number, dominance: number, banked: boolean, moving: boolean, windTo: readonly [number, number], wind: number,
    u: WorldUniforms, camera: THREE.PerspectiveCamera, viewportH: number, lee: readonly [number, number] | null = null): void {
    const k = this.primed ? 1 - Math.exp(-dt / 2.5) : 1;
    this.level += (level - this.level) * k;
    this.dom += (dominance - this.dom) * k;
    this.primed ||= level > 0 || banked;
    const L = this.level, night = u.uNight.value;
    const burnDom = Math.max(0, -this.dom);
    if (moving) this.t += dt;
    const t = this.t;
    const fl = moving ? 1 + 0.1 * Math.sin(t * 8.3) + 0.06 * Math.sin(t * 14.1 + 0.7) : 1;

    // the fire: banked = a low red bed
    const fire = banked ? 0.12 : 0.3 + 0.75 * Math.min(1.4, L);
    this.flames.update(dt, fire, 1.9 + 1.5 * Math.min(1.4, L), night, moving);
    this.embers.update(dt, banked ? 0.08 : 0.25 + 0.8 * Math.min(1.4, L), 1.3 + 0.8 * L, 9 + 14 * L, windTo, wind, camera, viewportH, night, moving);
    this.glow.value = (banked ? 0.35 : 0.8 + 2.2 * Math.min(1.4, L)) * (0.7 + 1.1 * night) * fl;
    // v3 Law 4: one finished-Y peak for the whole fire, breathing with the flow and the flicker; the coal bed sits a
    // step under the flame cores and the sparks a touch under them (every layer bounded-blends under the cap)
    const fireY = this.woodblock ? civicFireLuma(Math.min(1.4, L) / 1.4, (fl - 1) / 0.16, banked) : 0;
    if (this.woodblock) {
      this.flames.u.uCap.value = fireY;
      this.embers.u.uCap.value = 0.94 * fireY;
      // the coal bed breathes on its own slow pulse (the flames carry the quick flicker), a step under the flame cores
      const pulse = 1 - BURN_COAL_PULSE.depth * (0.5 + 0.5 * Math.sin(t * 2 * Math.PI * BURN_COAL_PULSE.hz));
      this.glow.value = woodblockGlowLevel(BURN_GLOW_WB, COAL_SHARE * civicFireLuma(Math.min(1.4, L) / 1.4, 0, banked) * pulse);
    }
    if (this.core) {
      // the modelled flame is only the glowing bed under the live flames (the cards carry the fire itself)
      const sy = banked ? 0.12 : 0.18 + 0.12 * Math.min(1.4, L);
      this.core.scale.set(this.coreScale.x, this.coreScale.y * sy * fl, this.coreScale.z);
    }

    // the plume: airy translucent incense-silver mist by day/golden, richly fire-underlit at dusk/night
    const s = Math.min(1.4, L);
    const pw = plumeWind(windTo, wind, lee);
    const duskNight = THREE.MathUtils.smoothstep(night, 0.22, 0.88);
    this.smoke.update(dt, {
      rate: 0.055 + 0.075 * s, ...burnPlumeShape(s, burnDom),
      bend: lee ? 0.12 : 0,
      opacity: banked ? 0 : (0.26 + 0.31 * Math.min(1, s) + 0.14 * burnDom) * (1 - 0.16 * night), darkness: 0.24 + 0.56 * burnDom,
      under: this.underLight((this.woodblock ? this.under.set(INK_RIBBON_UNDER) : this.under.setRGB(1.0, 0.44, 0.13)).multiplyScalar((0.02 + 0.78 * duskNight) * fl * Math.min(1.15, s)), fireY),
    }, pw.to, pw.k, u, moving);

    // coins: one every 1/rate s while the burn works
    const rate = banked ? 0 : 0.3 + 2.4 * Math.min(1.3, L);
    if (moving && rate > 0) {
      this.spawn += dt * rate;
      while (this.spawn >= 1) {
        this.spawn -= 1;
        const free = this.coinT.findIndex((x) => x < 0);
        if (free >= 0) this.coinT[free] = 0;
      }
    }
    if (!moving || dt === 0) return;
    let changed = false;
    const [a, b] = this.chute;
    for (let i = 0; i < COINS; i++) {
      let ct = this.coinT[i];
      if (ct < 0) continue;
      changed = true;
      ct = this.coinT[i] = ct + dt;
      // 1.6 s down the trough, then a 0.5 s fall into the bowl
      if (ct < 1.6) this.v.copy(a).lerp(b, ct / 1.6).setY(a.y + (b.y - a.y) * (ct / 1.6) + 0.12);
      else if (ct < 2.1) { const f = (ct - 1.6) / 0.5; this.v.copy(b).lerp(this.bowl, f); this.v.y = b.y + (this.bowl.y + 0.8 - b.y) * f * f; }
      else { this.coinT[i] = -1; this.coins.setMatrixAt(i, this.zero); continue; }
      this.q.setFromEuler(this.e.set(ct * 9, ct * 3, 0));
      this.coins.setMatrixAt(i, this.m4.compose(this.v, this.q, this.s.set(1, 1, 1)));
    }
    if (changed) this.coins.instanceMatrix.needsUpdate = true;
  }

  /** v3: the firelight in the smoke's belly stays well under the fire itself (Law 4). */
  private underLight(c: THREE.Color, fireY: number): THREE.Color { return this.woodblock ? capUnderLight(c, 0.35 * fireY) : c; }

  dispose(): void {
    this.flames.dispose(); this.embers.dispose(); this.smoke.dispose(); this.glowMat.dispose(); this.grateMat?.dispose();
    this.coins.dispose();
    this.coins.geometry.dispose(); (this.coins.material as THREE.Material).dispose();
  }
}
