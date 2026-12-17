import * as THREE from "three";
import type { WorldUniforms } from "../engine/uniforms";
import type { LoadedPlot } from "./assemble";
import { pieceCentres, toWorld } from "./assemble";
import { capUnderLight, civicFireLuma, Glints, glowMaterial, Smoke, woodblockCivicFireActive, woodblockGlowLevel, type CivicFxOptions } from "./fx";
import { INK_RIBBON_UNDER } from "../beam/shaders/ink-ribbon";
import type { WorkerSlot } from "./workers";

/**
 * THE MINT (D19). Everything that moves scales with `level` (civic flows: mint activity, swollen when the
 * 24 h net is positive):
 *   chimneys  smoke rate + density (coal smoke, darker than the town's wood smoke)
 *   furnaces  the glow of the mouths and coal beds, flickering
 *   presses   the stamping tempo (6 … 60 strikes a minute), each strike a gold glint on the die
 *   wheel     the waterwheel's speed
 *   workers   how many hands bustle round the yard loop
 * Banked (stale / no reading): the furnaces fall to embers, the presses and the wheel stop, the chimneys go quiet.
 *
 * v3 woodblock press: the furnace glow and the struck-coin glints print on the Law 4 civic-fire rung (civicFireLuma,
 * <= CIVIC_FIRE_CAP finished linear Y), still breathing with the live flow and the flicker. P2-09: each kiln flue
 * breathes one slim ink-ribbon stroke (the Pharos plume's program), paler with a light dry-brush edge and no karakusa.
 */

const PRESS_DROP = 0.3, PRESS_TURN = 0.7;
const MINT_GLOW = "#FF7A2A";
/** v3 woodblock press forge-gold furnace & light amber (hue ~38°, safely outside ALARM_SCARLET_BAND). */
export const MINT_GLOW_WB = "#EBB048";
export const MINT_WORKERS = 12;
/** v3 the Mint flues' metres per carved lobe (was 1.3: ~47 lobes packed a 28-segment stroke into a ladder). */
export const MINT_SMOKE_GRAIN = 3.5;

interface Press { node: THREE.Object3D; base: THREE.Vector3; phase: number; glint: number; last: number }

export class MintWorks {
  readonly smoke: Smoke;
  readonly glints: Glints;
  readonly glow: THREE.IUniform<number> = { value: 0.5 };
  readonly group = new THREE.Group();
  /** World positions of the furnace mouths (for lights). */
  readonly furnaces: THREE.Vector3[] = [];
  /** A working lamp over each press (for lights). */
  readonly pressLamps: THREE.Vector3[] = [];
  private readonly presses: Press[] = [];
  private readonly wheel: THREE.Object3D | null;
  private readonly path: THREE.Vector3[] = [];
  private readonly pathLen: number[] = [];
  private readonly benches: Array<THREE.Vector3 | undefined> = [];
  private total = 0;
  private level = 0;
  private primed = false;
  private t = 0;
  private walkT = 0;
  private readonly glowMat: THREE.Material;
  private heading = 0;
  private readonly under = new THREE.Color();
  private readonly tmp = new THREE.Vector3();
  /** v3: the Law 4 civic-fire programs and caps. */
  readonly woodblock: boolean;

