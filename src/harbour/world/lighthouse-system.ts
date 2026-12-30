import * as THREE from "three";
import { LIGHTHOUSE_URL } from "../engine/prefetch";
import { mergeStaticMeshes } from "../engine/static-merge";
import type { EngineContext, FrameState, WorldSystem } from "../engine/types";
import { acquireFxTextures, type FxTextures } from "../ocean/textures";
import { PharosFire } from "../beam/fire";
import { FLAME_FRAG_WOODBLOCK } from "../beam/shaders/flame";
import { WB_BEACON_CORE } from "./woodblock-palette";
import { getBeamUniforms, type BeamUniforms } from "../beam/uniforms";
import { BEAM_LIGHT_GLSL, beamLightUniforms } from "../beam/beam-light-glsl";
import { getHarbourMaterials } from "./materials";
import { archipelagoHandoff } from "./archipelago-system";
import { limewash } from "./limewash";
import { getLightsStore } from "../lights/lights-service";
import { LAMP_WAVE_SPREAD, lampGlow, lampWaveUniforms } from "../lights/lamp-wave";
import { WOODBLOCK_OBJECT_IDS } from "./shaders/woodblock";
import type { WoodblockMaterials } from "./woodblock-materials";
import type { TideStone } from "./tide-stone";

export { LIGHTHOUSE_URL };
/** P0-06: the courtyard braziers' coal glow: amber (H 36.7°), outside the One Scarlet (was #FF7424, H 20°, an alarm-band orange). */
export const COURTYARD_COAL = "#f0b860";

/**
 * THE PHAROS OF ALEXANDRIA (D15/D16): the three-tier tower (scripts/harbour/blender/pharos), the beacon fire
 * in its tholos and the polished bronze mirror that throws the beam.
 *
 * 'lighthouse' service for the beam owner and the UI.
 * Heading convention = layout headings: the beam points along (sin h, 0, cos h). The mirror node is turned
 * so its +Z (the beam) points along that world heading whatever the tower's own rotation.
 */
export interface LighthouseService {
  /** Tower foot (world). */
  readonly position: THREE.Vector3;
  /** Fire / mirror centre: the beam origin (world). */
  readonly lanternPosition: THREE.Vector3;
  /** Current beam heading, radians. */
  sweepAngle(): number;
  /** Seconds per full revolution (PSI rhythm). */
  readonly period: number;
  readonly lit: boolean;
  /** Continuous lantern level 0..1 (the beam fades with it instead of snapping at lit > 0.5). */
  readonly litLevel: number;
  /** The fire's flicker (≈0.75..1.2): the beam and the mirror breathe with it. */
  readonly flicker?: number;
  setSweep(seconds: number): void;
  setLit(lit: boolean): void;
  /** 0..1 lantern level, for a fade instead of a cut (readings binder). */
  setLitLevel?(v: number): void;
  /** Reduced motion: hold the beam at a fixed heading (radians); null resumes the sweep. */
  hold?(heading: number | null): void;
  /** Lantern glow colour (PSI 3-step lamp). */
  setLampColor?(c: THREE.ColorRepresentation): void;
  /**
   * v3 woodblock beacon glass: PSI band colour, eased lit level 0..1, day caution share 0..1 and the
   * sweep-facing day flash 0..1 (the reading binder drives it; unknown/stale PSI fades the glass dark).
   */
  setLens?(color: THREE.ColorRepresentation, litLevel: number, dayAlert: number, dayFlash: number): void;
  /**
   * P3-B the Tide-Stone's DOM twin (tide-stone.ts tideStoneSummary): what the seaward tablet carves right now (the 30-day
   * PSI record, its methodology breaks and the days this browser watched), or why it is blank.
   */
  tideStoneText?(): string;
}


