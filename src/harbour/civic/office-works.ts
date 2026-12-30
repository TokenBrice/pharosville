import * as THREE from "three";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { chainSlug } from "../model/classify";
import type { OfficeState } from "../readings/bind";
import { ensureMotionService, type MotionService } from "../engine/motion";
import { archipelagoHandoff } from "../world/archipelago-system";
import { getHarbourMaterials } from "../world/materials";
import { CIVIC_BASE, cloneKit, type CivicManifest } from "./assemble";

/**
 * T6 chain offices read the month (readings.offices: /api/chains change30dPct, works ≥ +8 % held to +6 %, furled
 * ≤ −8 % held to −6 %, neutral whenever the endpoint is not current — readings/bind.ts officeWorks):
 *   works   the office-works kit (public/harbour/civic/office-works.glb, scripts/harbour/blender/civic/
 *           cv_office_works.py) stands against one flank of the office (manifest anchors.flank.<chain>): timber
 *           scaffold, a treadwheel hoist that turns slowly, ashlar stacks, a half-built bay;
 *   furled  the office's chain-colour awning rolls back to ~30 % of its depth (identity/offices.ts setFurl);
 *   neutral as built.
 * Changes ease over EASE_SEC (the scaffold rises from the ground, the awning rolls); on the first reading and under
 * reduced motion they are simply there, and the treadwheel stands still. ~1k tris and 3 draws per office under works.
 * P2-10 craft: the ashlar block hanging under the jib sways a little on its rope as the treadwheel turns (one motion
 * channel with the wheel: still whenever the wheel is), pivoting on the rope top (the manifest's works_block origin).
 */
const EASE_SEC = 3;
/** The treadwheel's turn (rad/s): a walker's pace, slow. */
const WHEEL_RATE = 0.3;
/** The hanging block's sway on its rope (rad) and its rates against the wheel's turn: a slow ~0.1 Hz pendulum. */
export const BLOCK_SWAY = { amp: 0.035, ampCross: 0.02, rate: 2.1, rateCross: 1.3 } as const;
/** REVIEW #7: the kit stands a quarter larger than built (scaffold ~11 m, up past the eaves), so works read at heart. */
const KIT_SCALE = 1.25;

interface CivicPlots { readonly plots?: ReadonlyMap<string, { kind: string; root: THREE.Object3D }> }

interface Site {
  chain: string; group: THREE.Group; wheel: THREE.Object3D | null; block: THREE.Object3D | null; block0: THREE.Euler; turn: number; works: number; furl: number;
}

/** The hanging block's pendulum pose for the wheel's accumulated turn (rad): small, smooth, zero at rest. */
export function blockSway(turn: number): { x: number; z: number } {
  return { x: BLOCK_SWAY.ampCross * Math.sin(turn * BLOCK_SWAY.rateCross + 0.7) - BLOCK_SWAY.ampCross * Math.sin(0.7), z: BLOCK_SWAY.amp * Math.sin(turn * BLOCK_SWAY.rate) };
}

/** Re-pivot a part the material port baked in place onto its manifest origin (so it turns / swings about it). */
function pivotOn(part: THREE.Mesh | undefined, origin: readonly number[] | undefined): void {
  if (!part?.isMesh || !origin || part.position.lengthSq() !== 0) return;
  part.geometry.translate(-origin[0], -origin[1], -origin[2]);
  part.position.set(origin[0], origin[1], origin[2]);
}

export class OfficeWorksSystem implements WorldSystem {
  readonly name = "office-works";
  private state: "wait" | "loading" | "ready" | "off" = "wait";
  private readonly sites = new Map<string, Site>();
  /** Office states by chain slug, re-read when the readings change. */
  private readonly want = new Map<string, OfficeState>();
  private wantVersion = -1;
  private motion: MotionService | null = null;
  private primed = false;
  private disposed = false;
  private readonly owned = new Set<THREE.BufferGeometry | THREE.Material>();

  init(ctx: EngineContext): void { this.motion = ensureMotionService(ctx); }