  constructor(p: LoadedPlot, noise: THREE.Texture, opts: CivicFxOptions = { woodblock: woodblockCivicFireActive() }) {
    this.woodblock = opts.woodblock === true;
    const { root, nodes, spec } = p;
    this.heading = p.plot.rotationY;
    // chimneys: emitters a little above each mouth
    const chimneys = spec.nodes.filter((n) => /^chimney_\d+$/.test(n.name)).map((n) => toWorld(root, [n.origin[0], n.origin[1] + 0.6, n.origin[2]]));
    // a carved lobe every MINT_SMOKE_GRAIN m (about the Pharos's lobe count over the stroke, never a caterpillar)
    this.smoke = new Smoke(chimneys, 16, noise, 29, { woodblock: this.woodblock, strands: 1, grain: MINT_SMOKE_GRAIN, edgeInk: 0.16 });
    this.smoke.mesh.name = "mint-smoke";

    // furnace glow: its own level (a furnace burns by day too)
    this.glowMat = glowMaterial(this.glow, this.woodblock ? MINT_GLOW_WB : MINT_GLOW, "#2A1A12", this.woodblock);
    const fg = nodes.get("furnace_glow") as THREE.Mesh | undefined;
    if (fg?.isMesh) {
      fg.material = this.glowMat;
      fg.castShadow = false;
      // one light per few mouths (the lights service pools them on the floor)
      const c = pieceCentres(fg);
      for (let i = 0; i < c.length; i += Math.max(1, Math.round(c.length / 4))) this.furnaces.push(c[i]);
    }

    // presses + a glint on each die (just in front of the press, at the bench)
    const glintAt: THREE.Vector3[] = [];
    // the arcade opening sits 1.5 m behind the plot front (footprint depth / 2); without a footprint, 6.7 m in front of the presses
    const arcadeZ = spec.footprint ? spec.footprint[1] / 2 - 1.5 : (nodes.get("press_0")?.position.z ?? 13.8) + 6.7;
    for (let i = 0; ; i++) {
      const node = nodes.get(`press_${i}`);
      if (!node) break;
      this.presses.push({ node, base: node.position.clone(), phase: i * 0.37, glint: 0, last: 0 });
      // the flash shows in the press's arch: at the arcade opening in front of the press (the die itself sits deep inside)
      glintAt.push(toWorld(root, [node.position.x + 2.2, node.position.y - 2.6, arcadeZ]));
      this.pressLamps.push(toWorld(root, [node.position.x + 1.6, node.position.y - 0.4, node.position.z + 1.2]));
    }
    this.glints = new Glints(glintAt, { woodblock: this.woodblock });
    this.glints.mesh.name = "mint-glints";
    this.wheel = nodes.get("wheel") ?? null;

    // the workers' loop (closed polyline in the plot frame)
    const pts = spec.nodes.find((n) => n.name === "worker_path")?.points_gltf ?? [];
    for (let i = 0; i + 2 < pts.length; i += 3) this.path.push(toWorld(root, [pts[i], pts[i + 1], pts[i + 2]]));
    for (let i = 0; i < this.path.length; i++) {
      this.pathLen.push(this.total);
      if (i + 1 < this.path.length) this.total += this.path[i].distanceTo(this.path[i + 1]);
    }
    // Bench stations and the plot frame are fixed; only tempo/visibility follow incoming readings.
    for (let i = 0; i < MINT_WORKERS; i++) {
      if (i % 3 !== 2 || !this.presses[i % this.presses.length]) continue;
      const pr = this.presses[(i / 3 | 0) % this.presses.length];
      this.benches[i] = toWorld(root, [pr.base.x + ((i * 0.7) % 1.6) - 0.8, 0.3, pr.base.z + 2.2]);
    }
    this.group.name = "mint-fx";
    this.group.add(this.smoke.mesh, this.glints.mesh);
  }