/** The steady lamp (PSI 3-step 0); amber / red are tints relative to it. */
const STEADY_LAMP = new THREE.Color(1.0, 0.86, 0.62);
/** v3 beacon glass: warm steady lamp tint at boot (the reading binder replaces it with the live PSI band). */
const LENS_STEADY = "#FFE0A8";
/** Cap of the v3 woodblock lens body below the finished beacon (~0.685), keeping the PSI glass legible. */
const PHAROS_LENS_CAP = 0.6;
/**
 * D1=B the PSI lens core (v3 woodblock beacon glass): a small view-facing core (`focus`: smoothstep of n·V, the central
 * ~quarter of the lens radius at full strength) printed AFTER the glass's 0.60 B housing clamp, at the exposed linear
 * max channel `m` = WB_BEACON_CORE.m (2.6). The glass writes col ÷ uWbExposure and the composite multiplies it back,
 * so the core lands on screen exactly as written; the ADD bloom only lifts it, and wbSoftclip3's m > 1.2 rolloff prints
 * it on WB_FINISHED_BEACON (Y 0.853 at m 2.6, ≤ 0.876 at any m), above the beam shaft's 0.92 B rung. Night only
 * (`night`: smoothstep of uNight) and strictly on a lit PSI reading: unknown, untried or stale PSI keeps it dark.
 */
export const PHAROS_CORE = { m: WB_BEACON_CORE.m, focus: [0.55, 0.85], night: [0.15, 0.8] } as const;

/**
 * P2-10 the Fresnel drum on the beacon glass: stepped leaded rings (`ringM` metres apart about the lantern height) whose
 * upper lips catch the fire from above (BEAM_LIGHT_GLSL hbPharosFire, so dusk / night only and in the PSI band colour) in
 * three brass steps, brightest where the glass faces the swinging beam and at the drum's rim. Strictly on a lit PSI
 * reading (uPharosDrum = 0 otherwise); added before the 0.60 B housing clamp, so it never lifts the glass past its rung;
 * rings finer than a pixel settle to their mean (fwidth, in uniform control flow). No new light, no new program.
 */
export const PHAROS_DRUM = { ringM: 0.42, lipMean: 0.34, brass: [1.0, 0.84, 0.56], gain: 0.55 } as const;
const PHAROS_DRUM_GLSL = /* glsl */ `
vec3 hbDrumCatch(vec3 p, vec3 n, vec3 V) {
  float rings = (p.y - uBeamPos.y) / ${PHAROS_DRUM.ringM.toFixed(2)};
  float rw = fwidth(rings) + 1e-4;
  float band = fract(rings);
  float lip = smoothstep(0.52 - rw, 0.52 + rw, band) * (1.0 - smoothstep(0.86 - rw, 0.86 + rw, band));
  lip = mix(lip, ${PHAROS_DRUM.lipMean.toFixed(2)}, smoothstep(0.25, 0.5, rw));
  vec2 bd = vec2(cos(uBeamAngle), sin(uBeamAngle));
  float az = max(dot(normalize(n.xz + vec2(1e-4, 0.0)), bd), 0.0);
  float rim = 1.0 - clamp(dot(n, V), 0.0, 1.0);
  return hbPharosFire(p, n) * vec3(${PHAROS_DRUM.brass.map((v) => v.toFixed(2)).join(", ")}) * lip * (0.35 + 0.65 * floor(az * 3.0 + 0.5) / 3.0) * (0.55 + 0.45 * rim);
}
`;

/** The core's exposed linear colour: the PSI band colour at max channel `m` × `gate` (0 = dark); written into `out`. */
export function pharosCoreColor(out: THREE.Color, lens: THREE.Color, gate: number): THREE.Color {
  const max = Math.max(lens.r, lens.g, lens.b);
  const k = max > 1e-6 && gate > 0 ? (PHAROS_CORE.m * Math.min(gate, 1)) / max : 0;
  return out.setRGB(lens.r * k, lens.g * k, lens.b * k);
}

