import * as THREE from "three";
import { ensureMotionService } from "../ui/services";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { StagedMoment } from "../model/event-hub";
import type { HarbourLayout } from "../layout/types";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { woodblockGlobals } from "../world/shaders/woodblock";

/**
 * Staging for the events service's moments (model/event-hub.ts): the DATA scheduler has already confirmed each
 * event (two polls), budgeted it (≤ 1 per 3 min, ≤ 6 an hour) and bounded it (≤ 20 s, `endMs`); nothing is staged on
 * the first load or under reduced motion (the Day book still records everything). This only dresses the world:
 *   launch    she is dressed overall for her first circuit (fleet/bunting.ts: the flags run up from the bow); the
 *             sim already slid her down the ways
 *   depeg     the reef beacon's fire flares three times, warm white, slow (DEPEG_FLARES): the Shoals take her in;
 *             never a red strobe (v3: the tallest far-rim reef stack, reefBeacon)
 * Death (the tug's tow), recovery (sheeted home) and the band changes (the station's shapes are hauled up, the
 * Pharos's rhythm eases) are already staged by their owners; a recovery's gull lift-off needs perches on the reef
 * the gull system does not have, so it is not staged.
 */
const DEPEG_FLARES = 3;
const FLARE_GAP_S = 2.2, FLARE_S = 1.1;
/** Warm white (H 38°): never the One Scarlet, never a red strobe. */
export const FLARE_HEX = "#FFE2B0";
const FLARE_PEAK = 0.9;
/** The reef beacon's fire-bowl (layout zones.shoals.rocks: the beacon rock is the one of radius 4 m), height (m). */
const BEACON_ROCK_R = 4, BEACON_Y = 6.1;
/**
 * VIS-SYNC-01 v3 carries no `zones.shoals.rocks` (the far-rim basalt stacks compile into the GLB: archipelago world.ts
 * REEF_STACKS), so the beacon is the tallest stack (226°, 73 m, 4.8 m high), offset from the `shoals` landmark (x, z).
 */
export const REEF_BEACON_OFFSET: readonly [number, number] = [-50.71, -52.51];

/** The reef beacon's fire bowl: the 4 m rock, else the largest rock, else the Shoals landmark + REEF_BEACON_OFFSET. */
export function reefBeacon(layout: HarbourLayout | null | undefined): [number, number, number] | null {
  const rocks = layout?.zones?.shoals?.rocks ?? [];
  const rock = rocks.find((r) => r[2] === BEACON_ROCK_R) ?? rocks.reduce<number[] | undefined>((a, r) => (!a || r[2] > a[2] ? r : a), undefined);
  if (rock) return [rock[0], BEACON_Y, rock[1]];
  const at = layout?.landmarks?.find((l) => l.id === "shoals")?.position;
  return at ? [at[0] + REEF_BEACON_OFFSET[0], BEACON_Y, at[2] + REEF_BEACON_OFFSET[1]] : null;
}

const FLARE_LUMA = (() => { const c = new THREE.Color(FLARE_HEX); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; })();
/**
 * The flare's colour gain: × 1 by day; at night its core prints at the civic data fire's rung (0.42 B, Law 4: a data
 * fire, under the selected ship and the beacon), never brighter (÷ the press's exposure, × its ladder reference).
 */
export function flareGain(night: number, exposure = 1, ladderRef = 1): number {
  const atNight = (NIGHT_LUMINANCE_LADDER.civicDataFire * ladderRef) / (Math.max(exposure, 1e-3) * FLARE_LUMA * FLARE_PEAK);
  return 1 + (atNight - 1) * Math.min(1, Math.max(0, night));
}

function glowTexture(): THREE.Texture {
  const n = 64, data = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const r = Math.hypot(i + 0.5 - n / 2, j + 0.5 - n / 2) / (n / 2);
    const a = Math.max(0, 1 - r) ** 2.2;
    data.set([255, 255, 255, Math.round(a * 255)], (j * n + i) * 4);
  }
  const t = new THREE.DataTexture(data, n, n);
  t.needsUpdate = true;
  return t;
}

/** Flare envelope 0..1 at `t` s into a depeg moment: DEPEG_FLARES smooth bumps, then dark. */
export function flareAt(t: number): number {
  if (t < 0) return 0;
  const k = Math.floor(t / FLARE_GAP_S);
  if (k >= DEPEG_FLARES) return 0;
  const u = (t - k * FLARE_GAP_S) / FLARE_S;
  return u >= 1 ? 0 : Math.sin(Math.PI * u) ** 2;
}

export class MomentsStage implements WorldSystem {
  readonly name = "moments-stage";
  /** The staged moment last dressed (the service's `current`, polled: a system can start after a moment was staged). */
  private seen: StagedMoment | null = null;
  private flare: THREE.Sprite | null = null;
  private flareMat: THREE.SpriteMaterial | null = null;
  private flareFrom = -1;
  private flareUntil = -1;

  init(ctx: EngineContext): void {
    const beacon = reefBeacon(ctx.services.get("layout"));
    if (beacon) {
      this.flareMat = new THREE.SpriteMaterial({
        map: glowTexture(), color: new THREE.Color(FLARE_HEX), transparent: true, depthWrite: false, opacity: 0,
        blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      });
      this.flare = new THREE.Sprite(this.flareMat);
      this.flare.name = "moments-reef-flare";
      this.flare.position.set(...beacon);
      this.flare.scale.setScalar(7);
      this.flare.visible = false;
      ctx.scene.add(this.flare);
    }
  }

  private stage(ctx: EngineContext, m: StagedMoment): void {
    const e = m.event;
    if (e.kind === "launch" && e.coinId) ctx.services.get("bunting")?.launch(e.coinId, m.startMs);
    if (e.kind === "depeg" && this.flare) {
      this.flareFrom = m.startMs;
      this.flareUntil = Math.min(m.endMs, m.startMs + DEPEG_FLARES * FLARE_GAP_S * 1000);
    }
  }

  update(frame: FrameState, ctx: EngineContext): void {
    const cur = ctx.services.get("events")?.current ?? null;
    if (ensureMotionService(ctx).reduced) {
      this.seen = cur; this.flareFrom = this.flareUntil = -1;
      if (this.flare) this.flare.visible = false;
      return;
    }
    if (cur && cur !== this.seen) { this.seen = cur; this.stage(ctx, cur); }
    if (!this.flare || !this.flareMat) return;
    const now = frame.nowMs;
    const on = this.flareFrom >= 0 && now < this.flareUntil;
    this.flare.visible = on;
    if (!on) return;
    const k = flareAt((now - this.flareFrom) / 1000);
    // the beacon's fire flares: a soft warm bloom by day; v3 at night on the civic data fire's rung (never past it)
    const wb = ctx.services.get("layout")?.version === 3;
    const night = ctx.uniforms.uNight.value;
    const gain = wb ? flareGain(night, woodblockGlobals.uWbExposure.value, woodblockGlobals.uWbLadderRef.value) : 1 + 1.5 * night;
    this.flareMat.opacity = k * FLARE_PEAK;
    this.flareMat.color.set(FLARE_HEX).multiplyScalar(gain);
  }

  dispose(ctx: EngineContext): void {
    if (this.flare) { ctx.scene.remove(this.flare); this.flareMat?.map?.dispose(); this.flareMat?.dispose(); }
  }
}