  /** `level` 0..~1.4 (0 = banked). */
  update(dt: number, level: number, banked: boolean, moving: boolean, windTo: readonly [number, number], wind: number, u: WorldUniforms): void {
    // ease, so a new reading swells or calms the works over a few seconds
    // (the first reading lands at once: the works are already running when the harbour opens)
    this.level = this.primed ? this.level + (level - this.level) * (1 - Math.exp(-dt / 2.5)) : level;
    this.primed ||= level > 0 || banked;
    const L = this.level;
    if (moving) this.t += dt;
    const night = u.uNight.value;

    // furnaces: banked → a dull ember glow
    const fl = moving ? 1 + 0.12 * Math.sin(this.t * 7.1) + 0.07 * Math.sin(this.t * 12.7 + 1.1) + 0.05 * Math.sin(this.t * 3.3) : 1;
    this.glow.value = (banked ? 0.25 : 0.6 + 2.6 * L) * (0.7 + 1.1 * night) * fl;
    // v3 Law 4: the furnace mouths leave headroom for the furnace light sprite + ambient pool so the finished mouth stays well under the 45% civic-fire ceiling
    const fireY = this.woodblock ? civicFireLuma(Math.min(L, 1.4) / 1.4, (fl - 1) / 0.24, banked) : 0;
    if (this.woodblock) {
      this.glow.value = woodblockGlowLevel(MINT_GLOW_WB, 0.72 * fireY);
      this.glints.u.uCap.value = fireY;
    }

    // kiln flues (10-16 m, not 30 m stacks): slim plumes that climb steeply, so they clear the treasury's roof instead
    // of rolling over it
    const s = Math.min(L, 1.4);
    this.smoke.update(dt, {
      rate: 0.05 + 0.08 * s, rise: 26 + 22 * s, size0: 1.2 + 0.4 * s, size1: 3.5 + 4 * s, drift: 16 + 10 * s,
      opacity: banked ? 0 : 0.14 + 0.3 * Math.min(1, s), darkness: 0.45 + 0.2 * Math.min(1, s),
      under: this.woodblock
        ? capUnderLight(this.under.set(INK_RIBBON_UNDER).multiplyScalar(0.12 * night * Math.min(1, s)), 0.35 * fireY)
        : this.under.setRGB(1.0, 0.45, 0.15).multiplyScalar(0.12 * night * Math.min(1, s)),
    }, windTo, wind, u, moving);

    // presses: tempo 0.1 … 1 Hz; banked = still, raised
    const hz = banked ? 0 : 0.1 + 0.85 * Math.min(1, L);
    this.presses.forEach((p, i) => {
      if (moving && hz > 0) p.phase += dt * hz * (0.92 + 0.08 * i);
      const f = p.phase - Math.floor(p.phase);
      // slow wind-up (screw turns back, ram lifts), then a sharp strike at f ≈ 0.85
      const strike = f < 0.8 ? 1 - THREE.MathUtils.smoothstep(f, 0.0, 0.8) : THREE.MathUtils.smoothstep(f, 0.8, 0.86);
      p.node.position.y = p.base.y - PRESS_DROP * strike * (hz > 0 ? 1 : 0);
      p.node.rotation.y = PRESS_TURN * (strike * 2 - 1) * (hz > 0 ? 1 : 0);
      const struck = Math.floor(p.phase + 0.14);
      if (struck !== p.last) { p.last = struck; if (hz > 0) p.glint = 1; }
      p.glint = Math.max(0, p.glint - dt * 2.2);
      this.glints.set(i, p.glint * p.glint);
    });
    this.glints.commit(1.8 + 0.8 * night, 4 + 10 * night);

    // waterwheel: the race runs whatever the works do, but the wheel is only engaged when the mint works
    if (this.wheel && moving) this.wheel.rotation.z -= dt * (banked ? 0 : 0.18 + 0.9 * Math.min(1.3, L));
  }

  /** Fill worker slots: hands walking the yard loop, the busier the more. */
  workers(out: WorkerSlot[], dt: number, moving: boolean): void {
    const n = out.length;
    if (moving) this.walkT += dt;
    const busy = Math.round(n * Math.min(1, 0.15 + 0.85 * this.level));
    const tmp = this.tmp;
    for (let i = 0; i < n; i++) {
      const w = out[i];
      w.visible = this.total > 0 && i < busy;
      if (!w.visible) continue;
      // half walk the loop, half work at the bench in front of the presses
      const bench = this.benches[i];
      if (bench) {
        w.x = bench.x; w.y = bench.y; w.z = bench.z; w.h = this.heading + Math.PI; w.gait = 0; w.hammer = 1; w.tempo = 0.25 + 0.7 * Math.min(1, this.level);
        continue;
      }
      const speed = 1.1 + 0.5 * Math.min(1, this.level);
      let d = ((this.walkT * speed + (i / n) * this.total) % this.total + this.total) % this.total;
      let k = 0;
      while (k + 1 < this.pathLen.length && this.pathLen[k + 1] <= d) k++;
      const a = this.path[k], b = this.path[Math.min(k + 1, this.path.length - 1)];
      const seg = Math.max(1e-3, a.distanceTo(b));
      d -= this.pathLen[k];
      tmp.copy(a).lerp(b, Math.min(1, d / seg));
      w.x = tmp.x; w.y = tmp.y; w.z = tmp.z; w.h = Math.atan2(b.x - a.x, b.z - a.z); w.gait = 1; w.hammer = 0; w.tempo = 1;
    }
  }

  dispose(): void { this.smoke.dispose(); this.glints.dispose(); this.glowMat.dispose(); }
}
