import { PLUME_VERT, PLUME_FRAG, EMBER_VERT_WOODBLOCK, EMBER_FRAG_WOODBLOCK } from "./shaders/plume";
export { PLUME_VERT, PLUME_FRAG, PLUME_VERT_WOODBLOCK, PLUME_FRAG_WOODBLOCK, EMBER_VERT_WOODBLOCK, EMBER_FRAG_WOODBLOCK } from "./shaders/plume";
import { GLOW_VERT, GLOW_FRAG } from "./shaders/glow";
export { GLOW_VERT, GLOW_FRAG } from "./shaders/glow";
import { EMBER_VERT, EMBER_FRAG } from "./shaders/ember";
export { EMBER_VERT, EMBER_FRAG } from "./shaders/ember";
import { FLAME_VERT, FLAME_FRAG } from "./shaders/flame";
export { FLAME_VERT, FLAME_FRAG } from "./shaders/flame";
import * as THREE from "three";
import type { WorldUniforms } from "../engine/uniforms";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { WB_FINISHED_BEACON } from "../world/woodblock-palette";
import {
  createInkRibbonGeometry, createInkRibbonMaterial, createInkRibbonUniforms, INK_RIBBON_DAY_CAP, INK_RIBBON_NIGHT_RUNG, INK_RIBBON_TONES,
  INK_RIBBON_UNDER, InkRibbonClock, inkRibbonTones, ribbonCap, ribbonNightK, type InkRibbonUniforms,
} from "./shaders/ink-ribbon";

/**
 * THE BEACON FIRE of the Pharos (D16): living flames in the lantern, embers, a day smoke plume, a warm glow
 * and a flickering point light on the colonnade and the statue. All motion runs in the shaders; the CPU sets
 * a handful of uniforms per frame.
 *
 *  - flames: crossed tongue cards, cylindrically billboarded, a scrolling-noise tongue mask, HDR (blooms)
 *  - embers: points spat up from the brazier, curling out between the columns and downwind
 *  - glow:   a soft warm atmospheric halo round the lantern (night), flickering with the fire
 *  - plume:  a tall smoke column from the dome, bent downwind; white by day, lit from below by night
 *  - light:  one PointLight, owned by the caller (added before the first frame: no recompiles)
 *
 * The fire carries the PSI reading with the beam: its colour is the 3-step lamp colour (golden / amber /
 * red), and an unlit Pharos (no PSI reading) has no fire, no embers and no plume.
 */

/**
 * v3 woodblock smoke (PharosFire `woodblock`): the shared P2-09 ink ribbon (shaders/ink-ribbon.ts), one calligraphic
 * Hiroshige S-stroke and a thinner companion off the cupola, carved with karakusa scrolls (the Pharos alone). Each tone
 * triple is the lit crest, the belly and the dry-brush ink: warm ivory over pale sumi by day, a warm soot-amber at dusk,
 * a deep quiet cool sumi by night.
 */
export const WB_SMOKE = INK_RIBBON_TONES;
/** Law 4: the smoke's ceiling (finished linear Y) by day and at full night (0.16 × B: never near the PSI beam). */
export const WB_SMOKE_CAP = { day: INK_RIBBON_DAY_CAP, night: INK_RIBBON_NIGHT_RUNG * WB_FINISHED_BEACON } as const;

/**
 * v3 night embers: a sparse stream of warm amber-gold sparks (hot at the cupola, cooling to dull ochre as they climb),
 * every one under the civic-fire rung (finished display luminance, Law 4) and outside the One Scarlet band.
 */
export const WB_EMBER = { hot: "#f6c870", cool: "#b88a40" } as const;
/** Finished linear Y of the hottest spark: under the 0.275 civic-fire / Pharos-ember rung (~40 % of the beacon). */
export const WB_EMBER_CAP = 0.26;
export const WB_EMBER_COUNT = 24;

const smoothK = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);
/**
 * The v3 ember stream's strength: dusk and night only (dark by day), with the lantern lit (an unlit / banked PSI has
 * no sparks), never under reduced motion.
 */