export class LighthouseSystem implements WorldSystem {
  readonly name = "lighthouse";
  private root: THREE.Object3D | null = null;
  private mirror: THREE.Object3D | null = null;
  private phase = 0;
  private period = 12;
  private level = 1;
  private readonly lampCol = STEADY_LAMP.clone();
  private held: number | null = null;
  private fire: PharosFire | null = null;
  private fx: FxTextures | null = null;
  private readonly light = new THREE.PointLight(0xff9a40, 0, 120, 1.15);
  /** Firelight thrown up onto the crowning statue (the dome hides it from the fire; the plume carries it). */
  private readonly upLight = new THREE.PointLight(0xff9a40, 0, 26, 2);
  private readonly statueAt = new THREE.Vector3();
  private ember: THREE.MeshBasicMaterial | null = null;
  private mirrorMat: THREE.MeshStandardMaterial | null = null;
  /** v3 woodblock emissive beacon glass driven by the live PSI band (readings binder). */
  private lensMat: THREE.ShaderMaterial | null = null;
  private lensGlass: THREE.Mesh | null = null;
  private readonly lensColor = new THREE.Color(LENS_STEADY);
  private lensLit = 1;
  private lensAlert = 0;
  private lensFlash = 0;
  /** Decorative courtyard brazier coal beds: dark charcoal by day & at arrival beat, glowing ember with the lamp wave. */
  private courtyardEmberMat: THREE.MeshStandardMaterial | null = null;
  private readonly position = new THREE.Vector3();
  private readonly lantern = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private bu: BeamUniforms | null = null;
  /** 05-P4 the banked fire: the mirror's resting heading, its authored tilt, the keeper's vigil lamp. */
  private restH: number | null = null;
  private mirrorTilt0 = 0;
  private vigil = -1;
  private vigilOn = false;
  private brazierIds: number[] = [];
  private emberT = 0;
  /** v3 woodblock press: sparks and the mirror's sun glint follow the readings' PSI honestly (lit === true only). */
  private woodblock = false;
  /**
   * P3-B the Tide-Stone (tide-stone.ts; woodblock only: v1/v2 keep the plain dressed tablet). It loads lazily from the
   * port-monuments chunk the archipelago has already loaded at v3 init (port-monuments.ts re-exports it): never in the
   * harbour-app chunk, never a chunk of its own.
   */
  private tideStone: TideStone | null = null;
  private disposed = false;
  /** Meshes merged here (tower + statue): no cached GLB owns their geometry. */
  private merged: THREE.Mesh[] = [];
  /** The shared woodblock cache the patched lens program must be evicted from. */
  private wbMats: WoodblockMaterials | null = null;

