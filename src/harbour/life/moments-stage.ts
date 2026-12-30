import * as THREE from "three";
import { ensureMotionService } from "../ui/services";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import type { StagedMoment } from "../model/event-hub";
import type { HarbourLayout } from "../layout/types";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { shoalsDisc } from "../world/archipelago-system";
import { KarazuriMemory, type KarazuriPlace } from "./karazuri";

/**
 * THE MARKET LITURGY (P2-B): staging for the events service's moments (model/event-hub.ts). The DATA scheduler has
 * already confirmed each event (two polls), budgeted it (≤ 1 per 3 min, ≤ 6 an hour), bounded it (≤ 20 s, `endMs`)
 * and RE-VALIDATED it the moment before staging (model/events.ts eventStillHolds: a reading that reversed or went stale
 * is never staged); nothing is staged on the first load or under reduced motion (the Day Book still records
 * everything, its DOM twin). This only dresses the world, every rite dignified, short and never scarlet:
 *   launch      she is dressed overall for her first circuit (fleet/bunting.ts); the sim already slid her down the ways
 *   depeg       the reef beacon's fire flares three times, warm white, slow (DEPEG_FLARES): the Shoals take her in
 *   recovery    THE CHIDORI LIFT: a small flock of white-inked plovers rises off the Shoals and wheels away
 *   flow-hour   THE OPPOSING FIRES at the Customs House: Mint gold and Burn ochre embers either side of the stair,
 *               only the side(s) that surged (the event's `sides`): a pair when both did
 *   psi-band    THE PHAROS COLLAR: a calm honey ring breathes twice round the lantern, under the beam and the fire
 *   death       THE COVE CEREMONY: a lantern bead and a low mist over Wreck Cove's water
 *   dews-band   staged by its owner (the station hoists its shapes)
 * The cove ceremony is also held ONCE A VISIT on an exact-date wreck anniversary (life.toroPlan), when no moment is
 * on. Every rite ends the frame its moment does (the hub's `current` leaves it: ended, or voided by re-validation).
 * At night each light sits on its Law 4 rung (never past it): the fires and the flare on the civic data fire's, the
 * collar on a lantern housing's, the cove's bead on the tōrō's, the plovers as pale surfaces.
 * KARAZURI TWILIGHT MEMORY (life/karazuri.ts): this session's confirmed events, blind-embossed into the sea at dusk.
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

const lumaOf = (hex: string) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
const FLARE_LUMA = lumaOf(FLARE_HEX);
/**
 * A rite light's colour gain: × 1 by day; at night its core prints exactly on `rung` (a Law 4 ratio of the finished
 * beacon B), never brighter (÷ the press's exposure, × its ladder reference), for a pigment of luma `luma` at `peak`.
 */
export function rungGain(night: number, rung: number, luma: number, peak = 1, exposure = 1, ladderRef = 1): number {
  const atNight = (rung * ladderRef) / (Math.max(exposure, 1e-3) * Math.max(luma, 1e-4) * Math.max(peak, 1e-4));
  return 1 + (atNight - 1) * Math.min(1, Math.max(0, night));
}
/**
 * The flare's colour gain: × 1 by day; at night its core prints at the civic data fire's rung (0.42 B, Law 4: a data
 * fire, under the selected ship and the beacon), never brighter (÷ the press's exposure, × its ladder reference).
 */
export function flareGain(night: number, exposure = 1, ladderRef = 1): number {
  return rungGain(night, NIGHT_LUMINANCE_LADDER.civicDataFire, FLARE_LUMA, FLARE_PEAK, exposure, ladderRef);
}