export function emberStrength(level: number, night: number, reduced: boolean): number {
  if (reduced) return 0;
  return THREE.MathUtils.clamp(level, 0, 1) * smoothK(0.18, 0.62, night);
}
/** The woodblock smoke's luminance cap (finished linear Y) at a night share (CPU twin of the ribbon's ceiling). */
export function smokeCap(night: number): number { return ribbonCap(night); }

const FLAMES = 24;
const EMBERS = 240;
const PUFFS = 40;
/** v3: the lead S-stroke and one thinner companion (the v2 column keeps its 40 puffs); banked, the lead alone. */
export const WB_RIBBON_STRANDS = 2;
/** v3 Pharos stroke: rise / downwind drift (m), early lean, S-sway (m); root / crown half-width, companion spread (m). */
export const WB_RIBBON_PHAROS = {
  rise: 27, drift: 40, lean: 0.2, sway: 3.0, root: 1.2, crown: 6.0, spread: 3.2,
  /** the breeze carries the scrolls east (the crosswind bias) */
  east: 0.6,
  /** ribbon lengths per second (calm: about a metre a second up the stroke), metres per carved lobe */
  rate: 0.028, grain: 3.2,
  /** the karakusa scroll (the Pharos only) and the dry-brush edge (<= 0.35) */
  karakusa: 0.85, edgeInk: 0.32,
} as const;

export interface FireState {
  /** 0..1 the lantern level (PSI lit, eased). */
  level: number;
  /** Lamp colour (PSI 3-step), linear-ish multipliers. */
  lamp: THREE.Color;
  /** Downwind unit vector (x, z) and strength 0..1. */
  windTo: readonly [number, number];
  wind: number;
  /** Reduced motion: the fire holds still. */
  reduced: boolean;
  /** 0..1 the PSI is unlit (05-P4): the fire is banked, not erased: a thin grey wisp still rises. */
  banked?: number;
  /** v3: the readings report a lit PSI (`readings.psi.lit === true`). Unknown / untried / stale PSI: no sparks. */
  psiLit?: boolean;
}

export interface PharosFireOptions {
  /** v3 woodblock press: the smoke prints as stepped 2-tone ink-wash wisps (the v2 plume program is untouched). */
  woodblock?: boolean;
}

export class PharosFire {
  readonly group = new THREE.Group();
  readonly light: THREE.PointLight;
  /** Current flicker 0.75..1.15 (the beam and the mirror follow it). */
  flicker = 1;
  private t = 0;
  private smokeT = 0;
  private readonly tint = new THREE.Color(1, 1, 1);
  private readonly base = new THREE.Color(1.0, 0.86, 0.62);
  private readonly fu = {
    uOrigin: { value: new THREE.Vector3() }, uVent: { value: new THREE.Vector3() }, uFireT: { value: 0 }, uLevel: { value: 1 }, uGain: { value: 6 },
    uTint: { value: new THREE.Color(1, 1, 1) }, uNoise: { value: null as THREE.Texture | null },
    uWind: { value: new THREE.Vector4(0.8, -0.5, 0.3, 0) }, uPx: { value: 800 },
  };
  private readonly gu = { uSize: { value: 30 }, uCol: { value: new THREE.Color() }, uK: { value: 0 } };
  private readonly pu = {
    uOrigin: { value: new THREE.Vector3() }, uSmokeT: { value: 0 }, uWind: this.fu.uWind,
    uLit: { value: new THREE.Color() }, uShade: { value: new THREE.Color() }, uSunRim: { value: new THREE.Color() }, uFireUnder: { value: new THREE.Color() },
    uOpacity: { value: 0.3 }, uNoise: this.fu.uNoise, uPlumeScale: { value: 1 },
    // the beam's shared uniforms (bindBeam); placeholders keep the shader valid without a beam
    uBeamPos: { value: new THREE.Vector3(0, -1000, 0) }, uBeamAngle: { value: 0 }, uBeamLight: { value: new THREE.Color(0, 0, 0) },
  } as Record<string, THREE.IUniform>;
  private readonly flames: THREE.Mesh;
  /** v2 embers (null on v3, which draws `wbEmbers` instead). */
  private readonly embers: THREE.Points | null = null;
  private readonly glow: THREE.Mesh;
  private readonly plume: THREE.Mesh;
  private readonly tmp = new THREE.Color();
  private readonly lightBase = new THREE.Vector3();
  /** v3 woodblock smoke (the shared ink ribbon) instead of the v2 cotton-ball column. */
  readonly woodblock: boolean;
  private readonly smokeTone = { lit: new THREE.Color(), shade: new THREE.Color(), ink: new THREE.Color() };
  /** v3: the ink ribbon's uniforms and flow clock (null on v2). */
  private readonly ribbon: InkRibbonUniforms | null = null;
  private readonly ribbonClock = new InkRibbonClock();
  private readonly ribbonUnder = new THREE.Color(INK_RIBBON_UNDER);
  /** v3 night embers (null on v2: the v2 ember program is untouched). */
  private readonly wbEmbers: THREE.Points | null = null;
  private readonly eu: Record<string, THREE.IUniform> = {};