  async init(ctx: EngineContext): Promise<void> {
    const gone = () => this.disposed || !!ctx.signal?.aborted;
    // the fire's light joins the scene before the first frame, so no material recompiles when the tower lands
    this.light.castShadow = false;
    this.light.name = "pharos-fire-light";
    this.upLight.castShadow = false;
    this.upLight.name = "pharos-statue-light";
    ctx.scene.add(this.light, this.upLight);
    // deterministic start phase from the wall clock, so every viewer sees the same sweep
    this.phase = ((Date.now() / 1000) % this.period) / this.period;
    ctx.services.set("lighthouse", this.service());

    const layout = ctx.services.get("layout");
    const ground = ctx.services.get("ground");
    const gltf = await ctx.assets.gltf(LIGHTHOUSE_URL);
    if (gone()) return;
    const root = gltf.scene;
    getHarbourMaterials(ctx).apply(root);

    const lm = layout?.landmarks.find((l) => l.id === "pharos");
    const place = layout?.pharos;
    const [x, ly, z] = place?.position ?? lm?.position ?? [0, 0, 0];
    // the layout's height is authored ground level; the height field is only a fallback
    const y = place || lm ? ly : (ground?.heightAt(x, z) ?? 0);
    root.position.set(x, y, z);
    root.rotation.y = place?.rotationY ?? lm?.headingRad ?? 0;
    root.name = "harbour-lighthouse";
    ctx.scene.add(root);
    root.updateMatrixWorld(true);
    this.root = root;
    this.position.set(x, y, z);
    this.bu = getBeamUniforms(ctx);
    this.bu.uPharosAxis.value.set(x, y, z, 0);

    const node = (n: string) => root.getObjectByName(n);
    this.mirror = node("mirror") ?? null;
    this.mirrorTilt0 = this.mirror?.rotation.x ?? 0;
    // E05 caster audit: the turning mirror is a small moving part and casts no shadow (its disc never did; its frame threw
    // a sweeping blot ~250 m off the tower and kept the still map re-rendering, world/shadow-casters.ts)
    this.mirror?.traverse((o) => { o.castShadow = false; });
    const at = (n: string, fallbackY: number) => {
      const o = node(n);
      return o ? o.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(x, y + fallbackY, z);
    };
    this.lantern.copy(at("lantern", 88));
    // the keeper's vigil lamp (05-P4): a cool pinprick low in the lantern, lit only while the fire is banked
    const lights = getLightsStore(ctx);
    // on a hook beside the brazier, on the side the overview looks from (+x, +z)
    this.vigil = lights.add("vigil", [this.lantern.x + 1.8, this.lantern.y + 1.1, this.lantern.z + 2.4]);
    lights.setOn(this.vigil, false);
    // Decorative courtyard braziers (follow the lamp wave & uLampArrive, never analytic, never tied to PSI fire)
    for (let i = 0; i < 4; i++) {
      const bn = node(`brazier_${i}`);
      if (bn) this.brazierIds.push(lights.add("brazier", bn.getWorldPosition(new THREE.Vector3())));
    }
    this.statueAt.copy(at("smoke_emitter", 96));

    // ember bed + polished mirror + courtyard brazier coals: own materials (the port leaves unknown names alone)
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material)) return;
      const name = mesh.material.name;
      if (mesh.name === "courtyard_embers" || mesh.name.startsWith("courtyard_embers")) {
        // Dark charred coal by day and at arrival beat (uLampArrive = 0); driven by lampGlow() in update().
        this.courtyardEmberMat ??= new THREE.MeshStandardMaterial({
          color: new THREE.Color("#22140F"), roughness: 0.92, metalness: 0.04,
          emissive: new THREE.Color(COURTYARD_COAL), emissiveIntensity: 0,
        });
        this.courtyardEmberMat.name = "hb_pharos_courtyard_embers";
        mesh.material = this.courtyardEmberMat;
        mesh.castShadow = false;
      } else if (name.startsWith("hb_fire")) {
        this.ember ??= new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 1.6, 0.4), fog: false });
        mesh.material = this.ember;
        mesh.castShadow = false;
      } else if (name.startsWith("hb_mirror")) {
        this.mirrorMat ??= new THREE.MeshStandardMaterial({
          color: new THREE.Color("#D9A35A"), metalness: 0.85, roughness: 0.22, emissive: new THREE.Color(1, 0.6, 0.25), emissiveIntensity: 0,
        });
        this.mirrorMat.name = "hb_pharos_mirror";
        mesh.material = this.mirrorMat;
        mesh.castShadow = false;
      }
    });

    // E03a: the hero's stone prints +6 % (limewash.ts), before the merge copies the colours
    const tower = node("tower") as THREE.Mesh | undefined;
    if (tower?.isMesh) limewash(tower.geometry);
    // the tower and its crowning statue never move (the mirror does): one draw, one shadow draw
    const still = ["tower", "statue"].map(node).filter((o): o is THREE.Mesh => !!(o as THREE.Mesh | undefined)?.isMesh);
    if (still.length === 2 && still[0].parent === still[1].parent && still[0].parent) this.merged = mergeStaticMeshes(still, still[0].parent, "pharos");
    // v3 woodblock press: move static stone/architecture parts onto hb_wb_arch (leaving fire/mirror/courtyard embers intact).
    // legacyColors keeps the Blender kit pattern ids (pharos_v3.py PT: ashlar, plain, boards, tiles…) in _wbpattern
    // before COLOR_0.a becomes clean AO, so the tower carves genuine dressed ashlar courses (recoverPatternIds)
    const wbMats = this.wbMats = archipelagoHandoff(ctx)?.materials ?? null;
    let tide: Promise<void> | null = null;
    if (wbMats) {
      const skip = new Set<THREE.Material | null>([this.ember, this.mirrorMat, this.courtyardEmberMat]);
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || Array.isArray(mesh.material) || skip.has(mesh.material)) return;
        wbMats.apply(mesh, { legacyColors: true, preserveCastShadow: true });
      });
      // The turning mirror (and its hb_opaque frame) stays shadowless across the woodblock swap: the tower keeps casting.
      this.mirror?.traverse((o) => { o.castShadow = false; });
      this.bindLensGlass(wbMats, root, this.bu);
      // the Tide-Stone loads alongside the fx textures, so its program is bound before the first frame
      const tablet = node("tide_stone");
      if (tablet) tide = import("./port-monuments").then((m) => { if (!this.disposed) this.tideStone = m.TideStone.attach(wbMats, tablet); }, (e) => {
        console.warn("[harbour] Tide-Stone unavailable: the tablet stays plain", e);
      });
    }

    const fx = await acquireFxTextures(ctx);
    if (gone()) { fx.release(); return; }
    this.fx = fx;
    await tide;
    if (gone()) return;
    // v3 woodblock press: the smoke prints as stepped ink-wash wisps (v2 keeps its plume program)
    this.woodblock = ctx.services.get("layout")?.version === 3;
    this.fire = new PharosFire(at("fire_emitter", 87.5), at("smoke_emitter", 96), this.lantern, this.fx.noise, this.light,
      { woodblock: this.woodblock });
    this.fire.bindBeam(getBeamUniforms(ctx));
    // v3: the steady flame's cool stops sit outside the One Scarlet (amber, H >= 36°); the PSI tint still reddens an alarm
    if (this.woodblock) {
      this.fire.group.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
        if (m?.name === "hb_pharos_flames") { m.fragmentShader = FLAME_FRAG_WOODBLOCK; m.needsUpdate = true; }
      });
    }
    ctx.scene.add(this.fire.group);
  }

  private service(): LighthouseService {
    const sys = { get: () => this };
    return {
      position: this.position,
      lanternPosition: this.lantern,
      sweepAngle: () => sys.get().phase * Math.PI * 2,
      get period() { return sys.get().period; },
      get lit() { return sys.get().level > 0.5; },
      get litLevel() { return sys.get().level; },
      get flicker() { return sys.get().fire?.flicker ?? 1; },
      setSweep: (s: number) => { if (Number.isFinite(s) && s > 0.5) sys.get().period = s; },
      setLit: (lit: boolean) => { sys.get().level = lit ? 1 : 0; },
      setLitLevel: (v: number) => { sys.get().level = THREE.MathUtils.clamp(v, 0, 1); },
      hold: (heading: number | null) => { sys.get().held = heading; },
      setLampColor: (c: THREE.ColorRepresentation) => { sys.get().lampCol.set(c); },
      setLens: (color: THREE.ColorRepresentation, litLevel: number, dayAlert: number, dayFlash: number) => {
        const s = sys.get();
        s.lensColor.set(color);
        s.lensLit = THREE.MathUtils.clamp(Number.isFinite(litLevel) ? litLevel : 0, 0, 1);
        s.lensAlert = THREE.MathUtils.clamp(Number.isFinite(dayAlert) ? dayAlert : 0, 0, 1);
        s.lensFlash = THREE.MathUtils.clamp(Number.isFinite(dayFlash) ? dayFlash : 0, 0, 1);
      },
      tideStoneText: () => sys.get().tideStone?.text() ?? "Tide-Stone: a plain dressed tablet (carved in the woodblock harbour only).",
    };
  }

  /**
   * The v3 Pharos beacon glass: a faceted woodblock-emissive lantern lens seated in the tholos brazier, driven by
   * the reading binder's PSI band colour, lit level and day flash. The shader patch adds a display-linear PSI term
   * (uPharosLens) independent of the night window-glow gate, so the glass can flash by day and go dark when PSI is
   * unknown or stale. It shares the woodblock program's MRT/ink path and the tier-generation cache.
   */
  private bindLensGlass(wbMats: WoodblockMaterials, root: THREE.Object3D, bu: BeamUniforms): void {
    const mat = wbMats.surface("emissive", {
      key: "pharos-beacon-glass", base: new THREE.Color("#3B3A33"),
      emissive: new THREE.Color(0, 0, 0), role: "lantern",
      objectId: WOODBLOCK_OBJECT_IDS.pharos,
    });
    mat.name = "hb_pharos_lens_wb";
    mat.uniforms.uWbEmissiveCap = { value: PHAROS_LENS_CAP };
    // the PSI lens is no decorative lantern: its own uWbIsLantern 0 keeps the lamp wave and its arrival beat (waveG,
    // uLampArrive) off the glass, which answers the reading alone (uPharosLens / uPharosCore) and the night clock
    mat.uniforms.uWbIsLantern = { value: 0 };
    mat.uniforms.uPharosLens = { value: new THREE.Color(0, 0, 0) };
    mat.uniforms.uPharosCore = { value: new THREE.Color(0, 0, 0) };
    // P2-10 the Fresnel drum's ring catch: the beam's light chunk (its uniforms shared with the shaft), gated on a lit PSI
    mat.uniforms.uPharosDrum = { value: 0 };
    Object.assign(mat.uniforms, beamLightUniforms(bu));
    const src = mat.fragmentShader;
    const declared = src.replace("uniform float uWbIsLantern;", `uniform float uWbIsLantern;\nuniform vec3 uPharosLens, uPharosCore;\nuniform float uPharosDrum;\n${BEAM_LIGHT_GLSL}\n${PHAROS_DRUM_GLSL}`);
    const body = declared.replace(
      "col = mix(col, col * 0.35, glow) + e * uWbExposure;",
      "col = mix(col, col * 0.35, glow) + e * uWbExposure + uPharosLens + hbDrumCatch(vWbWorld, n, V) * uPharosDrum;",
    );
    // the D1=B core joins after the housing's Law 4 clamp (so the 0.60 B cap never holds it under the shaft)
    const rung = "col = body * mix(1.0, min(1.0, room / max(wbLuma(body), 1e-4)), glow) + veil;";
    const patched = body.replace(rung, `${rung}
  col = max(col, uPharosCore * smoothstep(${PHAROS_CORE.focus[0].toFixed(2)}, ${PHAROS_CORE.focus[1].toFixed(2)}, dot(n, V)));`);
    if (declared === src || body === declared || patched === body) throw new Error("Pharos lens shader patch failed");
    mat.fragmentShader = patched;
    mat.needsUpdate = true;
    this.lensMat = mat;
    const local = root.worldToLocal(this.lantern.clone());
    const glass = new THREE.Mesh(new THREE.SphereGeometry(1.35, 14, 10), mat);
    glass.name = "beacon_glass";
    glass.position.set(local.x, local.y - 0.65, local.z);
    glass.castShadow = false;
    glass.receiveShadow = false;
    root.add(glass);
    this.lensGlass = glass;
  }

  update(frame: FrameState, ctx: EngineContext): void {
    this.phase = this.held != null ? (((this.held / (Math.PI * 2)) % 1) + 1) % 1 : (this.phase + frame.delta / this.period) % 1;
    const h = this.phase * Math.PI * 2;
    if (!this.root) return;
    // banked (05-P4): the PSI is unlit (only ever set by the readings binder after the PSI was tried, so the
    // boot SYNCING state keeps its lit default): the mirror comes to rest, turned down, and stops sweeping
    const banked = 1 - this.level;
    if (banked > 0.02 && this.restH == null) this.restH = h;
    else if (banked <= 0.02) this.restH = null;
    const mh = this.restH == null ? h : h + banked * Math.atan2(Math.sin(this.restH - h), Math.cos(this.restH - h));
    // the mirror throws the beam along world heading h (its node sits under the tower's own rotation)
    if (this.mirror) {
      this.mirror.rotation.y = mh - this.root.rotation.y;
      this.mirror.rotation.x = this.mirrorTilt0 + 0.3 * banked;
    }
    const lightsSvc = ctx.services.get("lights");
    const vigilOn = banked > 0.6;
    if (lightsSvc && this.vigil >= 0 && vigilOn !== this.vigilOn) { this.vigilOn = vigilOn; lightsSvc.setOn(this.vigil, vigilOn); }

    const life = ctx.services.get("life");
    const reduced = ctx.services.get("motion")?.reduced ?? false;
    const night = ctx.uniforms.uNight.value;
    // honest PSI (v3): the boot level starts at 1 and eases, so an unknown / untried / stale reading must not spark,
    // glint or light the lens core on it; only a reading that says lit does (banked smoke and the ember bed stay as they are)
    const psiLit = ctx.services.get("readings")?.psi?.lit === true;
    this.tideStone?.update(frame.delta, ctx.services.get("model"), undefined, reduced);
    if (this.lensMat) {
      const nightK = THREE.MathUtils.clamp(Number.isFinite(night) ? night : 0, 0, 1);
      const day = 1 - nightK;
      const gain = this.lensLit * (0.5 - 0.15 * day + this.lensAlert * (0.18 + 0.42 * this.lensFlash));
      (this.lensMat.uniforms.uPharosLens.value as THREE.Color).copy(this.lensColor).multiplyScalar(gain);
      const coreGate = psiLit ? this.lensLit * THREE.MathUtils.smoothstep(nightK, PHAROS_CORE.night[0], PHAROS_CORE.night[1]) : 0;
      pharosCoreColor(this.lensMat.uniforms.uPharosCore.value as THREE.Color, this.lensColor, coreGate);
      // the drum's ring catch: strictly on a lit PSI reading (hbPharosFire keeps it to dusk / night and the fire's level)
      this.lensMat.uniforms.uPharosDrum.value = psiLit ? this.lensLit * PHAROS_DRUM.gain : 0;
    }
    // arrival kindling (camera lane, via the beam service): the fire grows to its true level
    const intro = ctx.services.get("beam")?.introScale ?? 1;
    const level = this.level * intro;
    if (this.fire) {
      const resY = ctx.uniforms.uResolution?.value?.y ?? 0;
      const vh = (resY > 1 ? resY : ctx.renderer.domElement.height) || 1000;
      this.fire.update(frame.delta, { level, banked, lamp: this.lampCol, windTo: life?.windTo ?? [0.84, -0.54], wind: life?.wind ?? 0.35, reduced, psiLit }, ctx.uniforms, ctx.camera, vh);
    }
    const fl = this.fire?.flicker ?? 1;
    const tint = this.tmp.set(this.lampCol.r / STEADY_LAMP.r, this.lampCol.g / STEADY_LAMP.g, this.lampCol.b / STEADY_LAMP.b);
    // the statue's uplight stands on the viewer's side of the dome, so the gilding always catches the fire
    {
      const cam = ctx.camera.position;
      const dx = cam.x - this.statueAt.x, dz = cam.z - this.statueAt.z, l = Math.hypot(dx, dz) || 1;
      this.upLight.position.set(this.statueAt.x + (dx / l) * 5.5, this.statueAt.y + 0.5, this.statueAt.z + (dz / l) * 5.5);
      this.upLight.color.setRGB(1.0, 0.58 * tint.y, 0.24 * tint.z);
      this.upLight.intensity = level * fl * 60 * night;
    }
    if (this.ember) {
      this.ember.color.setRGB(3 * tint.x, 0.85 * tint.y, 0.14 * tint.z).multiplyScalar(level * fl * (0.6 + 0.6 * night));
      // the banked ember bed: a dull brown-grey glow with a whisper of warmth (never the red alarm hue),
      // breathing slowly; reduced motion holds it
      if (!reduced) this.emberT += frame.delta;
      const breathe = reduced ? 1 : 0.85 + 0.15 * Math.sin(this.emberT * 0.9);
      const eb = banked * breathe * (0.35 + 0.65 * night);
      this.ember.color.r += 0.13 * eb; this.ember.color.g += 0.07 * eb; this.ember.color.b += 0.045 * eb;
    } else if (!reduced && this.courtyardEmberMat) {
      this.emberT += frame.delta;
    }
    // Decorative courtyard brazier coal beds: follow the lamp wave & arrival beat (dark by day, golden hour & uLampArrive = 0)
    if (this.courtyardEmberMat) {
      const g = ctx.uniforms.uWindowGlow.value;
      const rank = lightsSvc?.rankOf && this.brazierIds.length > 0 ? Math.max(0, lightsSvc.rankOf(this.brazierIds[0])) : 0.09;
      const waveGlow = lampGlow(g, rank, reduced ? 0 : LAMP_WAVE_SPREAD, lampWaveUniforms.uLampArrive.value);
      const coalGate = THREE.MathUtils.smoothstep(g, 0.45, 0.85);
      const coalBreath = reduced ? 1 : 0.92 + 0.08 * Math.sin(this.emberT * 2.8);
      this.courtyardEmberMat.emissiveIntensity = waveGlow * coalGate * 1.15 * coalBreath;
    }
    // 05-P5 firelight down the tower, triton and Helios flares (kit shader, beam-light-glsl.ts hbPharosFire)
    if (this.bu) {
      this.bu.uPharosFire.value.set(1.0 * tint.x, 0.6 * tint.y, 0.26 * tint.z, THREE.MathUtils.smoothstep(night, 0.15, 0.8));
      const k = level * fl;
      this.bu.uPharosFire.value.x *= k; this.bu.uPharosFire.value.y *= k; this.bu.uPharosFire.value.z *= k;
    }

    // the mirror: it glows with the fire it gathers, and flashes when it swings to face the viewer (the
    // day read of the rhythm: a sun glint once per revolution)
    if (this.mirrorMat) {
      const cam = ctx.camera.position;
      const tx = cam.x - this.lantern.x, tz = cam.z - this.lantern.z;
      const l = Math.hypot(tx, tz) || 1;
      const facing = Math.max(0, (Math.sin(h) * tx + Math.cos(h) * tz) / l);
      const glint = this.woodblock && !psiLit ? 0 : Math.pow(facing, 24);
      this.mirrorMat.emissive.setRGB(1.0, 0.45 * tint.y, 0.14 * tint.z);
      // polished bronze catching the fire (warm, flickering), not a lit white disc
      this.mirrorMat.emissiveIntensity = level * (fl * fl * (0.15 + 0.5 * night) + glint * (6 + 6 * (1 - night)));
    }
  }

  dispose(ctx: EngineContext): void {
    if (this.disposed) return;
    this.disposed = true;
    const lights = ctx.services.get("lights");
    if (lights) {
      if (this.vigil >= 0) lights.remove(this.vigil);
      for (const id of this.brazierIds) lights.remove(id);
    }
    this.brazierIds = [];
    this.vigil = -1;
    if (this.root) ctx.scene.remove(this.root);
    if (this.fire) { ctx.scene.remove(this.fire.group); this.fire.dispose(); }
    ctx.scene.remove(this.light, this.upLight);
    this.light.dispose();
    this.upLight.dispose();
    this.ember?.dispose();
    this.mirrorMat?.dispose();
    for (const mesh of this.merged) mesh.geometry.dispose();
    this.merged = [];
    this.lensGlass?.removeFromParent();
    this.lensGlass?.geometry.dispose();
    this.lensGlass = null;
    // patched in place: left in the shared cache, the next lighthouse would patch it twice
    this.wbMats?.release(this.lensMat);
    this.wbMats = null;
    this.lensMat = null;
    // the Tide-Stone owns its record texture and its patched program (a WoodblockMaterials cache entry no other mesh shares)
    this.tideStone?.dispose();
    this.tideStone = null;
    this.courtyardEmberMat?.dispose();
    this.courtyardEmberMat = null;
    this.fx?.release();
    this.fx = null;
    this.root = this.mirror = null;
    this.fire = null; this.ember = null; this.mirrorMat = null; this.bu = null;
    ctx.services.delete("lighthouse");
  }
}
