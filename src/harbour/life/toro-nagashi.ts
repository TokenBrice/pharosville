import * as THREE from "three";
import { anniversaryToday, monthRemembranceToday, yearsSince } from "../model/anniversary";
import { TORO_MAX, TORO_PER_COIN, TORO_PIGMENTS, TORO_PREVIEW, type ToroSite } from "../fleet/toro-nagashi";
import { woodblockSolid } from "../world/materials";

/**
 * TŌRŌ-NAGASHI, COMPLETE (P2-B): what Wreck Cove floats today, read only from the wrecks' recorded death dates.
 *   exact-date anniversaries   lit tōrō (fleet/toro-nagashi.ts ToroNagashi), TORO_PER_COIN a coin, grouped by the date
 *                              they died (coins lost the same day share a group), each coin once however often it is
 *                              listed, capped at TORO_MAX
 *   month / year-only wrecks   UNPRINTED washi strips (WashiStrips), one per coin remembered this month: plain paper,
 *                              never lit: a lit lantern would claim an exact day the record does not hold
 * Nothing is drawn for a wreck whose date reads neither way, and nothing is ever invented: no record, no float.
 */

export interface ToroGroup {
  /** the shared death date, YYYY-MM-DD */
  date: string;
  /** whole years since */
  years: number | null;
  coins: Array<{ id: string; symbol: string }>;
}

export interface ToroPlan {
  /** exact-date anniversaries, grouped by death date (oldest first) */
  groups: ToroGroup[];
  /** lit tōrō to float: TORO_PER_COIN per coin, capped (dev preview: at least TORO_PREVIEW) */
  lanterns: number;
  /** month / year-only wrecks remembered this month: one washi strip each (capped at WASHI_MAX) */
  washi: Array<{ id: string; symbol: string; years: number | null }>;
}

/** At most this many washi strips adrift at once. */
export const WASHI_MAX = 8;

/** Today's plan from the dead (any order; duplicates by id count once). */
export function toroPlan(dead: ReadonlyArray<{ id: string; symbol: string; deathDate: string }>, today: Date, preview = false): ToroPlan {
  const seen = new Set<string>();
  const byDate = new Map<string, ToroGroup>();
  const washi: ToroPlan["washi"] = [];
  for (const d of dead) {
    if (seen.has(d.id)) continue;
    if (anniversaryToday(d.deathDate, today)) {
      seen.add(d.id);
      const g = byDate.get(d.deathDate) ?? { date: d.deathDate, years: yearsSince(d.deathDate, today), coins: [] };
      g.coins.push({ id: d.id, symbol: d.symbol });
      byDate.set(d.deathDate, g);
    } else if (monthRemembranceToday(d.deathDate, today)) {
      seen.add(d.id);
      washi.push({ id: d.id, symbol: d.symbol, years: yearsSince(d.deathDate, today) });
    }
  }
  const groups = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const g of groups) g.coins.sort((a, b) => a.symbol.localeCompare(b.symbol));
  washi.sort((a, b) => a.symbol.localeCompare(b.symbol));
  const coins = groups.reduce((n, g) => n + g.coins.length, 0);
  return { groups, lanterns: Math.min(TORO_MAX, Math.max(coins * TORO_PER_COIN, preview ? TORO_PREVIEW : 0)), washi: washi.slice(0, WASHI_MAX) };
}

/** A washi strip's drift speed (m/s) down the cove's current: a touch slower than the lanterns. */
export const WASHI_DRIFT = 0.28;
/** Strip size (m): long and narrow, laid flat on the water. */
export const WASHI_SIZE: readonly [number, number] = [0.32, 1.5];

const hash = (i: number) => { const s = Math.sin(i * 91.17 + 7.3) * 43758.5453; return s - Math.floor(s); };

/** Strip i of n at clock t: (x, z, fade 0..1, yaw), drifting in lanes between the lanterns' (never a lantern's lane). */
export function washiAt(site: ToroSite, i: number, n: number, t: number, out: [number, number, number, number] = [0, 0, 0, 0]): [number, number, number, number] {
  const len = 2 * site.rz, j = hash(i);
  // lanes offset half a lane from the lanterns', so a strip never sails into a lit tōrō's line
  const lane = n > 1 ? ((i + 0.5) / n) * 2 - 1 : 0.5;
  const s = (((j * len + WASHI_DRIFT * t) % len) + len) % len, u = s / len;
  const x = site.x + site.rx * 0.85 * lane + 0.25 * Math.sin(0.07 * t + 6.28 * j), z = site.z + site.rz - s;
  const fade = Math.max(0, Math.min(1, u / 0.1, (1 - u) / 0.15));
  out[0] = x; out[1] = z; out[2] = fade; out[3] = 0.4 * Math.sin(0.04 * t + 5 * j) + j * 6.28;
  return out;
}

/** The unprinted washi strips: one instanced, lit (never glowing) paper draw on the cove's water. */
export class WashiStrips {
  readonly mesh: THREE.InstancedMesh;
  count = 0;
  /** the drift clock (s): holds under reduced motion */
  clock = 0;
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly e = new THREE.Euler();
  private readonly at: [number, number, number, number] = [0, 0, 0, 0];

  constructor(readonly site: ToroSite) {
    const g = new THREE.PlaneGeometry(WASHI_SIZE[0], WASHI_SIZE[1]);
    g.rotateX(-Math.PI / 2);
    // plain kinari paper, shaded like any solid (no emissive, no print): it catches the light, it never makes any
    const mat = woodblockSolid(new THREE.MeshStandardMaterial({ color: TORO_PIGMENTS.washi, roughness: 0.95, side: THREE.DoubleSide }), "toro-washi");
    this.mesh = new THREE.InstancedMesh(g, mat, WASHI_MAX);
    this.mesh.name = "cove-washi-strips";
    this.mesh.count = 0;
    this.mesh.castShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  setCount(n: number): void {
    this.count = Math.max(0, Math.min(WASHI_MAX, Math.floor(n)));
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
  }

  /** @param sea the water's height at (x, z), or the site's sea level */
  update(dt: number, moving: boolean, sea?: (x: number, z: number) => number): void {
    if (!this.count) return;
    if (moving && dt > 0) this.clock += dt;
    for (let i = 0; i < this.count; i++) {
      const [x, z, fade, yaw] = washiAt(this.site, i, this.count, this.clock, this.at);
      this.p.set(x, (sea ? sea(x, z) : this.site.y) + 0.03, z);
      this.q.setFromEuler(this.e.set(0, yaw, 0));
      this.s.setScalar(fade);
      this.mesh.setMatrixAt(i, this.m.compose(this.p, this.q, this.s));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