  private async load(ctx: EngineContext, plots: NonNullable<CivicPlots["plots"]>): Promise<void> {
    this.state = "loading";
    try {
      const spec = (await ctx.assets.json<CivicManifest>(CIVIC_BASE + "manifest.json")).kinds["office-works"];
      if (this.disposed || ctx.signal?.aborted) return;
      const flank = (spec?.anchors?.flank ?? {}) as Record<string, { pos: [number, number, number]; rotY: number }>;
      if (!spec) { this.state = "off"; return; }
      const src = await cloneKit(ctx.assets, CIVIC_BASE + spec.file, this.owned, ctx.signal);
      if (this.disposed || ctx.signal?.aborted) { this.dispose(); return; }
      // Decode the kit transforms before recovering woodblock patterns and restoring moving pivots.
      getHarbourMaterials(ctx).apply(src);
      archipelagoHandoff(ctx)?.materials?.apply(src, { legacyColors: true });
      // the wheel turns about its axle and the block swings from its rope top: re-pivot both on their manifest origins
      // (the material port baked them in place)
      const origin = (name: string) => spec.nodes.find((n) => n.name === name)?.origin;
      pivotOn(src.getObjectByName("works_wheel") as THREE.Mesh | undefined, origin("works_wheel"));
      pivotOn(src.getObjectByName("works_block") as THREE.Mesh | undefined, origin("works_block"));
      src.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = m.name === "works_body"; m.receiveShadow = true; } });
      for (const p of plots.values()) {
        if (!p.kind.startsWith("harbour-office:")) continue;
        const chain = p.kind.slice("harbour-office:".length), f = flank[chain];
        if (!f) continue;
        const group = new THREE.Group();
        group.name = `office-works-${chain}`;
        group.position.set(f.pos[0], f.pos[1], f.pos[2]);
        group.rotation.y = f.rotY;
        const kit = src.clone(true);
        group.add(kit);
        group.visible = false;
        p.root.add(group);
        const block = kit.getObjectByName("works_block") ?? null;
        this.sites.set(chain, {
          chain, group, wheel: kit.getObjectByName("works_wheel") ?? null, block, block0: block?.rotation.clone() ?? new THREE.Euler(), turn: 0, works: 0, furl: 0,
        });
      }
      this.state = "ready";
    } catch (e) {
      if (!this.disposed && !ctx.signal?.aborted) console.warn("[harbour] office works unavailable", e);
      this.dispose();
    }
  }

  update(frame: FrameState, ctx: EngineContext): void {
    if (this.state === "wait") {
      const plots = ctx.services.get("civic")?.plots;
      if (plots && [...plots.values()].some((p) => p.kind.startsWith("harbour-office:"))) void this.load(ctx, plots);
      return;
    }
    if (this.state !== "ready") return;
    const readings = ctx.services.get("readings");
    if (!readings || readings.version <= 0) return;
    if (readings.version !== this.wantVersion) {
      this.wantVersion = readings.version;
      this.want.clear();
      for (const [name, st] of Object.entries(readings.offices)) this.want.set(chainSlug(name), st);
    }
    const reduced = this.motion?.reduced ?? false;
    const instant = reduced || !this.primed;
    this.primed = true;
    const step = frame.delta / EASE_SEC;
    const identity = ctx.services.get("identity");
    for (const s of this.sites.values()) {
      const st = this.want.get(s.chain) ?? "neutral";
      const wT = st === "works" ? 1 : 0, fT = st === "furled" ? 1 : 0;
      s.works = instant ? wT : wT > s.works ? Math.min(1, s.works + step) : Math.max(0, s.works - step);
      s.furl = instant ? fT : fT > s.furl ? Math.min(1, s.furl + step) : Math.max(0, s.furl - step);
      const we = s.works * s.works * (3 - 2 * s.works);
      s.group.visible = we > 0.001;
      s.group.scale.set(KIT_SCALE, KIT_SCALE * Math.max(0.001, we), KIT_SCALE);
      if (s.wheel && s.group.visible && !reduced) {
        s.wheel.rotation.x += WHEEL_RATE * frame.delta;
        s.turn = (s.turn + WHEEL_RATE * frame.delta) % (Math.PI * 200);
        if (s.block) { const sw = blockSway(s.turn); s.block.rotation.x = s.block0.x + sw.x; s.block.rotation.z = s.block0.z + sw.z; }
      }
      identity?.furl(s.chain, s.furl * s.furl * (3 - 2 * s.furl));
    }
  }

  dispose(): void {
    this.disposed = true;
    this.state = "off";
    for (const resource of this.owned) resource.dispose();
    this.owned.clear();
    for (const s of this.sites.values()) s.group.removeFromParent();
    this.sites.clear();
  }
}