  /** `light` is created by the caller before the first frame (a light added later recompiles every material). */
  constructor(emitter: THREE.Vector3, smoke: THREE.Vector3, glowAt: THREE.Vector3, noise: THREE.Texture, light: THREE.PointLight, opts: PharosFireOptions = {}) {
    this.woodblock = opts.woodblock === true;
    this.fu.uNoise.value = noise;
    this.fu.uOrigin.value.copy(emitter);
    this.pu.uOrigin.value.copy(smoke);
    this.fu.uVent.value.copy(smoke);
    let a = 977;
    const rnd = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };

    // ---- flames: crossed tongue cards round the brazier
    const card = new THREE.InstancedBufferGeometry();
    card.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    card.setIndex([0, 1, 2, 0, 2, 3]);
    // 7 great body tongues, 11 dynamic licks round the brazier rim, 6 low incandescent core sheets
    const cardA = new Float32Array(FLAMES * 4), seedA = new Float32Array(FLAMES * 3);
    for (let i = 0; i < FLAMES; i++) {
      const kind = i < 7 ? 0 : i < 18 ? 1 : 2;
      const th = rnd() * Math.PI * 2;
      const r = kind === 0 ? 0.25 + rnd() * 0.72 : kind === 1 ? 0.85 + rnd() * 0.9 : rnd() * 0.48;
      const w = kind === 0 ? 2.8 + rnd() * 1.2 : kind === 1 ? 1.25 + rnd() * 0.85 : 2.2 + rnd() * 0.8;
      const h = kind === 0 ? 5.4 + rnd() * 2.2 : kind === 1 ? 3.3 + rnd() * 2.3 : 2.3 + rnd() * 1.0;
      cardA.set([Math.cos(th) * r, Math.sin(th) * r, w, h], i * 4);
      seedA.set([rnd(), rnd(), (rnd() - 0.5) * (kind === 1 ? 1.55 : 1.0)], i * 3);
    }
    card.setAttribute("aCard", new THREE.InstancedBufferAttribute(cardA, 4));
    card.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seedA, 3));
    card.instanceCount = FLAMES;
    const flameMat = new THREE.ShaderMaterial({
      vertexShader: FLAME_VERT, fragmentShader: FLAME_FRAG, uniforms: this.fu,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    flameMat.name = "hb_pharos_flames";
    this.flames = new THREE.Mesh(card, flameMat);
    this.flames.frustumCulled = false;
    this.flames.renderOrder = 11;
    this.flames.name = "pharos-flames";

    // ---- embers (v3 allocates none, but still draws their seeds: `rnd` is one sequence, so the sparks below keep theirs)
    const eSeed = this.woodblock ? null : new Float32Array(EMBERS * 4);
    for (let i = 0; i < EMBERS * 4; i++) { const v = rnd(); if (eSeed) eSeed[i] = v; }
    if (eSeed) {
      const eg = new THREE.BufferGeometry();
      eg.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(EMBERS * 3), 3));
      eg.setAttribute("aSeed", new THREE.Float32BufferAttribute(eSeed, 4));
      const emberMat = new THREE.ShaderMaterial({
        vertexShader: EMBER_VERT, fragmentShader: EMBER_FRAG, uniforms: this.fu,
        transparent: true, depthWrite: false, fog: false,
        blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      });
      emberMat.name = "hb_pharos_embers";
      this.embers = new THREE.Points(eg, emberMat);
      this.embers.frustumCulled = false;
      this.embers.renderOrder = 11;
    }

    if (this.woodblock) {
      // ---- v3 night embers: a sparse amber-gold stream out of the cupola into the smoke (alpha-blended under its cap)
      const wg = new THREE.BufferGeometry();
      const wSeed = new Float32Array(WB_EMBER_COUNT * 4);
      for (let i = 0; i < WB_EMBER_COUNT; i++) wSeed.set([i / WB_EMBER_COUNT, rnd(), rnd(), rnd()], i * 4);
      wg.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(WB_EMBER_COUNT * 3), 3));
      wg.setAttribute("aSeed", new THREE.Float32BufferAttribute(wSeed, 4));
      Object.assign(this.eu, {
        uVent: this.fu.uVent, uFireT: this.fu.uFireT, uWind: this.fu.uWind, uPx: this.fu.uPx, uEmberK: { value: 0 },
        uEmberHot: { value: new THREE.Color(WB_EMBER.hot) }, uEmberCool: { value: new THREE.Color(WB_EMBER.cool) },
        uEmberCap: { value: WB_EMBER_CAP }, uWbExposure: woodblockGlobals.uWbExposure,
      });
      const wMat = new THREE.ShaderMaterial({
        vertexShader: EMBER_VERT_WOODBLOCK, fragmentShader: EMBER_FRAG_WOODBLOCK, uniforms: this.eu,
        transparent: true, depthWrite: false, fog: false,
        blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      });
      wMat.name = "hb_pharos_embers_wb";
      this.wbEmbers = new THREE.Points(wg, wMat);
      this.wbEmbers.name = "pharos-embers-wb";
      this.wbEmbers.frustumCulled = false;
      this.wbEmbers.renderOrder = 4;
      this.wbEmbers.visible = false;
    }

    // ---- glow halo
    const glowMat = new THREE.ShaderMaterial({
      vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, uniforms: this.gu,
      transparent: true, depthWrite: false, fog: false,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    glowMat.name = "hb_pharos_glow";
    this.glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), glowMat);
    this.glow.position.copy(glowAt);
    this.glow.frustumCulled = false;
    this.glow.renderOrder = 12;

    // ---- plume (v3: the shared ink ribbon, one program with the Burn and the Mint smoke)
    let pg: THREE.InstancedBufferGeometry, plumeMat: THREE.ShaderMaterial;
    if (this.woodblock) {
      const P = WB_RIBBON_PHAROS;
      this.ribbon = createInkRibbonUniforms(noise, { uWind: this.fu.uWind });
      this.ribbon.uRibbonGrain.value = P.grain;
      this.ribbon.uKarakusa.value = P.karakusa;
      this.ribbon.uEdgeInk.value = P.edgeInk;
      pg = createInkRibbonGeometry([smoke], WB_RIBBON_STRANDS, 977);
      plumeMat = createInkRibbonMaterial(this.ribbon, "hb_pharos_plume_wb");
    } else {
      pg = new THREE.InstancedBufferGeometry();
      pg.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
      pg.setIndex([0, 1, 2, 0, 2, 3]);
      const ps = new Float32Array(PUFFS * 4);
      for (let i = 0; i < PUFFS; i++) ps.set([i / PUFFS, rnd(), rnd(), rnd()], i * 4);
      pg.setAttribute("aSeed", new THREE.InstancedBufferAttribute(ps, 4));
      pg.instanceCount = PUFFS;
      plumeMat = new THREE.ShaderMaterial({
        vertexShader: PLUME_VERT, fragmentShader: PLUME_FRAG, uniforms: this.pu,
        transparent: true, depthWrite: false, depthTest: true,
        blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      });
      plumeMat.name = "hb_pharos_plume";
    }
    this.plume = new THREE.Mesh(pg, plumeMat);
    this.plume.frustumCulled = false;
    this.plume.renderOrder = 3;

    // ---- the fire's light on the lantern, the colonnade and the statue
    this.light = light;
    this.light.position.copy(emitter).add(new THREE.Vector3(0, 2.5, 0));
    this.lightBase.copy(this.light.position);

    this.group.name = "pharos-fire";
    this.group.add(this.flames);
    if (this.embers) this.group.add(this.embers);
    this.group.add(this.glow, this.plume);
    if (this.wbEmbers) this.group.add(this.wbEmbers);
  }

  /** Share the beam's uniforms with the plume (05-P7a): the shaft lights the smoke it passes under. */
  bindBeam(u: { uBeamPos: THREE.IUniform<THREE.Vector3>; uBeamAngle: THREE.IUniform<number>; uBeamLight: THREE.IUniform<THREE.Color> }): void {
    for (const m of this.ribbon ? [this.pu, this.ribbon] : [this.pu]) { m.uBeamPos = u.uBeamPos; m.uBeamAngle = u.uBeamAngle; m.uBeamLight = u.uBeamLight; }
  }

  /** Per frame. Returns nothing; read `flicker` after. */
  update(dt: number, s: FireState, u: WorldUniforms, camera: THREE.PerspectiveCamera, viewportH: number): void {
    if (!s.reduced) { this.t += dt; this.smokeT += dt; }
    const t = this.t;
    // layered flicker (no randomness: deterministic, smooth)
    const fl = s.reduced ? 1 : 1 + 0.09 * Math.sin(t * 7.3) + 0.06 * Math.sin(t * 13.1 + 1.3) + 0.05 * Math.sin(t * 2.9 + 0.4) + 0.04 * Math.sin(t * 23.7);
    this.flicker = fl;
    const lvl = THREE.MathUtils.clamp(s.level, 0, 1);
    const night = u.uNight.value;
    // tint relative to the steady lamp: golden → amber → red flames
    this.tint.setRGB(s.lamp.r / this.base.r, s.lamp.g / this.base.g, s.lamp.b / this.base.b);
    this.fu.uTint.value.copy(this.tint);
    this.fu.uFireT.value = t;
    this.fu.uLevel.value = lvl;
    // flames: bright enough to read in sunlight, hot by night (the core goes white-gold, the body stays orange)
    this.fu.uGain.value = (1.1 + 0.9 * night) * fl;
    this.fu.uWind.value.set(s.windTo[0], s.windTo[1], s.wind, 0);
    this.fu.uPx.value = viewportH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    this.flames.visible = lvl > 0.01;
    if (this.embers) this.embers.visible = lvl > 0.01 && !s.reduced;

    // glow halo: constant-ish screen size, mostly a night read
    const dist = camera.position.distanceTo(this.glow.position);
    this.gu.uSize.value = THREE.MathUtils.clamp(dist * 0.085, 14, 80);
    this.gu.uCol.value.setRGB(1.0, 0.55, 0.2).multiply(this.tint);
    // close up the flames carry the light themselves: the halo eases off so it never reads as a bulb
    this.gu.uK.value = lvl * fl * (0.03 + 0.75 * night) * (0.3 + 0.7 * THREE.MathUtils.smoothstep(dist, 60, 260));
    this.glow.visible = lvl > 0.01;

    // the light: warm on the stone, stronger at night (by day the sun washes it out)
    this.light.color.setRGB(1.0, 0.58, 0.24).multiply(this.tint);
    // firelight dances on the tholos colonnade, dome underside and Helios statue
    this.light.intensity = lvl * fl * fl * (7 + 21 * night);
    if (!s.reduced) this.light.position.set(this.lightBase.x + Math.sin(t * 5.3) * 0.45, this.lightBase.y + Math.sin(t * 3.9) * 0.35, this.lightBase.z + Math.cos(t * 4.5) * 0.45);

    const duskNight = THREE.MathUtils.smoothstep(night, 0.20, 0.88);
    const banked = THREE.MathUtils.clamp(s.banked ?? 0, 0, 1) * (1 - lvl);
    if (this.woodblock) this.updateWoodblockSmoke(dt, s.reduced, night, lvl, fl, banked, duskNight);
    else {
      // plume: airy sunlit silver-white wood smoke by day, lushly lit from underneath by fire at dusk/night
      this.pu.uSmokeT.value = this.smokeT;
      const lit = this.pu.uLit.value, shade = this.pu.uShade.value, sunRim = this.pu.uSunRim.value, tc = this.tmp;
      const sun = u.uSunColor.value;
      const sunL = 0.2126 * sun.r + 0.7152 * sun.g + 0.0722 * sun.b;
      const sr = sun.r * 0.38 + sunL * 0.62, sg = sun.g * 0.38 + sunL * 0.62, sb = sun.b * 0.38 + sunL * 0.62;
      lit.copy(u.uHemiSky.value).add(tc.setRGB(sr, sg, sb).multiplyScalar(0.22)).multiply(tc.setRGB(0.94, 0.94, 0.95));
      shade.copy(u.uHemiSky.value).multiplyScalar(0.54).add(tc.copy(u.uHemiGround.value).multiplyScalar(0.28)).multiply(tc.setRGB(0.76, 0.78, 0.83));
      sunRim.setRGB(sr, sg, sb).multiplyScalar(0.22 * (1 - night));
      this.pu.uFireUnder.value.setRGB(1.0, 0.46, 0.14).multiply(this.tint).multiplyScalar(lvl * fl * (0.04 + 1.68 * duskNight));
      // banked (05-P4): a thin grey wisp at about a third of the column's opacity, half its girth
      this.pu.uOpacity.value = lvl * (0.48 - 0.18 * night) + banked * 0.16;
      this.pu.uPlumeScale.value = THREE.MathUtils.lerp(1, 0.5, banked / Math.max(banked + lvl, 1e-3));
    }
    if (this.wbEmbers) {
      // honest PSI: only a lit reading sparks (the boot level eases from 1, so it alone would flash unknown PSI)
      const k = s.psiLit === true ? emberStrength(lvl, night, s.reduced) : 0;
      this.eu.uEmberK.value = k;
      this.wbEmbers.visible = k > 0.01;
    }
    this.plume.visible = lvl > 0.01 || banked > 0.01;
  }

  /**
   * v3: the ink ribbon's tones (day ivory / pale sumi → dusk soot-amber → night cool sumi), its Law 4 ceiling, the
   * stroke's sculpted shape (banked: the lead alone, half its girth), the flow clock (eased to a halt under reduced
   * motion) and the fire's breath in the young belly (the coal amber × the PSI tint: an alarm still reddens it).
   */
  private updateWoodblockSmoke(dt: number, reduced: boolean, night: number, lvl: number, fl: number, banked: number, duskNight: number): void {
    const R = this.ribbon!, P = WB_RIBBON_PHAROS, t = inkRibbonTones(this.smokeTone, night);
    R.uRibbonLit.value.copy(t.lit);
    R.uRibbonShade.value.copy(t.shade);
    R.uRibbonInk.value.copy(t.ink);
    R.uRibbonCap.value.set(INK_RIBBON_DAY_CAP, ribbonNightK(night));
    // a printed stroke by day, a quiet breath by night; banked a thin sumi wisp
    R.uOpacity.value = lvl * THREE.MathUtils.lerp(0.66, 0.5, night) + banked * 0.34;
    const thin = THREE.MathUtils.lerp(1, 0.5, banked / Math.max(banked + lvl, 1e-3));
    R.uRibbonShape.value.set(P.rise, P.drift, P.lean, P.sway * thin);
    R.uRibbonWidth.value.set(P.root * thin, P.crown * thin, P.spread, P.east);
    R.uRibbonFlow.value.copy(this.ribbonClock.advance(dt, !reduced, P.rate, P.rise + 0.5 * P.drift));
    R.uRibbonUnder.value.copy(this.ribbonUnder).multiply(this.tint).multiplyScalar(lvl * fl * (0.02 + 0.24 * duskNight));
    (this.plume.geometry as THREE.InstancedBufferGeometry).instanceCount = banked > lvl ? 1 : WB_RIBBON_STRANDS;
  }

  dispose(): void {
    for (const o of [this.flames, this.embers, this.glow, this.plume, this.wbEmbers]) {
      if (!o) continue;
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }
}