function glowTexture(ring = false, premultiply = true): THREE.Texture {
  const n = 64, data = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const r = Math.hypot(i + 0.5 - n / 2, j + 0.5 - n / 2) / (n / 2);
    // a soft disc, or (the collar) a soft annulus at 0.72 of the radius
    const a = ring ? Math.exp(-(((r - 0.72) / 0.1) ** 2)) : Math.max(0, 1 - r) ** 2.2;
    // GL_MAX ignores blend factors, so both coverage and the temporal fade must be in RGB.
    const alpha = Math.round(a * 255), rgb = premultiply ? alpha : 255;
    data.set([rgb, rgb, rgb, alpha], (j * n + i) * 4);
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

// ---- recovery: the Chidori lift
/** The plovers lifted, their rite (s), their white-inked kinari. */
export const PLOVERS = 9;
export const PLOVER_LIFT_S = 10;
export const PLOVER_HEX = "#F4EFE2";
const PLOVER_SCALE = 1.6;
const hashI = (i: number, k: number) => { const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return s - Math.floor(s); };
/**
 * Plover i at `t` s into the lift, relative to the Shoals' centre: (dx, y, dz, yaw, scale). They rise off the reef in a
 * loose wheel, climbing and widening, and are gone (scale 0) by PLOVER_LIFT_S. Writes into `out`.
 */
export function ploverAt(i: number, t: number, out: Float32Array | number[] = new Float32Array(5)): Float32Array | number[] {
  const u = Math.min(1, Math.max(0, t / PLOVER_LIFT_S)), j = hashI(i, 1), k = hashI(i, 2);
  const a = j * Math.PI * 2 + t * (0.45 + 0.2 * k), r = 4 + 3 * k + 22 * u;
  out[0] = Math.cos(a) * r;
  out[1] = 0.6 + 16 * u ** 1.25 + 0.6 * Math.sin(t * 2.3 + j * 6.3);
  out[2] = Math.sin(a) * r;
  out[3] = -a;   // heading along the wheel (three.js Y rotation of a +z-nosed chevron)
  const fade = t <= 0 || t >= PLOVER_LIFT_S ? 0 : Math.min(1, t / 0.6, (PLOVER_LIFT_S - t) / 2);
  out[4] = PLOVER_SCALE * fade * (0.9 + 0.2 * k);
  return out;
}

// ---- flow-hour: the opposing fires
/** Mint gold (H 43°) and Burn ochre (H 40°): both outside the One Scarlet and the warm-hue guard. */
export const MINT_FIRE_HEX = "#E1B649";
export const BURN_FIRE_HEX = "#C99A3E";
export const FIRES_S = 7;
const FIRE_PEAK = 0.85;
/** The fires' envelope 0..1 at `t` s: three slow breaths, the Burn's half a beat behind the Mint's (they answer). */
export function firesAt(t: number, burn = false): number {
  const s = t - (burn ? 0.6 : 0);
  if (s <= 0 || s >= FIRES_S - 0.6) return 0;
  const u = s / (FIRES_S - 0.6);
  return Math.sin(Math.PI * u) ** 2 * (0.65 + 0.35 * Math.sin(3 * Math.PI * u) ** 2);
}
/** The fires either side of the Customs stair, in the Customs plot's frame (m): x across, y up, z out of the door. */
export const FIRE_LOCAL: readonly [number, number, number] = [7, 3, 12];

// ---- psi-band: the Pharos collar
export const COLLAR_HEX = "#FFD9A0";
export const COLLAR_S = 8;
/** The lantern gallery's height above the Pharos's foot (m). */
export const PHAROS_LANTERN_RISE = 84;
/** Two slow breaths over the rite. */
export function collarAt(t: number): number {
  if (t <= 0 || t >= COLLAR_S) return 0;
  return Math.sin((2 * Math.PI * t) / COLLAR_S) ** 2;
}

// ---- death / anniversary: the cove ceremony
export const COVE_S = 14;
export const COVE_LANTERN_HEX = "#FFBE5C";
export const COVE_MIST_HEX = "#9FB3BB";
/** The once-a-visit anniversary ceremony waits this long after arrival (never at first paint). */
export const ANNIVERSARY_DELAY_MS = 30_000;
/** The ceremony's envelope: the lantern comes, holds and goes; the mist lingers a little behind it. */
export function coveAt(t: number, mist = false): number {
  const s = mist ? t - 1 : t;
  if (s <= 0 || s >= COVE_S - 1) return 0;
  return Math.min(1, s / 2.5, (COVE_S - 1 - s) / 3);
}

type Rite = "flare" | "plovers" | "fires" | "collar" | "cove";
/** The rite pigments' lumas (computed once: nothing allocated per frame). */
const LUMA = {
  plover: lumaOf(PLOVER_HEX), mint: lumaOf(MINT_FIRE_HEX), burn: lumaOf(BURN_FIRE_HEX), collar: lumaOf(COLLAR_HEX), cove: lumaOf(COVE_LANTERN_HEX),
} as const;

/** A rite light's gain: on its rung on the v3 press, the legacy warm-up elsewhere. */
const gainOf = (wb: boolean, night: number, rung: number, luma: number, peak: number, exp: number, ref: number): number =>
  wb ? rungGain(night, rung, luma, peak, exp, ref) : 1 + 1.5 * night;

/** Law 4: MAX-blended like lamp beads and heliographs so night rite sprites never stack past their rung. */
const additive = {
  blending: THREE.CustomBlending,
  blendEquation: THREE.MaxEquation,
  blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
  blendEquationAlpha: THREE.AddEquation,
  blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
} as const;

export class MomentsStage implements WorldSystem {
  readonly name = "moments-stage";
  /** The staged moment last dressed (the service's `current`, polled: a system can start after a moment was staged). */
  private seen: StagedMoment | null = null;
  /** The moment whose rites are running (they end the frame it is no longer current). */
  private active: StagedMoment | null = null;
  private flare: THREE.Sprite | null = null;
  private flareMat: THREE.SpriteMaterial | null = null;
  private flareFrom = -1;
  private flareUntil = -1;
  private readonly from: Record<Exclude<Rite, "flare">, number> = { plovers: -1, fires: -1, collar: -1, cove: -1 };
  private readonly until: Record<Exclude<Rite, "flare">, number> = { plovers: -1, fires: -1, collar: -1, cove: -1 };
  /** the cove rite was held for an anniversary (not tied to a moment), and whether this visit's was held */
  private coveAnniversary = false;
  private anniversaryHeld = false;
  private firstMs = -1;
  private sides: "mint" | "burn" | "both" | null = null;
  private glow: THREE.Texture | null = null;
  private ringTex: THREE.Texture | null = null;
  private plovers: THREE.InstancedMesh | null = null;
  private shoals: [number, number, number] | null = null;
  private mintFire: THREE.Sprite | null = null;
  private burnFire: THREE.Sprite | null = null;
  private collar: THREE.Sprite | null = null;
  private coveLantern: THREE.Sprite | null = null;
  private coveMist: THREE.Sprite | null = null;
  private karazuri: KarazuriMemory | null = null;
  private places: Record<KarazuriPlace, { x: number; z: number } | null> = { shoals: null, slipway: null, cove: null, pharos: null };
  private readonly added: THREE.Object3D[] = [];
  private readonly pv = new Float32Array(5);
  private readonly m4 = new THREE.Matrix4();
  private readonly v3 = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s3 = new THREE.Vector3();
  private readonly e = new THREE.Euler();

  init(ctx: EngineContext): void {
    const layout = ctx.services.get("layout");
    this.glow = glowTexture();
    const beacon = reefBeacon(layout);
    if (beacon) {
      this.flareMat = new THREE.SpriteMaterial({ map: this.glow, color: new THREE.Color(FLARE_HEX), transparent: true, depthWrite: false, ...additive });
      this.flare = this.sprite(ctx, "moments-reef-flare", this.flareMat, beacon, 7);
    }
    if (!layout) return;
    const sea = layout.seaLevel ?? 0;
    // the Chidori lift off the Shoals' centre
    if (layout.zones?.shoals?.polygon?.length) {
      const [x, z] = shoalsDisc(layout);
      this.shoals = [x, sea, z];
      const g = new THREE.BufferGeometry();
      // a flat white-inked chevron, nose +z
      g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0.22, -0.55, 0, -0.2, 0, 0, 0.02, 0, 0, 0.22, 0, 0, 0.02, 0.55, 0, -0.2], 3));
      this.plovers = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial({ color: PLOVER_HEX, side: THREE.DoubleSide, fog: false }), PLOVERS);
      this.plovers.name = "moments-chidori-lift";
      this.plovers.frustumCulled = false;
      this.plovers.visible = false;
      ctx.scene.add(this.plovers);
      this.added.push(this.plovers);
      this.places.shoals = { x, z };
    }
    // the opposing fires either side of the Customs stair
    const customs = (layout as { civic?: Array<{ kind: string; position: number[]; rotationY: number }> }).civic?.find((c) => c.kind === "customs");
    if (customs) {
      const c = Math.cos(customs.rotationY), s = Math.sin(customs.rotationY), [px, py, pz] = customs.position;
      const at = (lx: number): [number, number, number] => [px + lx * c + FIRE_LOCAL[2] * s, py + FIRE_LOCAL[1], pz - lx * s + FIRE_LOCAL[2] * c];
      this.mintFire = this.sprite(ctx, "moments-mint-fire", this.liteMat(MINT_FIRE_HEX), at(-FIRE_LOCAL[0]), 3.2);
      this.burnFire = this.sprite(ctx, "moments-burn-fire", this.liteMat(BURN_FIRE_HEX), at(FIRE_LOCAL[0]), 3.2);
    }
    // the Pharos collar round the lantern gallery
    const ph = layout.pharos?.position ?? layout.landmarks?.find((l) => l.id === "pharos")?.position;
    if (ph) {
      this.ringTex = glowTexture(true);
      const mat = new THREE.SpriteMaterial({ map: this.ringTex, color: new THREE.Color(COLLAR_HEX), transparent: true, depthWrite: false, ...additive });
      this.collar = this.sprite(ctx, "moments-pharos-collar", mat, [ph[0], ph[1] + PHAROS_LANTERN_RISE, ph[2]], 22);
      this.places.pharos = { x: ph[0], z: ph[2] };
    }
    // the cove ceremony over Wreck Cove's water
    const cove = layout.zones?.wreckCove;
    const poly = cove?.bay ?? cove?.polygon;
    if (poly && poly.length >= 3) {
      const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length, cz = poly.reduce((a, p) => a + p[1], 0) / poly.length;
      this.coveLantern = this.sprite(ctx, "moments-cove-lantern", this.liteMat(COVE_LANTERN_HEX), [cx, sea + 1.4, cz], 2.4);
      const mist = new THREE.SpriteMaterial({
        map: glowTexture(false, false), color: new THREE.Color(COVE_MIST_HEX), transparent: true, depthWrite: false, opacity: 0,
        blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      });
      this.coveMist = this.sprite(ctx, "moments-cove-mist", mist, [cx, sea + 3, cz], 26);
      this.places.cove = { x: cx, z: cz };
    }
    const lp = (layout.zones as { slipway?: { launchPath?: number[][] } } | undefined)?.slipway?.launchPath;
    const end = lp?.[lp.length - 1];
    if (end && end.length >= 2) this.places.slipway = { x: end[0], z: end[1] };
    // Karazuri: the session's events, blind-embossed into the sea at dusk
    this.karazuri = new KarazuriMemory(sea);
    ctx.scene.add(this.karazuri.mesh);
    this.added.push(this.karazuri.mesh);
  }

  private liteMat(hex: string): THREE.SpriteMaterial {
    return new THREE.SpriteMaterial({ map: this.glow, color: new THREE.Color(hex), transparent: true, depthWrite: false, ...additive });
  }

  private sprite(ctx: EngineContext, name: string, mat: THREE.SpriteMaterial, at: readonly [number, number, number], scale: number): THREE.Sprite {
    const s = new THREE.Sprite(mat);
    s.name = name;
    s.position.set(at[0], at[1], at[2]);
    s.scale.setScalar(scale);
    s.visible = false;
    ctx.scene.add(s);
    this.added.push(s);
    return s;
  }

  private stage(ctx: EngineContext, m: StagedMoment): void {
    const e = m.event;
    this.active = m;
    const until = (s: number) => Math.min(m.endMs, m.startMs + s * 1000);
    if (e.kind === "launch" && e.coinId) ctx.services.get("bunting")?.launch(e.coinId, m.startMs);
    if (e.kind === "depeg" && this.flare) {
      this.flareFrom = m.startMs;
      this.flareUntil = Math.min(m.endMs, m.startMs + DEPEG_FLARES * FLARE_GAP_S * 1000);
    }
    if (e.kind === "recovery" && this.plovers) { this.from.plovers = m.startMs; this.until.plovers = until(PLOVER_LIFT_S); }
    if (e.kind === "flow-hour" && e.sides && (this.mintFire || this.burnFire)) {
      this.sides = e.sides;
      this.from.fires = m.startMs; this.until.fires = until(FIRES_S);
    }
    if (e.kind === "psi-band" && this.collar) { this.from.collar = m.startMs; this.until.collar = until(COLLAR_S); }
    if (e.kind === "death" && this.coveLantern) {
      this.coveAnniversary = false;
      this.from.cove = m.startMs; this.until.cove = until(COVE_S);
    }
  }

  /** Every rite of the staged moment ends at once (its moment ended or was voided); an anniversary's cove rite stays. */
  private endMoment(): void {
    this.active = null;
    this.flareFrom = this.flareUntil = -1;
    this.from.plovers = this.until.plovers = -1;
    this.from.fires = this.until.fires = -1;
    this.from.collar = this.until.collar = -1;
    if (!this.coveAnniversary) this.from.cove = this.until.cove = -1;
    this.sides = null;
  }

  private hideAll(): void {
    for (const o of [this.flare, this.plovers, this.mintFire, this.burnFire, this.collar, this.coveLantern, this.coveMist]) if (o) o.visible = false;
  }

  update(frame: FrameState, ctx: EngineContext): void {
    const events = ctx.services.get("events");
    const cur = events?.current ?? null;
    const now = frame.nowMs;
    if (this.firstMs < 0) this.firstMs = now;
    const night = ctx.uniforms.uNight.value;
    if (ensureMotionService(ctx).reduced) {
      // reduced motion: nothing is staged, nothing replays on resume, the twilight memory is not printed
      this.seen = cur; this.endMoment();
      this.from.cove = this.until.cove = -1; this.coveAnniversary = false;
      this.hideAll();
      if (this.karazuri) this.karazuri.mesh.visible = false;
      return;
    }
    if (this.active && cur !== this.active) this.endMoment();
    if (cur && cur !== this.seen) { this.seen = cur; this.stage(ctx, cur); }
    this.anniversary(ctx, cur, now);

    const wb = ctx.services.get("layout")?.version === 3;
    const exp = woodblockGlobals.uWbExposure.value, ref = woodblockGlobals.uWbLadderRef.value;

    // depeg: the reef beacon flares
    if (this.flare && this.flareMat) {
      const on = this.flareFrom >= 0 && now < this.flareUntil;
      this.flare.visible = on;
      if (on) {
        const k = flareAt((now - this.flareFrom) / 1000);
        this.flareMat.color.set(FLARE_HEX).multiplyScalar(k * FLARE_PEAK * (wb ? flareGain(night, exp, ref) : 1 + 1.5 * night));
      }
    }
    // recovery: the Chidori lift
    if (this.plovers && this.shoals) {
      const on = this.from.plovers >= 0 && now < this.until.plovers;
      this.plovers.visible = on;
      if (on) {
        const t = (now - this.from.plovers) / 1000;
        for (let i = 0; i < PLOVERS; i++) {
          const p = ploverAt(i, t, this.pv);
          this.v3.set(this.shoals[0] + p[0], this.shoals[1] + p[1], this.shoals[2] + p[2]);
          this.q.setFromEuler(this.e.set(0, p[3], 0.35 * Math.sin(t * 9 + i)));
          this.s3.setScalar(p[4]);
          this.plovers.setMatrixAt(i, this.m4.compose(this.v3, this.q, this.s3));
        }
        this.plovers.instanceMatrix.needsUpdate = true;
        (this.plovers.material as THREE.MeshBasicMaterial).color.set(PLOVER_HEX).multiplyScalar(gainOf(wb, night, NIGHT_LUMINANCE_LADDER.nightSnow, LUMA.plover, 1, exp, ref));
      }
    }
    // flow-hour: the opposing fires (only the surging side(s))
    const fireOn = this.from.fires >= 0 && now < this.until.fires;
    const ft = (now - this.from.fires) / 1000;
    this.fire(this.mintFire, MINT_FIRE_HEX, fireOn && (this.sides === "mint" || this.sides === "both") ? firesAt(ft) * FIRE_PEAK : 0, gainOf(wb, night, NIGHT_LUMINANCE_LADDER.civicDataFire, LUMA.mint, FIRE_PEAK, exp, ref));
    this.fire(this.burnFire, BURN_FIRE_HEX, fireOn && (this.sides === "burn" || this.sides === "both") ? firesAt(ft, true) * FIRE_PEAK : 0, gainOf(wb, night, NIGHT_LUMINANCE_LADDER.civicDataFire, LUMA.burn, FIRE_PEAK, exp, ref));
    // psi-band: the collar breathes round the lantern
    const collarOn = this.from.collar >= 0 && now < this.until.collar;
    this.fire(this.collar, COLLAR_HEX, collarOn ? collarAt((now - this.from.collar) / 1000) * 0.7 : 0, gainOf(wb, night, NIGHT_LUMINANCE_LADDER.lanternHousing, LUMA.collar, 0.7, exp, ref));
    // death / anniversary: the cove ceremony
    const coveOn = this.from.cove >= 0 && now < this.until.cove;
    const ct = (now - this.from.cove) / 1000;
    this.fire(this.coveLantern, COVE_LANTERN_HEX, coveOn ? coveAt(ct) * 0.9 : 0, gainOf(wb, night, NIGHT_LUMINANCE_LADDER.toro, LUMA.cove, 0.9, exp, ref));
    if (this.coveMist) {
      const k = coveOn ? coveAt(ct, true) : 0;
      this.coveMist.visible = k > 0.002;
      const mat = this.coveMist.material;
      mat.opacity = 0.22 * k;
      // a low grey mist, dimmed with the night (it carries no light of its own)
      mat.color.set(COVE_MIST_HEX).multiplyScalar(1 - 0.75 * Math.min(1, night));
    }
    if (!coveOn && this.coveAnniversary && this.until.cove >= 0 && now >= this.until.cove) { this.coveAnniversary = false; this.from.cove = this.until.cove = -1; }

    // Karazuri: the session's confirmed events, pressed into the sea in the raking light
    const sun = (ctx.uniforms as { uSunDir?: THREE.IUniform<THREE.Vector3> }).uSunDir?.value;
    if (this.karazuri && sun) this.karazuri.update(events?.book ?? null, events?.version ?? -1, this.places, sun, night, true);
  }

  private fire(s: THREE.Sprite | null, hex: string, k: number, gain: number): void {
    if (!s) return;
    s.visible = k > 0.002;
    s.material.color.set(hex).multiplyScalar(k * gain);
  }

  /** The cove ceremony once a visit on an exact-date wreck anniversary, after arrival and while no moment is on. */
  private anniversary(ctx: EngineContext, cur: StagedMoment | null, now: number): void {
    if (this.anniversaryHeld || !this.coveLantern || cur || this.from.cove >= 0) return;
    if (now - this.firstMs < ANNIVERSARY_DELAY_MS) return;
    const plan = ctx.services.get("life")?.toroPlan;
    if (!plan?.groups.length) return;
    this.anniversaryHeld = true;
    this.coveAnniversary = true;
    this.from.cove = now; this.until.cove = now + COVE_S * 1000;
  }

  dispose(ctx: EngineContext): void {
    for (const o of this.added) {
      ctx.scene.remove(o);
      if (o instanceof THREE.Sprite) o.material.dispose();
      else if (o instanceof THREE.InstancedMesh) { o.dispose(); o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    }
    this.karazuri?.dispose();
    this.added.length = 0;
    this.coveMist?.material.map?.dispose();
    this.glow?.dispose(); this.ringTex?.dispose();
    this.flare = null; this.flareMat = null; this.plovers = null; this.karazuri = null;
  }
}
