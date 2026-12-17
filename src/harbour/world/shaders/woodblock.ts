/**
 * Native Woodblock Renderer v1 — the GLSL3 surface press (v3 archipelago only).
 *
 * Four standalone `ShaderMaterial` programs replace the PBR kit port on the archipelago cells:
 *   hb_wb_arch      Alexandrian stone, plaster, slate and cedar (crest/eave gold rim eligible)
 *   hb_wb_terrain   cliffs, terraces, beaches (strata hatching, no rim)
 *   hb_wb_foliage   umbrella pines, almond blossom, lotus/papyrus massing (thin: no double-sided ink boxing); its
 *                   WB_VEG variant prints the instanced lattice flora (vegetation.glb × archipelago-flora.bin)
 *   hb_wb_emissive  windows, lanterns and civic data fires, capped by NIGHT_LUMINANCE_LADDER (ratios × uWbLadderRef)
 *
 * No MeshStandardMaterial, no Cook-Torrance/GGX and no biplanar splatting: a 4-band mineral tonal ramp
 * (thresholds WOODBLOCK_BANDS, fwidth-stabilised), the key light's real shadow map, the drifting cloud shadow,
 * baked vertex AO (COLOR_0.a), quantised 2-step amber lantern pools from the shared pool texture, a sun-facing
 * cream-gold rim on eligible crests and the DEWS aizuri-e contraction toward Prussian indigo (uAizuriSat).
 *
 * FULL tiers write two attachments (WoodblockMRTPass): location 0 = scene-linear colour (RT0 RGBA16F),
 * location 1 = ink (RT1 RGBA8: rg octahedral view normal, b object id, a packed ink weight + thin + gold + valid).
 * HB_LITE (Low tier) declares the colour attachment only and the composite inks from depth alone.
 *
 * Exposure: post multiplies scene colour by the time-of-day exposure before the woodblock softclip, so these
 * programs divide their pigment by uWbExposure. A lit pigment therefore lands on screen as its authored hex
 * (the softclip is 1:1 below 0.85).
 */
import * as THREE from "three";
import type { QualitySettings, QualityTier } from "../../engine/quality";
import { CLOUD_SHADOW_GLSL } from "../../sky/cloud-shadow";
import { LAMP_WAVE_GLSL } from "../../lights/lamp-wave";
import { WOODBLOCK_TOKENS, NIGHT_LUMINANCE_LADDER, WB_FINISHED_BEACON } from "../woodblock-palette";
import { SWAY_VERTEX_DECL } from "../sway";

export type WoodblockKind = "arch" | "terrain" | "foliage" | "emissive";

export const WOODBLOCK_KINDS: readonly WoodblockKind[] = ["arch", "terrain", "foliage", "emissive"];

/** The 4-band mineral ramp's light thresholds (shadow core | shade | lit | paper highlight). */
export const WOODBLOCK_BANDS = [0.24, 0.52, 0.86] as const;

/**
 * Tonal drama of the ramp: how much of the mood's Prussian ink pools into the shadow core, the sun plane's gain,
 * how much paper the highlight band takes, and the sun-facing #ffe7ab gold-rim catchlight on crests, eaves, arches.
 */
export const WB_RAMP = { coreInk: 0.3, litGain: 1.04, paperMix: 0.3, rim: 0.48 } as const;

/**
 * P1-01 shadow / form decoupling: the band steps read the geometric Lambert only; the cast key shadow × cloud shadow
 * (`s`) then washes the printed ramp toward its shade band (the ramp at min(light, shadeLight)) over smoothstep(s[0],
 * s[1], s), continuously. RT1's inShadow bit is the key shadow alone below `inShadow`.
 */
export const WB_SHADOW_WASH = { s: [0.3, 0.7] as const, shadeLight: 0.45, inShadow: 0.45 } as const;
/** P1-01 noon arch wrap on hb_wb_arch: wrap k × smoothstep(sunY[0], sunY[1], sun height) (Wave 3: lands with LIGHT-01). */
export const WB_ARCH_WRAP = { k: 0.18, sunY: [0.35, 0.75] as const } as const;

/** CPU twin of hb_wb_arch's diffuse term: the noon wrap opens with the sun's height (L.y). */
export function archLambert(ndl: number, sunY: number): number {
  const w = WB_ARCH_WRAP.k * smoothstep(WB_ARCH_WRAP.sunY[0], WB_ARCH_WRAP.sunY[1], sunY);
  return Math.min(1, Math.max(0, (ndl + w) / (1 + w)));
}

/**
 * P1-06 bero-ai storm curve on the woodblock surfaces: the DEWS contraction's Prussian share runs from `dark` (dark
 * values) to `pale` over luminance `y`; emissives keep `shelter` × glow of their own saturation (shoji amber in DANGER).
 */
export const WB_BERO_AI = { dark: 0.88, pale: 0.35, y: [0.08, 0.65] as const, shelter: 0.65 } as const;
/**
 * P1-06 one air (hbAerial's density on the woodblock bokashi): e-folding height (m), and on High only the sun-side Mie
 * forward scatter's strength [base, low-sun extra] and its warm-cream tint over the horizon haze.
 */
export const WB_AERIAL = { heightM: 85, mie: [0.14, 0.34] as const, mieTint: [1.1, 1.0, 0.82] as const } as const;

/**
 * Golden-dusk Alexandrian limestone (hb_wb_arch only): sunlit and sun-facing ashlar warms toward this parchment-ochre at
 * its own value (lifted a touch), never the shadow core, which keeps the mood's cool Prussian indigo.
 */
export const WB_DUSK_PARCHMENT = "#e8d8b8";
export const WB_DUSK_PARCHMENT_MIX = 0.7;
export const WB_DUSK_PARCHMENT_LIFT = 1.06;
/**
 * P1 remediation low-sun upward warm bounce (hb_wb_arch / hb_wb_terrain): a low sun grazes the horizontal tops (their
 * Lambert is the sun's height, under band 0 below ~14°), so at golden dusk a sunlit terrace, coping or roof printed in
 * the cool shadow core. The golden sky lifts such a top by this share of its albedo in the warm sun tint (and the arch
 * takes the dusk parchment on it); walls, cast shadows and the shade bands keep their cool Prussian core, and the
 * storm's bero-ai contraction still follows.
 */
export const WB_DUSK_TOP_BOUNCE = 0.14;

/**
 * P1 remediation: decorative lantern glass (uWbIsLantern > 0.5) prints a rich honey amber (#ffbe5c, H 36.2°, outside
 * One Scarlet and inside the One Warm-Hue rule: the same honey as the lanterns' wick beads), pulled this share of the
 * way from its GLB / fallback tint (#ffe7ab paper-rim cream read as a desaturated olive at the 0.21 B housing rung). The
 * hue moves at the glass's own luminance, so a black-emissive glass (the Pharos lens, lit only by its PSI term) stays
 * dark and keeps its PSI colour; the GLB emissiveFactor is untouched.
 */
export const WB_LANTERN_HONEY = "#ffbe5c";
export const WB_LANTERN_HONEY_PULL = 0.85;

/**
 * Wave 2 mokuhanga surface craft (hb_wb_arch / hb_wb_terrain / hb_wb_foliage): analytic, fwidth-antialiased carving that
 * fades to its mean pigment once a period spans too few pixels (no textures, no aliasing).
 *   strataM / jointM   limestone-basalt strata seams and vertical basalt cleavage joints on steep rock
 *   courseM / blockM   staggered ashlar courses and block length on limestone walls (±blockVar warm mineral variation)
 *   ribM               fluted tile-rib pitch on slate roofs; grainM: mokume period across cedar / Bengara timber
 *   hatchM             45° sumi chisel hatching pitch inside deep shadow cores (Atlas never hatches)
 *   tideTop / crestY   sea-to-crest bokashi: wet salt-dark Prussian toe below tideTop, sunlit ivory toward crestY
 */
export const WB_CARVE = {
  strataM: 4.2, jointM: 1.7, courseM: 1.2, blockM: 2.1, blockVar: 0.05, ribM: 0.42, grainM: 0.16, hatchM: 0.7,
  tideTop: 5, crestY: 34,
} as const;
/** Wet, salt-darkened sea-level toe and the sunlit crest ivory of the vertical bokashi wash. */
export const WB_TIDE_INDIGO = "#1d3d52";
export const WB_CREST_IVORY = "#faf0d7";
/** Daytime water-bounce skylight on downward-facing soffits: warm turquoise sea light and gold glints. */
export const WB_SOFFIT_TURQUOISE = "#7fc9c0";
export const WB_SOFFIT_GOLD = "#f2cf8a";
/**
 * Waterline sun caustics on soffits and the lower piers (day only, 0 at night: Law 4): the light the Red Passage throws
 * up as fine shimmering turquoise-and-gold filaments. Soffits overhead catch them to softHeightM; walls and piers only
 * in the wet splash zone (e-folding wallFoldM, gone by wallTopM, faded from wallTopM − 8 m); pitchM is the ripple pitch,
 * gain the share over the soffit bounce, lineW the filament half-width in the summed wave field.
 */
export const WB_CAUSTIC = { pitchM: 1.6, softHeightM: 44, wallTopM: 14, wallFoldM: 4.5, gain: 0.24, lineW: 0.14 } as const;
/** Soffit lantern glow share at night (of the decorative pool, itself on the 0.15 B lantern-pool rung). */
export const WB_SOFFIT_LANTERN = 0.7;
/**
 * The lantern pools' honey amber (wbLanternPool): #f2bb68, H 36.1° (the old #f2b468 sat at 33.0°, S 0.84: inside the
 * One Warm-Hue guard).
 */
export const WB_POOL_AMBER = "#f2bb68";
/** Kit pattern ids (scripts/harbour/blender/hulls/hb_lib.py PATTERN) the recovered WB_PATTERN_ATTR carries. */
export const KIT_PATTERNS = { plain: 0, boards: 1, ashlar: 2, planks_x: 3, strakes: 9, tiles: 7, planks_y: 11, metal: 12, slate: 13 } as const;

/** Program names (material.name and customProgramCacheKey prefix). */
export const WOODBLOCK_PROGRAMS: Record<WoodblockKind, string> = {
  arch: "hb_wb_arch",
  terrain: "hb_wb_terrain",
  foliage: "hb_wb_foliage",
  emissive: "hb_wb_emissive",
};

/** Reserved ink object ids (RT1.b × 255). Cells hash into [OBJECT_ID_FIRST, OBJECT_ID_LAST]. */
export const WOODBLOCK_OBJECT_IDS = {
  none: 0,
  sea: 1,
  sky: 2,
  fleet: 3,
  waterfall: 4,
  /** Every woodblock ground-cover tuft shares one id: neighbouring tufts never ink against each other. */
  groundcover: 5,
  pharos: 254,
} as const;
export const OBJECT_ID_FIRST = 8;
export const OBJECT_ID_LAST = 250;

/** Per-kind ink flags packed into RT1.a. */
export const WOODBLOCK_KIND_FLAGS: Record<WoodblockKind, { ink: number; thin: 0 | 1; gold: 0 | 1 }> = {
  arch: { ink: 1, thin: 0, gold: 1 },
  terrain: { ink: 0.72, thin: 0, gold: 0 },
  foliage: { ink: 0.55, thin: 1, gold: 0 },
  emissive: { ink: 0.35, thin: 0, gold: 0 },
};

/**
 * P1-12 Law 4 calibration against the FINISHED frame, ratio-only. The Pharos beacon is the brightest thing the press
 * prints: its finished linear luminance is B = WB_FINISHED_BEACON (woodblock-palette.ts: the linear softclip + D1=B
 * beacon-only HDR rolloff, ADD bloom at 0.90). Every rung below is a RATIO of B; the programs multiply it by
 * woodblockGlobals.uWbLadderRef (= B) and CPU twins by WB_FINISHED_BEACON (nightRungY). A decorative lamp:
 *   finished    the ceiling of its footprint, all passes together (0.235 B)
 *   housing     Pass A: the emissive glass (hb_wb_emissive lantern role), clamped AFTER the bokashi haze (0.21 B)
 *   wick        Pass B: the MAX-blended wick core bead (<= 3 px) over it, the one thing above its glass (0.28 B; under
 *               MaxEquation the bead and the glass never add: MAX(0.21, 0.28) = 0.28)
 *   reflection  its water pillar / night glint (additive over the dark night sea, 0.18 B)
 *   outer       the outer-port night constellation's beads (0.18 B; no housing, no point light)
 */
export { WB_FINISHED_BEACON };
export const WB_DECOR_RUNG = {
  finished: NIGHT_LUMINANCE_LADDER.decorativeLanternMax,
  housing: NIGHT_LUMINANCE_LADDER.lanternHousing,
  wick: NIGHT_LUMINANCE_LADDER.wickCore,
  reflection: NIGHT_LUMINANCE_LADDER.waterReflection,
  outer: NIGHT_LUMINANCE_LADDER.outerPort,
} as const;
/**
 * Law 4 inhabited and civic rungs, ratios of B (× uWbLadderRef in the programs):
 *   window  inhabited windows (0.32 B)
 *   civic   civic data fires: the Burn & Mint coal beds, flame cards and sparks, civic emissive glass (0.42 B)
 */
export const WB_LIVED_RUNG = { window: NIGHT_LUMINANCE_LADDER.inhabitedWindow, civic: NIGHT_LUMINANCE_LADDER.civicDataFire } as const;
/**
 * P1-13 inhabited windows print a warm lamplit honey amber (#e6b25a, H 37.7°; not the paper-rim cream, which read as a
 * cold white bulb), each pane jittered toward WB_WINDOW_TINT_FLOOR (#db9d3e, H 36.3°: the Wave 3 #db9a3e sits at 35.2°,
 * inside the One Warm-Hue guard) and in brightness (WB_WINDOW_PANE), so a facade is never a run of flat rectangles.
 */
export const WB_WINDOW_TINT = "#e6b25a";
export const WB_WINDOW_TINT_FLOOR = "#db9d3e";
/** Per-pane window variation: brightness share kept by the dimmest pane, and the warmth mix toward the floor tint. */
export const WB_WINDOW_PANE = { dim: 0.58, warm: 1.0, lowLamp: 0.18 } as const;

/** Emissive roles and their caps: ratios of B on the night ladder (the programs multiply them by uWbLadderRef). */
export const EMISSIVE_ROLES = { window: 0, lantern: 1, civic: 2 } as const;
export type EmissiveRole = keyof typeof EMISSIVE_ROLES;
export const EMISSIVE_CAPS: readonly [number, number, number] = [
  WB_LIVED_RUNG.window,
  WB_DECOR_RUNG.housing,
  WB_LIVED_RUNG.civic,
];

/** CPU twin of a window pane's jitter: the hash of its centre (hbWinC), as the vertex shader computes it. */
export function windowPaneHash(x: number, y: number, z: number): number {
  const fr = (v: number) => v - Math.floor(v);
  let px = fr(x * 0.1031), py = fr(y * 0.1030), pz = fr(z * 0.0973);
  const d = px * (py + 33.33) + py * (pz + 33.33) + pz * (px + 33.33);
  px += d; py += d; pz += d;
  return fr((px + py) * pz);
}

/** CPU twin of a lit pane's pigment (linear, before the rung clamp) and brightness share for jitter `j` in [0, 1). */
export function windowPane(j: number): { tint: [number, number, number]; k: number } {
  const a = linearOf(WB_WINDOW_TINT), b = linearOf(WB_WINDOW_TINT_FLOOR);
  const w = (j * 7.31 - Math.floor(j * 7.31)) * WB_WINDOW_PANE.warm;
  return { tint: [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w], k: WB_WINDOW_PANE.dim + (1 - WB_WINDOW_PANE.dim) * j };
}

/**
 * CPU twin of the emissive Law 4 clamp, applied AFTER the bokashi haze: the haze veil (hazeCol × hazeK) is kept, and
 * only the lamp's own body is scaled into the room left under the rung, so haze can never lift a lamp above it (and a
 * lamp inside a bright dusk veil never prints darker than the veil itself).
 */
export function emissiveAfterHaze(
  body: readonly [number, number, number], hazeCol: readonly [number, number, number], hazeK: number, cap: number, glow = 1,
): [number, number, number] {
  const luma = (c: readonly number[]) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
  const b = body.map((v) => v * (1 - hazeK));
  const veil = hazeCol.map((v) => v * hazeK);
  const room = Math.max(cap - luma(veil), 0);
  const k = 1 + (Math.min(1, room / Math.max(luma(b), 1e-4)) - 1) * Math.min(1, Math.max(0, glow));
  return [b[0] * k + veil[0], b[1] * k + veil[1], b[2] * k + veil[2]];
}

/** Golden-dusk foliage ceiling: warm (red-led) blossom never passes this HSL saturation (pastel peach, Law 3). */
export const WB_DUSK_BLOSSOM_SAT = 0.46;

/**
 * One Scarlet guard band for decorative woodblock pigments (mirrors widened `SCARLET_GUARD`: sRGB hue
 * `[335°..360°) ∪ [0°..35°]`, HSL `S ≤ 0.44`, ignoring achromatic `chroma < 0.02`).
 */
export const WB_SCARLET_GUARD = { minHueDeg: 335, maxHueDeg: 35, maxSaturation: 0.44, minChroma: 0.02 } as const;

const linToSrgbCh = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
const srgbToLinCh = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

/** CPU twin of `wbScarletGuard` (linear RGB): clamps sRGB HSL saturation to `WB_SCARLET_GUARD.maxSaturation` in `335°–35°`. */
export function scarletGuard(rgb: readonly [number, number, number]): [number, number, number] {
  const scale = Math.max(rgb[0], rgb[1], rgb[2], 1);
  const g = rgb.map((v) => linToSrgbCh(Math.min(1, Math.max(0, v / scale)))) as [number, number, number];
  const mx = Math.max(g[0], g[1], g[2]), mn = Math.min(g[0], g[1], g[2]);
  const d = mx - mn;
  if (d < WB_SCARLET_GUARD.minChroma) return [rgb[0], rgb[1], rgb[2]];
  const l = 0.5 * (mx + mn);
  const s = d / Math.max(1 - Math.abs(2 * l - 1), 1e-4);
  if (s <= WB_SCARLET_GUARD.maxSaturation) return [rgb[0], rgb[1], rgb[2]];
  const h = mx === g[0] ? ((g[1] - g[2]) / d) % 6 : mx === g[1] ? (g[2] - g[0]) / d + 2 : (g[0] - g[1]) / d + 4;
  const hDeg = (h * 60 + 360) % 360;
  if (hDeg < WB_SCARLET_GUARD.minHueDeg && hDeg > WB_SCARLET_GUARD.maxHueDeg) return [rgb[0], rgb[1], rgb[2]];
  const k = WB_SCARLET_GUARD.maxSaturation / s;
  return g.map((v) => srgbToLinCh(l + (v - l) * k)) as [number, number, number];
}

/** CPU twin of wbPastelCap at full strength: HSL saturation of a red-led display colour capped in gamma space. */
export function pastelCap(rgb: readonly [number, number, number], sMax = WB_DUSK_BLOSSOM_SAT): [number, number, number] {
  const g = rgb.map((v) => Math.pow(Math.min(1, Math.max(0, v)), 1 / 2.2));
  const mx = Math.max(...g), mn = Math.min(...g), l = 0.5 * (mx + mn), d = mx - mn;
  const s = d / Math.max(1 - Math.abs(2 * l - 1), 1e-4);
  const warm = Math.min(1, Math.max(0, (g[0] - Math.max(g[1], g[2]) - 0.02) / 0.06));
  const wk = warm * warm * (3 - 2 * warm);
  const f = s > sMax ? sMax / s : 1;
  const capped = g.map((v) => Math.pow(l + (v - l) * f, 2.2));
  return [0, 1, 2].map((i) => rgb[i] + (capped[i] - rgb[i]) * wk) as [number, number, number];
}

const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

/**
 * Module-level woodblock uniforms shared by every woodblock writer (surfaces, sea, sky, fleet, waterfalls, post):
 *   uWbExposure  2^exposure applied by post before the softclip (post writes it; programs divide pigment by it)
 *   uAizuriSat   DEWS aizuri-e decorative saturation (WoodblockMaterials writes it from the weather band)
 *   uAtlasMix    0 at Passage … 1 at Atlas altitude (post writes it from the rig distance)
 *   uWbLadderRef the finished beacon B (WB_FINISHED_BEACON): every night rung prints as ratio × uWbLadderRef
 *   uWbDetail    per-tier decorative detail weight (0 Low, 0.5 Medium, 1 High) for uniform gating with zero `#define`s
 *   uWbArchPool  the Heptastadion arch lamps' own pool (+ uWbArchPoolB bounds), see below
 */
export const woodblockGlobals = {
  uWbExposure: { value: 1 } as THREE.IUniform<number>,
  uAizuriSat: { value: 1 } as THREE.IUniform<number>,
  uAtlasMix: { value: 0 } as THREE.IUniform<number>,
  uWbLadderRef: { value: WB_FINISHED_BEACON } as THREE.IUniform<number>,
  uWbDetail: { value: 1 } as THREE.IUniform<number>,
  /**
   * v3 only (LightsSystem writes them): the elevated Heptastadion arch lamps' own top-down pool, kept OUT of the shared
   * pool texture the sea samples (wbArchMirror owns their one water reflection), so the bridge's cedar coffers and deck
   * keep their warm lantern pools. uWbArchPoolB = (minX, minZ, 1/width, 1/depth); z = 0 means no arch pool.
   */
  uWbArchPool: { value: Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { needsUpdate: true }) } as THREE.IUniform<THREE.Texture>,
  uWbArchPoolB: { value: new THREE.Vector4(0, 0, 0, 0) } as THREE.IUniform<THREE.Vector4>,
  /**
   * D3-04 one horizon (v3; SkySystem writes it each frame from the dome, WoodblockSkyDome.horizonHaze): the linear
   * pigment the woodblock sky prints at the horizon for the live mood blend and storm grade. Every woodblock surface's
   * aerial bokashi fades toward it (as uWbHaze), and the v3 sea's storm mist reads it ÷ exposure through the world
   * uHaze, so stone, sea and sky meet the horizon in one air.
   */
  uWbHorizonHaze: { value: new THREE.Color("#f2e8d2") } as THREE.IUniform<THREE.Color>,
};

/**
 * Decision #8 sheet lightning on the town: the strike's flash (uLightning, the same envelope that drives the bolt and
 * the dome's deck glow) lifts masonry and roofs by at most `gain` × their own pigment in a cold `tint`; up-facing
 * roofs and faces turned to the strike (uWbFlashDir: the fill light SkySystem swings toward it) catch the most,
 * `floor` of it reaches every face. A brief flash over the print, never a white-out.
 */
export const WB_LIGHTNING = { gain: 0.18, floor: 0.35, tint: "#d6e2ff" } as const;

/** Maps a quality tier (or settings object) to the shared `uWbDetail` uniform: `0` Low, `0.5` Medium, `1` High. */
export function detailForQuality(q: QualityTier | Pick<QualitySettings, "tier">): 0 | 0.5 | 1 {
  const tier = typeof q === "string" ? q : q.tier;
  return tier === "high" ? 1 : tier === "medium" ? 0.5 : 0;
}

/** Atlas mix from the rig's zoom distance: 0 at or below Passage (410 m) … 1 at Atlas (1,280 m). */
export function atlasMixFor(distance: number, passage = 410, atlas = 1280): number {
  const t = Math.min(1, Math.max(0, (distance - passage) / Math.max(1, atlas - passage)));
  return t * t * (3 - 2 * t);
}

/** The rig fields the Atlas mix reads (CameraRig satisfies it). */
export interface AtlasMixRig { readonly hasAltitudeCurve: boolean; readonly atlasMix: number; readonly distance: number }

/**
 * uAtlasMix for the live rig. With altitude knots (v3) it is the rig's own semantic altitude (its pitch, which the
 * knots drive from distance / fitScale): a portrait kakemono backs the camera out (fitScale > 1) while staying in
 * the Passage, so the raw distance would leak the Atlas suhama, PSI arc and suyari-gasumi into the Passage.
 * Knot-less rigs keep the distance ramp.
 */
export function woodblockAtlasMix(rig: AtlasMixRig): number {
  return rig.hasAltitudeCurve ? rig.atlasMix : atlasMixFor(rig.distance);
}

/** sRGB hex → linear RGB triple. */
export function linearOf(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : v.toPrecision(6).replace(/0+$/, "").replace(/\.$/, ".0"));
const v3 = (c: readonly number[]) => `vec3(${f(c[0])}, ${f(c[1])}, ${f(c[2])})`;
const glslVec4 = (c: readonly number[]) => `vec4(${c.map(f).join(", ")})`;

/** Prussian indigo (#264863) as a luminance-normalised hue: the aizuri-e pull direction. */
export const PRUSSIAN_HUE: [number, number, number] = (() => {
  const p = linearOf("#264863");
  const y = p[0] * LUMA[0] + p[1] * LUMA[1] + p[2] * LUMA[2];
  return [p[0] / y, p[1] / y, p[2] / y];
})();

/** CPU mirror of wbAizuri: chroma contracts toward Prussian indigo at constant luminance as sat falls. */
export function aizuri(rgb: readonly [number, number, number], sat: number): [number, number, number] {
  const y = rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2];
  const s = Math.min(1, Math.max(0, sat));
  return [0, 1, 2].map((i) => {
    const toward = y * (1 - 0.6) + y * PRUSSIAN_HUE[i] * 0.6;
    return toward + (rgb[i] - toward) * s;
  }) as [number, number, number];
}

/** CPU mirror of wbBeroAi (P1-06): the aizuri-e contraction with the luminance-weighted Prussian share (WB_BERO_AI). */
export function beroAi(rgb: readonly [number, number, number], sat: number): [number, number, number] {
  const y = rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2];
  const s = Math.min(1, Math.max(0, sat));
  const t = Math.min(1, Math.max(0, (y - WB_BERO_AI.y[0]) / (WB_BERO_AI.y[1] - WB_BERO_AI.y[0])));
  const pull = WB_BERO_AI.dark + (WB_BERO_AI.pale - WB_BERO_AI.dark) * t * t * (3 - 2 * t);
  return [0, 1, 2].map((i) => {
    const toward = y * (1 - pull) + y * PRUSSIAN_HUE[i] * pull;
    return toward + (rgb[i] - toward) * s;
  }) as [number, number, number];
}

// ----------------------------------------------------------------------------------------------- ink packing

/**
 * P1-02 RT1.a layout (v2): b7 valid · b6 gold-rim eligible · b5 thin/foliage · b4 inShadow (cast key shadow) · b3-0 an
 * index into WB_INK_LUT. v1 spent 5 bits on a linear ink weight (and had no shadow bit); a v1-packed texel misdecodes under
 * v2, so every writer moved in one change and the GLSL `wbInkTexel` grew a 6th argument (a stale 5-argument call site no
 * longer compiles).
 */
export const WB_RT1_LAYOUT_VERSION = 2;
/**
 * The 16 ink weights RT1 can carry. Every authored weight is an exact entry (0 sky / sea, 0.22 ground cover, 0.35
 * emissive, 0.55 foliage / waterfalls, 0.6 fleet sails / crest flags, 0.72 terrain — the composite's terrain band — 0.85
 * solid kit, 0.9 fleet hulls, 1 arch); the rest are evenly spaced fill so the fleet's continuous far-ink fade quantises
 * finely. A weight packs to the nearest entry (midpoint thresholds).
 */
export const WB_INK_LUT = [0, 0.12, 0.22, 0.29, 0.35, 0.42, 0.48, 0.55, 0.6, 0.66, 0.72, 0.8, 0.85, 0.9, 0.95, 1] as const;
const WB_INK_MIDS = WB_INK_LUT.slice(1).map((v, i) => 0.5 * (WB_INK_LUT[i] + v));

/** CPU twin of wbInkIndex: the nearest WB_INK_LUT entry's index (0..15) for an ink weight. */
export function inkLutIndex(ink: number): number {
  const k = Math.min(1, Math.max(0, Number.isFinite(ink) ? ink : 0));
  let idx = 0;
  for (const m of WB_INK_MIDS) if (k >= m) idx++;
  return idx;
}

/** RT1.a (layout v2): bit 7 valid, bit 6 gold-rim eligible, bit 5 thin/foliage, bit 4 in cast shadow, bits 0-3 ink LUT index. */
export function packInkFlags(ink: number, thin: boolean, gold: boolean, inShadow: boolean): number {
  return (128 + (gold ? 64 : 0) + (thin ? 32 : 0) + (inShadow ? 16 : 0) + inkLutIndex(ink)) / 255;
}

export function unpackInkFlags(a: number): { valid: boolean; gold: boolean; thin: boolean; inShadow: boolean; index: number; ink: number } {
  let b = Math.floor(a * 255 + 0.5);
  const valid = b >= 128; if (valid) b -= 128;
  const gold = b >= 64; if (gold) b -= 64;
  const thin = b >= 32; if (thin) b -= 32;
  const inShadow = b >= 16; if (inShadow) b -= 16;
  const index = Math.min(15, Math.max(0, b));
  return { valid, gold, thin, inShadow, index, ink: WB_INK_LUT[index] };
}

/** Octahedral unit-vector encode into [0, 1]² (CPU mirror of wbOctEncode). */
export function octEncode(n: readonly [number, number, number]): [number, number] {
  const s = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]) || 1;
  let x = n[0] / s, y = n[1] / s;
  if (n[2] < 0) {
    const ox = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1), oy = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
    x = ox; y = oy;
  }
  return [x * 0.5 + 0.5, y * 0.5 + 0.5];
}

export function octDecode(e: readonly [number, number]): [number, number, number] {
  const x = e[0] * 2 - 1, y = e[1] * 2 - 1;
  let z = 1 - Math.abs(x) - Math.abs(y), nx = x, ny = y;
  if (z < 0) {
    nx = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
    ny = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
  }
  const len = Math.hypot(nx, ny, z) || 1;
  z /= len;
  return [nx / len, ny / len, z];
}

/** Stable object id for a named node: hashed into the cell id range, Pharos reserved. */
export function woodblockObjectId(name: string): number {
  if (/pharos/i.test(name)) return WOODBLOCK_OBJECT_IDS.pharos;
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15;
  return OBJECT_ID_FIRST + ((h >>> 0) % (OBJECT_ID_LAST - OBJECT_ID_FIRST + 1));
}

/** CPU mirror of the fwidth-free ramp: which band (0..3) a light value falls in. */
export function woodblockBand(light: number): 0 | 1 | 2 | 3 {
  return (light >= WOODBLOCK_BANDS[2] ? 3 : light >= WOODBLOCK_BANDS[1] ? 2 : light >= WOODBLOCK_BANDS[0] ? 1 : 0);
}

/**
 * Shared GLSL (any GLSL3 or three-converted program): ink attachment packing, used by the surfaces, the woodblock
 * sea, the sky dome, the fleet and the waterfalls so every writer agrees on RT1.
 */
export const WB_INK_GLSL = /* glsl */ `
// RT1 layout v${WB_RT1_LAYOUT_VERSION}: rg octahedral view normal, b object id, a = b7 valid | b6 gold | b5 thin | b4 inShadow | b3-0 ink LUT16
const int WB_RT1_LAYOUT = ${WB_RT1_LAYOUT_VERSION};
vec2 wbOctEncode(vec3 n) {
  n /= max(abs(n.x) + abs(n.y) + abs(n.z), 1e-5);
  vec2 e = n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return e * 0.5 + 0.5;
}
// the nearest WB_INK_LUT entry: count the midpoints at or below the weight (branchless)
float wbInkIndex(float ink) {
  vec4 k = vec4(clamp(ink, 0.0, 1.0));
  return dot(step(${glslVec4(WB_INK_MIDS.slice(0, 4))}, k) + step(${glslVec4(WB_INK_MIDS.slice(4, 8))}, k)
    + step(${glslVec4(WB_INK_MIDS.slice(8, 12))}, k) + step(${glslVec4([...WB_INK_MIDS.slice(12, 15), 2])}, k), vec4(1.0));
}
float wbPackInkFlags(float ink, float thin, float gold, float inShadow) {
  return (128.0 + 64.0 * step(0.5, gold) + 32.0 * step(0.5, thin) + 16.0 * step(0.5, inShadow) + wbInkIndex(ink)) / 255.0;
}
vec4 wbInkTexel(vec3 viewNormal, float objectId, float ink, float thin, float gold, float inShadow) {
  return vec4(wbOctEncode(normalize(viewNormal)), clamp(objectId, 0.0, 255.0) / 255.0, wbPackInkFlags(ink, thin, gold, inShadow));
}
`;

/** Shared GLSL (the composite, the RT1 reader): unpacks RT1.a layout v2 (unpackInkFlags mirrors it). */
export const WB_INK_DECODE_GLSL = /* glsl */ `
const float WB_INK_LUT[16] = float[16](${WB_INK_LUT.map(f).join(", ")});
// RT1.a layout v${WB_RT1_LAYOUT_VERSION}: x valid, y gold, z thin, w the ink weight (LUT16); inShadow = bit 4 (cast key shadow)
vec4 wbFlags(float a, out float inShadow) {
  float b = floor(a * 255.0 + 0.5);
  float valid = step(128.0, b); b -= 128.0 * valid;
  float gold = step(64.0, b); b -= 64.0 * gold;
  float thin = step(32.0, b); b -= 32.0 * thin;
  inShadow = step(16.0, b); b -= 16.0 * inShadow;
  return vec4(valid, gold, thin, WB_INK_LUT[int(clamp(b, 0.0, 15.0))]);
}
`;

/** Shared GLSL: luminance, the fwidth-stabilised band step, the 4-band ramp and the aizuri-e contraction. */
export const WB_TONE_GLSL = /* glsl */ `
const vec3 WB_LUMA = ${v3(LUMA)};
const vec3 WB_PRUSSIAN_HUE = ${v3(PRUSSIAN_HUE)};
float wbLuma(vec3 c) { return dot(c, WB_LUMA); }
vec3 wbHue(vec3 c, float k) { return mix(vec3(1.0), min(c / max(wbLuma(c), 1e-3), vec3(3.0)), k); }
// A band edge stays one pixel wide however far the surface lies: the step widens with the screen derivative.
float wbStep(float x, float t) { float w = max(fwidth(x) * 0.75, 1e-3); return smoothstep(t - w, t + w, x); }
// 4-band mineral ramp: shadow core | cool shade | sun plane | paper highlight (thresholds ${WOODBLOCK_BANDS.join(" / ")}).
// The press prints with drama: a deep Prussian-indigo core, a crisp blue-slate shade, a luminous warm limestone /
// ochre sun plane and a crisp warm-cream paper highlight (never a timid overcast putty grey).
vec3 wbRamp(vec3 albedo, float light, vec3 inkShadow, vec3 coolShadow, vec3 sunTint, vec3 paperHi) {
  float b1 = wbStep(light, ${f(WOODBLOCK_BANDS[0])});
  float b2 = wbStep(light, ${f(WOODBLOCK_BANDS[1])});
  float b3 = wbStep(light, ${f(WOODBLOCK_BANDS[2])});
  vec3 core = mix(albedo * 0.26 * wbHue(coolShadow, 0.7), inkShadow, ${f(WB_RAMP.coreInk)});
  vec3 shade = albedo * 0.54 * wbHue(coolShadow, 0.48);
  vec3 lit = albedo * ${f(WB_RAMP.litGain)} * wbHue(sunTint, 0.72);
  vec3 hi = mix(albedo * 1.08 * wbHue(sunTint, 0.74), paperHi, ${f(WB_RAMP.paperMix)});
  return mix(mix(mix(core, shade, b1), lit, b2), hi, b3);
}
uniform float uAizuriSat;
// DEWS aizuri-e: decorative chroma contracts toward Prussian indigo at constant luminance as stress rises.
vec3 wbAizuri(vec3 c, float sat) {
  float y = wbLuma(c);
  vec3 toward = mix(vec3(y), y * WB_PRUSSIAN_HUE, 0.6);
  return mix(toward, c, clamp(sat, 0.0, 1.0));
}
`;

/** Woodblock mood + world uniforms shared by every surface program. */
export const WB_SURFACE_PARS_GLSL = /* glsl */ `
uniform vec3 uSunDir, uWbInkShadow, uWbCoolShadow, uWbSunTint, uWbPaperHi, uWbRim, uWbHaze;
uniform float uNight, uWindowGlow, uWbExposure, uWbValue, uWbFog, uTime, uWbDusk;
uniform vec4 uPoolBounds;
uniform sampler2D uPoolTex;
uniform float uLampFar;
uniform sampler2D uWbArchPool;
uniform vec4 uWbArchPoolB;
uniform highp sampler2DShadow uWbShadow;
uniform mat4 uWbShadowMat;
uniform vec4 uWbShadowP;   // x enabled, y PCF radius (uv), z -, w strength
// x world metres per shadow texel (SunRig fit), y taps (8 High | 4 Medium / Lite), z / w the shadow-distance fade
// (camera distance, m: fully cast to z, gone by w; w = 0 no fade)
uniform vec4 uWbShadowK;
uniform float uLightning;
uniform vec3 uWbFlashDir;
${CLOUD_SHADOW_GLSL}
// Bounded receiver bias: the normal offset grows with the fit's world texel and the receiver's slope to the sun (a
// grazing crag face needs more than a sunlit terrace), clamped so thin trunks and eaves never detach from their shadow.
float wbKeyShadow(vec3 wp, vec3 n) {
  if (uWbShadowP.x < 0.5) return 1.0;
  float cosL = clamp(dot(n, normalize(uSunDir)), 0.0, 1.0);
  float slope = sqrt(1.0 - cosL * cosL);
  float off = clamp(max(uWbShadowK.x, 0.02) * (1.2 + 1.8 * slope), 0.1, 0.6);
  vec3 c = (uWbShadowMat * vec4(wp + n * off, 1.0)).xyz;
  vec2 m = min(c.xy, 1.0 - c.xy);
  float fade = smoothstep(0.0, 0.04, min(m.x, m.y));
  // D3-03: the map stops at the shadow distance; the cast shadow fades out before it (no hard clip, no taps beyond)
  if (uWbShadowK.w > 0.0) fade *= 1.0 - smoothstep(uWbShadowK.z, uWbShadowK.w, length(wp - cameraPosition));
  if (fade <= 0.0 || c.z >= 1.0) return 1.0;
  float z = c.z - mix(0.0005, 0.0011, slope);
  float r = uWbShadowP.y;
  float s;
  if (uWbShadowK.y > 6.0) {
    // 8-tap Poisson disc, rotated per pixel (interleaved gradient noise): blocky crag / tree stair-steps dissolve
    float a = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec2 cs = vec2(cos(a), sin(a)) * r * 1.25;
    mat2 R = mat2(cs.x, cs.y, -cs.y, cs.x);
    s = texture(uWbShadow, vec3(c.xy + R * vec2(-0.613, 0.617), z)) + texture(uWbShadow, vec3(c.xy + R * vec2(0.170, -0.040), z))
      + texture(uWbShadow, vec3(c.xy + R * vec2(-0.299, -0.792), z)) + texture(uWbShadow, vec3(c.xy + R * vec2(0.645, 0.493), z))
      + texture(uWbShadow, vec3(c.xy + R * vec2(-0.651, -0.118), z)) + texture(uWbShadow, vec3(c.xy + R * vec2(0.422, -0.776), z))
      + texture(uWbShadow, vec3(c.xy + R * vec2(-0.039, 0.861), z)) + texture(uWbShadow, vec3(c.xy + R * vec2(0.902, -0.198), z));
    s *= 0.125;
  } else {
    vec2 d = vec2(0.7071, 0.7071) * r, e = vec2(-d.y, d.x);
    s = 0.25 * (texture(uWbShadow, vec3(c.xy + d, z)) + texture(uWbShadow, vec3(c.xy - d, z))
      + texture(uWbShadow, vec3(c.xy + e, z)) + texture(uWbShadow, vec3(c.xy - e, z)));
  }
  return mix(1.0, s, fade * uWbShadowP.w);
}
// Quantised 2-step amber lantern pool (no point lights): the shared pool texture, gated by dusk/night and by the
// dusk lamp wave at this ground point's rank (hbLampGlow, as the lantern bodies and the sea's pools), capped at the
// decorative-lantern rung of the night ladder. Needs LAMP_WAVE_GLSL declared before it.
const vec3 WB_AMBER = ${v3(linearOf(WB_POOL_AMBER))};
const vec3 WB_PARCHMENT = ${v3(linearOf(WB_DUSK_PARCHMENT))};
// Uniform control flow (wbStep takes fwidth): no early return. Out-of-bounds and unlit samples are masked to zero, the
// pool texture read at clamped UVs. P1-13: the shared pool only lights ground within a few metres under its lamp (pool.a
// carries the lamp's height), gated BEFORE the arch pool joins it, so a lamp's pool never stains a pine canopy above it.
vec3 wbLanternPool(vec3 wp) {
  float glow = hbLampGlow(uWindowGlow, hbLampRank(wp, 0.5)) * smoothstep(0.2, 0.85, uNight);
  vec2 q = (wp.xz - uPoolBounds.xy) * uPoolBounds.zw;
  float inPool = step(0.0, min(q.x, q.y)) * step(max(q.x, q.y), 1.0);
  vec4 pool = texture(uPoolTex, clamp(q, 0.0, 1.0));
  pool.rgb *= inPool * (1.0 - smoothstep(0.2, 3.5, wp.y - pool.a));
  // the arch lamps light their coffers and deck from their own pool (never the sea's: Law 4, one bridge reflection)
  if (uWbArchPoolB.z > 0.0) {
    vec2 qa = (wp.xz - uWbArchPoolB.xy) * uWbArchPoolB.zw;
    float inArch = step(0.0, min(qa.x, qa.y)) * step(max(qa.x, qa.y), 1.0);
    pool.rgb += texture(uWbArchPool, clamp(qa, 0.0, 1.0)).rgb * inArch;
  }
  float p = wbLuma(pool.rgb) * glow * uLampFar;
  float steps = 0.25 * smoothstep(0.08, 0.22, p) + 0.45 * wbStep(p, 0.36);
  // P1-12: the pool peak (both steps, 0.7) lands on the lantern-pool rung, ${f(NIGHT_LUMINANCE_LADDER.lanternPool)} B
  return WB_AMBER * steps * step(0.015, glow) * (${f(NIGHT_LUMINANCE_LADDER.lanternPool / 0.7)} * uWbLadderRef / max(wbLuma(WB_AMBER), 1e-3));
}
`;

/**
 * Shared GLSL: the mokuhanga carving primitives. wbSeam is a fwidth-antialiased seam on integer boundaries of x whose
 * contrast fades to its mean coverage as the period shrinks under ~3 px; wbCarveFade is that fade on its own.
 */
export const WB_CARVE_GLSL = /* glsl */ `
const vec3 WB_TIDE = ${v3(linearOf(WB_TIDE_INDIGO))};
const vec3 WB_IVORY = ${v3(linearOf(WB_CREST_IVORY))};
const vec3 WB_SOFFIT_TURQ = ${v3(linearOf(WB_SOFFIT_TURQUOISE))};
const vec3 WB_SOFFIT_GOLD = ${v3(linearOf(WB_SOFFIT_GOLD))};
float wbHash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float wbCarveFade(float fw) { return 1.0 - smoothstep(0.2, 0.45, fw); }
// fw is the screen derivative of the CONTINUOUS coordinate: a staggered course adds a discrete offset per row, and its
// fwidth would spike across every course seam (a bright/dark tick down each joint)
float wbSeamW(float x, float fw, float w) {
  fw = max(fw, 1e-4);
  float d = abs(fract(x + 0.5) - 0.5);
  float l = 1.0 - smoothstep(w - 0.5 * fw, w + 0.5 * fw, d);
  return mix(min(2.0 * w, 1.0), l, wbCarveFade(fw));
}
float wbSeam(float x, float w) { return wbSeamW(x, fwidth(x), w); }
// Woodblock water caustics: three drifting wave trains interfere; their summed field's zero crossings are the bright
// ripple lines, cut crisp (fwidth-antialiased) and fading to a faint mean as the pitch drops under a few pixels.
// x: line mask 0..1, y: a slow turquoise→gold tone selector. Zero textures.
vec2 wbCaustic(vec2 p, float t) {
  p /= ${f(WB_CAUSTIC.pitchM)};
  float a = sin(dot(p, vec2(0.94, 0.34)) * 2.1 + t * 1.15);
  float b = sin(dot(p, vec2(-0.41, 0.91)) * 2.5 - t * 0.95);
  float c = sin(dot(p, vec2(0.28, -0.96)) * 1.7 + t * 0.7 + 1.3 * a);
  float s = a + b + c;
  float fw = fwidth(s) + 1e-3;
  float line = 1.0 - smoothstep(${f(WB_CAUSTIC.lineW)} - fw, ${f(WB_CAUSTIC.lineW)} + fw, abs(s));
  float fade = wbCarveFade(fwidth(p.x) * 0.5);
  return vec2(mix(0.18, line, fade), 0.5 + 0.5 * sin(p.x * 0.6 - p.y * 0.4 + t * 0.3));
}
// A face's in-plane coordinates: u runs along the dominant horizontal axis, signed so it advances along the face's
// tangent (exact on boxes: |n.x| − |n.z| = ±1 picks one axis outright), v is world height (walls). Across the 45°
// normals of a curved retaining wall or round tower the two axes are blended over a narrow band instead of switched,
// so the courses never jump vertically there: the band's steep u gradient fades every fwidth-faded carving to its
// mean, a soft seam rather than a cut. Horizontal surfaces use world xz.
vec2 wbFaceUv(vec3 wp, vec3 n) {
  float s = smoothstep(-0.12, 0.12, abs(n.x) - abs(n.z));
  float u = mix((n.z < 0.0 ? 1.0 : -1.0) * wp.x, (n.x < 0.0 ? -1.0 : 1.0) * wp.z, s);
  return abs(n.y) > 0.7 ? wp.xz : vec2(u, wp.y);
}
`;

/** Shared GLSL: One Scarlet guard mirroring `SCARLET_GUARD` (`335°–35°`, HSL `S ≤ 0.44`; `scarletGuard` mirrors it). */
export const WB_SCARLET_GUARD_GLSL = /* glsl */ `
vec3 wbScarletGuard(vec3 c) {
  float scale = max(max(c.r, max(c.g, c.b)), 1.0);
  vec3 u = clamp(c / scale, 0.0, 1.0);
  vec3 g = mix(u * 12.92, 1.055 * pow(max(u, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), u));
  float mx = max(g.r, max(g.g, g.b)), mn = min(g.r, min(g.g, g.b));
  float d = mx - mn;
  if (d < ${f(WB_SCARLET_GUARD.minChroma)}) return c;
  float l = 0.5 * (mx + mn);
  float s = d / max(1.0 - abs(2.0 * l - 1.0), 1e-4);
  if (s <= ${f(WB_SCARLET_GUARD.maxSaturation)}) return c;
  float h = mx == g.r ? mod((g.g - g.b) / d, 6.0) : (mx == g.g ? (g.b - g.r) / d + 2.0 : (g.r - g.g) / d + 4.0);
  float hDeg = h * 60.0;
  if (hDeg < ${f(WB_SCARLET_GUARD.minHueDeg)} && hDeg > ${f(WB_SCARLET_GUARD.maxHueDeg)}) return c;
  vec3 capped = vec3(l) + (g - vec3(l)) * (${f(WB_SCARLET_GUARD.maxSaturation)} / s);
  return mix(capped / 12.92, pow((capped + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), capped));
}
`;

export interface WoodblockProgramOptions {
  /** Instanced geometry (cells may instance repeated kit). Three defines USE_INSTANCING itself; recorded for keys. */
  objectAttr?: boolean | undefined;
  map?: boolean | undefined;
  alphaCut?: boolean | undefined;
  /** The geometry carries recovered kit pattern ids (`_wbpattern`); hb_wb_arch only. */
  patternAttr?: boolean | undefined;
  /** Instanced HBVG flora (`aVegMeta`, `_sway`, `_wbleaf`); hb_wb_foliage only. */
  veg?: boolean | undefined;
  /** Instanced HBGC ground cover (`aInstPos`, `aInstGround`, `aInstMeta`): hb_wb_groundcover, a foliage variant. */
  gc?: boolean | undefined;
}

/**
 * WB_VEG — the instanced woodblock flora (hb_wb_foliage over vegetation.glb prototypes × archipelago-flora.bin):
 *   leaf     `_wbleaf` per vertex: bark (warm cedar, never leafless), deciduous, evergreen, blossom (the almonds)
 *   season   uFoliage / uSeasonPhase: almond blossom pales toward WB_VEG_SEASON.blossom in spring, deciduous crowns turn
 *            toward the ochre WB_VEG_SEASON.autumn (never the alarm scarlet), evergreens cool a touch in winter, and
 *            in late autumn / winter (hbLeafFall timing) deciduous crowns re-print in a dormant umber (WB_VEG_SEASON.winter)
 *            and the almonds in a pale frost-sage (WB_VEG_SEASON.frost), each at its own value: whole silhouettes, never
 *            a discarded fragment, so the crown always matches the default-depth key shadow it casts
 *   sway     the kit's gust sway (sway.ts hbSway) in world space, scaled by the record's swayGain (aVegMeta.z)
 *   tint     the record's luma (aVegMeta.y: ground AO × ±14 % individuality) and a small per-seed hue drift
 *   ink      one object id per tree (protoId × seed) so neighbouring crowns ink their silhouettes; thin like all foliage
 */
/**
 * Foliage diffuse ceiling (P0-12, matching `WB_TERRAIN_CRAFT.lawnCap = 0.84`): held strictly below `WOODBLOCK_BANDS[2]`
 * (`0.86`) so sunlit pine crowns and the `±0.09` needle-fan `sin` never trip Band 3 into pale mint-grey camo blotches.
 */
export const WB_FOLIAGE_LIGHT_CAP = 0.83;

export const WB_VEG_LEAF = { bark: 0, deciduous: 1, evergreen: 2, blossom: 3 } as const;
export const WB_VEG_SEASON = {
  autumn: "#b8862f", autumnDark: "#85622f", blossom: "#f4e1d8", winter: "#7d6a50", frost: "#a9b29b", winterCool: 0.14, dormant: 0.72,
} as const;

/**
 * Wave 3B shin-hanga terrain craft (hb_wb_terrain):
 *   washM / washValue / washHue   a low-frequency world-XZ bokashi tonal wash on up-facing lawns (n.y > 0.7): ±7 % value
 *                                 and a warm/cool hue drift, so rolling lawns print as hand-laid ink washes
 *   stippleM / stipple            fine dry-brush moss/grass stipple (mean-preserving, fwidth-faded with its period)
 *   mossAo / moss                 damp moss darkening where baked AO drops (terrace / boulder / tree feet, ao < 0.75)
 *   aoRamp / aoFloor              the terrain AO ramp (smoothstep) and its cool Prussian floor
 *   courseM / blockM / mortar     staggered stone courses on steep limestone (battered garden walls) + per-block relief
 *   wrap                          diffuse wrap: smooth normals glide across the 4-band ramp without snapping. Gate 3: it
 *                                 opens only on the steep faces (wrapSteep); the flat up-facing lawns keep a plain
 *                                 Lambert capped at lawnCap, under WOODBLOCK_BANDS[2], so 12:00 grass prints rich woodblock
 *                                 green on band 2 instead of chalky paper-highlight putty
 *   winterLawn / winterLawnMix    uFoliage.w cools the green lawns toward a muted frost-olive at their own value, in step
 *                                 with the winter trees and ground cover (never scarlet)
 *   strataGate                    the geological strata seams step aside on dressed ashlar (× (1 − masonry))
 */
export const WB_TERRAIN_CRAFT = {
  washM: 46, washValue: 0.07, washHue: 0.045, stippleM: 0.38, stipple: 0.06,
  mossAo: 0.75, moss: "#3b4a30", mossMix: 0.42,
  aoRamp: [0.25, 0.92] as const, aoFloor: 0.56,
  courseM: 0.9, blockM: 1.55, mortar: 0.3, relief: 0.07, wrap: 0.12,
  wrapSteep: [0.25, 0.6] as const, lawnCap: 0.84, winterLawn: "#7c8a6a", winterLawnMix: 0.28,
} as const;

/**
 * CPU mirror of hb_wb_terrain's diffuse term: the wrap opens with steepness (1 − |n.y| through WB_TERRAIN_CRAFT.wrapSteep)
 * and the up-facing lawns (smoothstep(0.7, 0.85, n.y)) are capped at WB_TERRAIN_CRAFT.lawnCap.
 */
export function terrainLambert(ndl: number, ny: number): number {
  const w = WB_TERRAIN_CRAFT.wrap * smoothstep(WB_TERRAIN_CRAFT.wrapSteep[0], WB_TERRAIN_CRAFT.wrapSteep[1], 1 - Math.abs(ny));
  const l = Math.min(1, Math.max(0, (ndl + w) / (1 + w)));
  const lawn = smoothstep(0.7, 0.85, ny);
  return Math.min(l, 1 + (WB_TERRAIN_CRAFT.lawnCap - 1) * lawn);
}

/**
 * Gate 3 Law 4 night ceiling for unlit PALE albedos (limestone ornament / coping curbs, pale terrain, WB_VEG blossom
 * crowns): as uNight → 1 their finished linear Y sinks under `y`, weighted in by the albedo's paleness (linear luma
 * `pale[0]` → `pale[1]`; blossom crowns always), so the warm amber garden lanterns lead the night scene.
 */
export const WB_NIGHT_PALE = { y: 0.15, pale: [0.16, 0.34] as const, night: [0.3, 0.9] as const } as const;

/** CPU mirror of the WB_NIGHT_PALE ceiling: `albedoY` is the pigment's linear luma, `force` the blossom override. */
export function paleNightCeiling(rgb: readonly [number, number, number], albedoY: number, night: number, force = 0): [number, number, number] {
  const k = smoothstep(WB_NIGHT_PALE.night[0], WB_NIGHT_PALE.night[1], night)
    * Math.max(force, smoothstep(WB_NIGHT_PALE.pale[0], WB_NIGHT_PALE.pale[1], albedoY));
  const y = lumaOf(rgb);
  const fk = 1 + (Math.min(1, WB_NIGHT_PALE.y / Math.max(y, 1e-4)) - 1) * k;
  return rgb.map((v) => v * fk) as [number, number, number];
}

/**
 * Wave 3B woodblock ground cover (hb_wb_groundcover: the WB_GC variant of hb_wb_foliage over groundcover-kit.ts ×
 * archipelago-groundcover.bin). Shin-hanga pigments per archetype (sRGB; index = GROUNDCOVER_ARCHETYPES order), every
 * one — and every seasonal blend of them — outside ALARM_SCARLET_BAND:
 *   grass       painterly sward olive-moss (root → sunlit tip)
 *   understory  shaded fern moss over a warm pine-duff collar (part 0)
 *   maquis      clipped karikomi deep pine / moss green
 *   flowers     green stems (part 0) under soft spring cherry / plum blossom pastel cups (part 1)
 *   rocks       warm Alexandrian limestone ↔ cool basalt grey-ochre, chosen per instance (rigid: no sway)
 *   coastal     lagoon reed / iris blue-green
 *   urban       muted terracotta pot or curb stone (part 0) under a rosemary puff with soft plum bougainvillea
 */
export const WB_GC_PIGMENTS = {
  grass: { root: "#4a5a2e", tip: "#8f9a55" },
  understory: { root: "#33452c", tip: "#5f7a4a", duff: "#6a5640" },
  maquis: { root: "#1f3a2a", tip: "#3e6441" },
  flowers: { root: "#40552f", tip: "#5f7a44", cherry: "#f0d2dc", plum: "#e0c4dc" },
  rocks: { root: "#c2b59a", tip: "#7f7c72" },
  coastal: { root: "#2f5550", tip: "#6f958a" },
  urban: { root: "#3c5a3e", tip: "#b48aa8", pot: "#9a7058", curb: "#a89c84" },
} as const;
/**
 * Seasonal shifts (luminance-preserving, plants only): autumn ochre, winter umber roots → frost-sage tips. The evergreen
 * archetypes (maquis karikomi hedges, coastal reeds) take only a subtle cool frost wash (evergreenWinterMix), so the
 * clipped hedges stay rich pine / moss in winter, in step with the evergreen trees' WB_VEG_SEASON.winterCool.
 */
export const WB_GC_SEASON = {
  autumn: "#a08a48", umber: "#6a5a46", frost: "#9aa592", autumnMix: 0.45, winterMix: 0.6, evergreenWinterMix: 0.14, springLift: 0.06,
} as const;
/** Archetype indices (GROUNDCOVER_ARCHETYPES order) that stay evergreen through winter. */
export const WB_GC_EVERGREEN = [2, 5] as const;
/**
 * Ground tint: the baked terrain colour under each instance (aInstGround.rgb, sRGB u8) is blended into the pigment, a
 * bounded share at the value of the pigment for plant roots (fading out up the blade), and a stronger share for rocks
 * at the ground's own value (bounded by `rockY`), so Wreck Cove stones print in dark basalt tones while limestone island
 * stones stay warm pale stone.
 */
export const WB_GC_GROUND = { root: 0.35, rock: 0.55, rockY: [0.03, 0.5] as const } as const;
/** Per-archetype wind stiffness (0 rigid), terrain tilt follow and camera fade [start, end] m (GROUNDCOVER_FADE twin). */
export const WB_GC_STIFFNESS = [1.0, 0.65, 0.28, 0.95, 0.0, 0.12, 0.0] as const;
export const WB_GC_FOLLOW = [0.15, 0.6, 0.35, 0.15, 0.85, 0.35, 0.0] as const;
export const WB_GC_FADE = [[290, 520], [330, 580], [440, 790], [240, 440], [480, 880], [400, 720], [420, 780]] as const;
/** Ink weight of ground-cover silhouettes (thin: the composite never boxes them). */
export const WB_GC_INK = 0.22;
/** Ground AO at a plant tuft's root (vWbColor.a floor; Gate 3 lifted it from 0.55 so lawn tufts never read as dark specks). */
export const WB_GC_ROOT_AO = 0.68;
/** Law 4: the unlit ground cover never prints above this finished linear Y at full night (lantern pools aside). */
export const WB_GC_NIGHT_Y = 0.15;
export const WB_GC_PROGRAM = "hb_wb_groundcover";

const GC_ORDER = ["grass", "understory", "maquis", "flowers", "rocks", "coastal", "urban"] as const;
const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lumaOf = (c: readonly number[]) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
const mix3 = (a: readonly number[], b: readonly number[], t: number): [number, number, number] => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as [number, number, number];
const atLuma = (hex: string, y: number) => { const c = linearOf(hex), k = Math.max(y, 0.02) / lumaOf(c); return c.map((v) => v * k); };

/** WB_GC ground tint weights and bounds (CPU mirror of wbGcGround): `rock` / `root` share and the bounded ground. */
function groundTint(c: [number, number, number], ground: readonly number[] | undefined, w: number, rock: boolean): [number, number, number] {
  if (!ground || w <= 0) return c;
  const gy = lumaOf(ground);
  if (gy < 1e-3) return c;
  const yc = lumaOf(c);
  const y = rock
    ? Math.min(WB_GC_GROUND.rockY[1], Math.max(WB_GC_GROUND.rockY[0], gy))
    : Math.min(yc * 1.35, Math.max(yc * 0.8, 0.5 * (yc + gy)));
  const g = ground.map((v) => (v * y) / gy);
  return mix3(c, g, w);
}

/**
 * CPU mirror of wbGcPigment (linear RGB): archetype index, part (0 stem/pot/duff, 1 foliage/petal), bladeT, the
 * per-instance variation (0..1), the season weights uFoliage (spring, summer, autumn, winter) and the linear ground
 * colour under the instance (aInstGround.rgb; omitted = no ground tint).
 */
export function groundCoverPigment(
  arch: number, part: number, bladeT: number, instVar: number, foliage: readonly [number, number, number, number],
  ground?: readonly [number, number, number],
): [number, number, number] {
  const P = WB_GC_PIGMENTS;
  const key = GC_ORDER[Math.min(6, Math.max(0, Math.round(arch)))];
  const t = smoothstep(0.05, 0.95, bladeT);
  let c: [number, number, number];
  let plant = 1;
  if (key === "rocks") { c = mix3(linearOf(P.rocks.root), linearOf(P.rocks.tip), smoothstep(0.35, 0.75, instVar)); plant = 0; }
  else if (key === "understory" && part < 0.5) c = linearOf(P.understory.duff);
  else if (key === "flowers" && part > 0.5) c = mix3(linearOf(P.flowers.cherry), linearOf(P.flowers.plum), smoothstep(0.3, 0.7, instVar));
  else if (key === "urban" && part < 0.5) { c = instVar > 0.78 ? linearOf(P.urban.curb) : linearOf(P.urban.pot); plant = 0; }
  else if (key === "urban") c = mix3(linearOf(P.urban.root), linearOf(P.urban.tip), step(0.46, instVar) * smoothstep(0.52, 0.9, bladeT));
  else c = mix3(linearOf(P[key].root), linearOf(P[key].tip), t);
  const a = Math.min(6, Math.max(0, Math.round(arch)));
  if (key === "rocks") c = groundTint(c, ground, WB_GC_GROUND.rock, true);
  else if (plant > 0 && !(key === "flowers" && part > 0.5)) c = groundTint(c, ground, WB_GC_GROUND.root * (1 - t), false);
  const [sp, , au, wi] = foliage;
  if (plant > 0) {
    c = c.map((v) => v * (1 + WB_GC_SEASON.springLift * sp)) as [number, number, number];
    const y0 = lumaOf(c);
    c = mix3(c, atLuma(WB_GC_SEASON.autumn, y0), au * WB_GC_SEASON.autumnMix);
    const evergreen = (WB_GC_EVERGREEN as readonly number[]).includes(a);
    const winter = evergreen ? atLuma(WB_GC_SEASON.frost, y0) : mix3(atLuma(WB_GC_SEASON.umber, y0), atLuma(WB_GC_SEASON.frost, y0), t);
    c = mix3(c, winter, wi * (evergreen ? WB_GC_SEASON.evergreenWinterMix : WB_GC_SEASON.winterMix));
  }
  return c.map((v) => v * (0.92 + 0.16 * instVar)) as [number, number, number];
}
function step(edge: number, x: number): number { return x < edge ? 0 : 1; }

/** CPU mirror of the WB_GC night clamp: above WB_GC_NIGHT_Y the unlit body is scaled down as the night closes. */
export function groundCoverNight(rgb: readonly [number, number, number], night: number): [number, number, number] {
  const k = smoothstep(0.3, 0.9, night), y = lumaOf(rgb);
  const f = 1 + (Math.min(1, WB_GC_NIGHT_Y / Math.max(y, 1e-4)) - 1) * k;
  return rgb.map((v) => v * f) as [number, number, number];
}

const gcVec3s = (keyOf: (i: number) => string) => GC_ORDER.map((_, i) => v3(linearOf(keyOf(i)))).join(", ");

/**
 * WB_GC instance frame (shared by hb_wb_groundcover and its rock depth twin): HBGC aInstPos (x, y, z, yaw), aInstGround
 * (rgb, scaleNorm) and aInstMeta (normal xz, variant, arch | phase) → an orthogonal TRS whose rotation tilts up toward
 * the terrain normal by the archetype's follow. Normals use the exact inverse-transpose of that orthogonal TRS (never
 * mat3 of a matrix applied raw to a normal).
 */
export const WB_GC_POSE_GLSL = /* glsl */ `
const float WB_GC_FOLLOW[7] = float[7](${WB_GC_FOLLOW.map(f).join(", ")});
float wbGcArch(vec4 meta) { return floor(floor(meta.w * 255.0 + 0.5) * 0.03125); }
vec3 wbGcTerrainN(vec4 meta) {
  vec2 t = meta.xy * 2.0 - 1.0;
  float l2 = dot(t, t);
  if (l2 > 0.99) t *= inversesqrt(l2) * 0.995;
  return normalize(vec3(t.x, sqrt(max(0.0, 1.0 - dot(t, t))), t.y));
}
// Rodrigues rotation taking +Y onto b (b.y > 0), composed with the yaw spin and a uniform scale: columns stay orthogonal
mat3 wbGcFrame(float yaw, float scale, vec3 tn, float follow) {
  vec3 b = normalize(mix(vec3(0.0, 1.0, 0.0), tn, follow));
  float k = 1.0 / (1.0 + b.y);
  mat3 tilt = mat3(vec3(1.0 - b.x * b.x * k, -b.x, -b.x * b.z * k), b, vec3(-b.x * b.z * k, -b.z, 1.0 - b.z * b.z * k));
  float cy = cos(yaw), sy = sin(yaw);
  mat3 spin = mat3(vec3(cy, 0.0, -sy), vec3(0.0, 1.0, 0.0), vec3(sy, 0.0, cy));
  return tilt * spin * scale;
}
// exact inverse-transpose of an orthogonal TRS: each column divided by its squared length
vec3 wbGcNormal(mat3 m, vec3 n) {
  vec3 c0 = m[0], c1 = m[1], c2 = m[2];
  return normalize(c0 * (n.x / max(dot(c0, c0), 1e-6)) + c1 * (n.y / max(dot(c1, c1), 1e-6)) + c2 * (n.z / max(dot(c2, c2), 1e-6)));
}
`;

/** WB_GC vertex declarations: instance attributes, pigments, seasons, fade and the flower scale. */
const WB_GC_VERT_DECL = /* glsl */ `
in float aBladeT;
in float aPart;
in vec4 aInstPos;
in vec4 aInstGround;
in vec4 aInstMeta;
uniform vec4 uFoliage;
uniform float uWbFlowerScale;
out vec3 vWbGc;
${WB_GC_POSE_GLSL}
const vec2 WB_GC_FADE[7] = vec2[7](${WB_GC_FADE.map((d) => `vec2(${f(d[0])}, ${f(d[1])})`).join(", ")});
const float WB_GC_STIFF[7] = float[7](${WB_GC_STIFFNESS.map(f).join(", ")});
const vec3 WB_GC_ROOT[7] = vec3[7](${gcVec3s((i) => WB_GC_PIGMENTS[GC_ORDER[i]].root)});
const vec3 WB_GC_TIP[7] = vec3[7](${gcVec3s((i) => WB_GC_PIGMENTS[GC_ORDER[i]].tip)});
const vec3 WB_GC_DUFF = ${v3(linearOf(WB_GC_PIGMENTS.understory.duff))};
const vec3 WB_GC_CHERRY = ${v3(linearOf(WB_GC_PIGMENTS.flowers.cherry))};
const vec3 WB_GC_PLUM = ${v3(linearOf(WB_GC_PIGMENTS.flowers.plum))};
const vec3 WB_GC_POT = ${v3(linearOf(WB_GC_PIGMENTS.urban.pot))};
const vec3 WB_GC_CURB = ${v3(linearOf(WB_GC_PIGMENTS.urban.curb))};
const vec3 WB_GC_AUTUMN = ${v3(linearOf(WB_GC_SEASON.autumn))};
const vec3 WB_GC_UMBER = ${v3(linearOf(WB_GC_SEASON.umber))};
const vec3 WB_GC_FROST = ${v3(linearOf(WB_GC_SEASON.frost))};
float wbGcLuma(vec3 c) { return dot(c, ${v3(LUMA)}); }
vec3 wbGcAt(vec3 c, float y) { return c * (max(y, 0.02) / wbGcLuma(c)); }
// the baked ground under the instance (linear, AO folded): rocks take its tone at its own (bounded) value, plant roots a
// bounded share at a value pulled halfway toward the ground (lighter, never detached dark specks)
vec3 wbGcGround(vec3 c, vec3 g, float w, bool rock) {
  float gy = wbGcLuma(g);
  if (gy < 1e-3 || w <= 0.0) return c;
  float yc = wbGcLuma(c);
  float y = rock ? clamp(gy, ${f(WB_GC_GROUND.rockY[0])}, ${f(WB_GC_GROUND.rockY[1])}) : clamp(0.5 * (yc + gy), yc * 0.8, yc * 1.35);
  return mix(c, g * (y / gy), w);
}
// groundCoverPigment twin: shin-hanga pigment by archetype / part / height, cohesive luminance-preserving seasons
vec3 wbGcPigment(int a, float part, float bt, float v, vec3 g) {
  float t = smoothstep(0.05, 0.95, bt);
  vec3 c = mix(WB_GC_ROOT[a], WB_GC_TIP[a], t);
  float plant = 1.0;
  if (a == 4) { c = mix(WB_GC_ROOT[4], WB_GC_TIP[4], smoothstep(0.35, 0.75, v)); plant = 0.0; }
  else if (a == 1 && part < 0.5) c = WB_GC_DUFF;
  else if (a == 3 && part > 0.5) c = mix(WB_GC_CHERRY, WB_GC_PLUM, smoothstep(0.3, 0.7, v));
  else if (a == 6 && part < 0.5) { c = v > 0.78 ? WB_GC_CURB : WB_GC_POT; plant = 0.0; }
  else if (a == 6) c = mix(WB_GC_ROOT[6], WB_GC_TIP[6], step(0.46, v) * smoothstep(0.52, 0.9, bt));
  if (a == 4) c = wbGcGround(c, g, ${f(WB_GC_GROUND.rock)}, true);
  else if (plant > 0.5 && !(a == 3 && part > 0.5)) c = wbGcGround(c, g, ${f(WB_GC_GROUND.root)} * (1.0 - t), false);
  if (plant > 0.5) {
    c *= 1.0 + ${f(WB_GC_SEASON.springLift)} * uFoliage.x;
    float y0 = wbGcLuma(c);
    c = mix(c, wbGcAt(WB_GC_AUTUMN, y0), uFoliage.z * ${f(WB_GC_SEASON.autumnMix)});
    // evergreen maquis karikomi and coastal reeds: only a subtle cool frost wash (never the dormant umber)
    bool evergreen = ${WB_GC_EVERGREEN.map((i) => `a == ${i}`).join(" || ")};
    vec3 winter = evergreen ? wbGcAt(WB_GC_FROST, y0) : mix(wbGcAt(WB_GC_UMBER, y0), wbGcAt(WB_GC_FROST, y0), t);
    c = mix(c, winter, uFoliage.w * (evergreen ? ${f(WB_GC_SEASON.evergreenWinterMix)} : ${f(WB_GC_SEASON.winterMix)}));
  }
  return c * (0.92 + 0.16 * v);
}
`;

/** WB_GC vertex body: replaces the instanced/local transform with the HBGC instance frame, gust sway and fade. */
const WB_GC_VERT_MAIN = /* glsl */ `
  float gcArchF = wbGcArch(aInstMeta);
  int gcA = int(clamp(gcArchF, 0.0, 6.0));
  float gcVar = aInstMeta.z;
  float gcPhase = fract(floor(aInstMeta.w * 255.0 + 0.5) * 0.03125);
  vec3 gcTn = wbGcTerrainN(aInstMeta);
  float gcDist = length(cameraPosition - aInstPos.xyz);
  float gcVis = (1.0 - smoothstep(WB_GC_FADE[gcA].x, WB_GC_FADE[gcA].y, gcDist)) * (gcA == 3 ? uWbFlowerScale : 1.0);
  // rocks keep a static pose (no viewer-distance shrink / sink): their key-shadow depth twin poses them identically
  // (createWoodblockRockDepthMaterial) and the CPU far cull hides them past HBGC_FAR_CULL_ALL_DISTANCE
  if (gcA == 4) gcVis = 1.0;
  mat3 gcM = wbGcFrame(aInstPos.w, (0.4 + aInstGround.w * 1.2) * max(gcVis, 1e-3), gcTn, WB_GC_FOLLOW[gcA]);
  vec4 world = modelMatrix * vec4(aInstPos.xyz + gcM * position - vec3(0.0, (1.0 - gcVis) * 0.14, 0.0), 1.0);
  // gust sway on the plant archetypes only (rocks, pots and curbs stay rigid), tip-weighted, each tuft on its own phase
  float gcSway = WB_GC_STIFF[gcA] * aBladeT * aBladeT * (0.75 + 0.5 * gcPhase);
  if (gcSway > 1e-3) world.xyz += hbSway(world.xyz, gcSway);
  // roots inherit the terrain normal (no crease ink where a tuft meets its lawn); tips tilt toward their own geometry
  vec3 gcGeomN = wbGcNormal(gcM, n);
  float gcNormMix = (gcA == 0 || gcA == 3) ? smoothstep(0.12, 0.95, aBladeT) * 0.62
    : gcA == 1 ? (aPart < 0.5 ? 0.25 : smoothstep(0.08, 0.92, aBladeT) * 0.68)
    : (gcA == 2 || gcA == 5) ? mix(0.18, 0.85, smoothstep(0.0, 0.75, aBladeT)) : 0.92;
  n = normalize(mix(gcTn, gcGeomN, gcNormMix));
  float gcRigid = (gcA == 4 || (gcA == 6 && aPart < 0.5)) ? 1.0 : 0.0;
  // ground AO: tuft roots and rock feet sink into the lawn's cool shade
  float gcAo = gcRigid > 0.5 ? mix(0.6, 1.0, smoothstep(-0.08, 0.12, position.y)) : mix(${f(WB_GC_ROOT_AO)}, 1.0, smoothstep(0.0, 0.7, aBladeT));
  vWbColor = vec4(wbGcPigment(gcA, aPart, aBladeT, gcVar, aInstGround.rgb), gcAo);
  vWbGc = vec3(aBladeT, gcRigid, gcVar);
`;

/** Defines that select a kind's branch; HB_LITE is added by the material owner per tier. */
export function woodblockDefines(kind: WoodblockKind, opts: WoodblockProgramOptions = {}): Record<string, string> {
  const d: Record<string, string> = { [`WB_${kind.toUpperCase()}`]: "" };
  if (opts.objectAttr) d.WB_OBJECT_ATTR = "";
  if (opts.map) d.WB_MAP = "";
  if (opts.alphaCut) d.WB_ALPHA_CUT = "";
  if (opts.patternAttr && kind === "arch") d.WB_PATTERN_ATTR = "";
  if (opts.gc && kind === "foliage") d.WB_GC = "";
  else if (opts.veg && kind === "foliage") d.WB_VEG = "";
  return d;
}

export const WOODBLOCK_VERT = /* glsl */ `
out vec3 vWbWorld;
out vec3 vWbNormal;
out vec3 vWbViewNormal;
out vec4 vWbColor;
out vec2 vWbUv;
out float vWbObject;
#ifdef WB_OBJECT_ATTR
in float _objectid;
#endif
#ifdef WB_PATTERN_ATTR
in float _wbpattern;
out float vWbPattern;
#endif
#ifdef WB_EMISSIVE
// P1-13 window panes (prepareWindowGeometry): hbWin = (u, v, width m, height m), hbWinC = the pane centre; lanterns and
// civic glass have neither (defaultAttributeValues zero them, so vWbPane.w = 0 there)
in vec4 hbWin;
in vec3 hbWinC;
out vec4 vWbPane;
#endif
#ifdef WB_VEG
in vec4 aVegMeta;
in float _wbleaf;
out vec3 vWbVeg;
#endif
#if defined(WB_VEG) || defined(WB_GC)
${SWAY_VERTEX_DECL}
#endif
#ifdef WB_GC
${WB_GC_VERT_DECL}
#endif
void main() {
  vec4 local = vec4(position, 1.0);
  vec3 n = normal;
#ifdef WB_GC
${WB_GC_VERT_MAIN}
#else
#ifdef USE_INSTANCING
  local = instanceMatrix * local;
  // exact inverse-transpose of an orthogonal TRS (sway.ts twin): a non-uniform scaleXZ / scaleY never bends the normal
  vec3 ic0 = instanceMatrix[0].xyz, ic1 = instanceMatrix[1].xyz, ic2 = instanceMatrix[2].xyz;
  n = normalize(ic0 * (n.x / max(dot(ic0, ic0), 1e-6)) + ic1 * (n.y / max(dot(ic1, ic1), 1e-6)) + ic2 * (n.z / max(dot(ic2, ic2), 1e-6)));
#endif
  vec4 world = modelMatrix * local;
#endif
#ifdef WB_VEG
  // the gust sway bends the crown downwind (the default depth pass casts it still, by contract)
  if (_sway > 0.5) world.xyz += hbSway(world.xyz, _sway * 0.01 * aVegMeta.z);
  vWbVeg = vec3(_wbleaf, aVegMeta.y, fract(aVegMeta.x));
#endif
  vWbWorld = world.xyz;
  vWbNormal = normalize(mat3(modelMatrix) * n);
  vWbViewNormal = normalize(mat3(viewMatrix) * vWbNormal);
#if defined(WB_GC)
  // (vWbColor: the pigment and ground AO written by the instance frame above)
#elif defined(USE_COLOR_ALPHA)
  vWbColor = color;
#elif defined(USE_COLOR)
  vWbColor = vec4(color, 1.0);
#else
  vWbColor = vec4(1.0);
#endif
  vWbUv = uv;
#if defined(WB_VEG)
  // one ink object per tree: protoId × seed byte hashed into the cell id range
  vWbObject = ${f(OBJECT_ID_FIRST)} + mod(floor(aVegMeta.x * 256.0) * 7.0, ${f(OBJECT_ID_LAST - OBJECT_ID_FIRST + 1)});
#elif defined(WB_OBJECT_ATTR)
  vWbObject = _objectid;
#else
  vWbObject = -1.0;
#endif
#ifdef WB_PATTERN_ATTR
  vWbPattern = _wbpattern;
#endif
#ifdef WB_EMISSIVE
  // the pane's own hash (windowPaneHash twin): every vertex of a pane shares hbWinC, so the whole pane takes one value
  vec3 ph = fract(hbWinC * vec3(0.1031, 0.1030, 0.0973));
  ph += dot(ph, ph.yzx + 33.33);
  vWbPane = vec4(hbWin.xy, fract((ph.x + ph.y) * ph.z), step(1e-4, hbWin.z));
#endif
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const WOODBLOCK_FRAG = /* glsl */ `
layout(location = 0) out vec4 gColor;
#ifndef HB_LITE
layout(location = 1) out vec4 gInk;
#endif
in vec3 vWbWorld;
in vec3 vWbNormal;
in vec3 vWbViewNormal;
in vec4 vWbColor;
in vec2 vWbUv;
in float vWbObject;
uniform vec3 uWbBase;
uniform float uWbObjectId, uWbInk, uWbThin, uWbGold;
#ifdef WB_MAP
uniform sampler2D uWbMap;
#endif
#ifdef WB_ALPHA_CUT
uniform float uWbAlphaCut;
#endif
#ifdef WB_EMISSIVE
uniform vec3 uWbEmissive;
uniform float uWbEmissiveCap;
uniform float uWbIsLantern;
in vec4 vWbPane;
const vec3 WB_LANTERN_HONEY = ${v3(linearOf(WB_LANTERN_HONEY))};
#endif
uniform float uWbLadderRef;
uniform float uWbDetail;
#ifdef WB_PATTERN_ATTR
in float vWbPattern;
#endif
#ifdef WB_VEG
in vec3 vWbVeg;
uniform vec4 uFoliage;
uniform float uSeasonPhase;
const vec3 WB_VEG_AUTUMN = ${v3(linearOf(WB_VEG_SEASON.autumn))};
const vec3 WB_VEG_AUTUMN_DARK = ${v3(linearOf(WB_VEG_SEASON.autumnDark))};
const vec3 WB_VEG_BLOSSOM = ${v3(linearOf(WB_VEG_SEASON.blossom))};
const vec3 WB_VEG_WINTER = ${v3(linearOf(WB_VEG_SEASON.winter))};
const vec3 WB_VEG_FROST = ${v3(linearOf(WB_VEG_SEASON.frost))};
// the kit's hbLeafFall: full winter, and the last weeks of autumn
float wbVegFall() { return clamp(uFoliage.w + uFoliage.z * smoothstep(0.84, 0.93, uSeasonPhase) * 0.55, 0.0, 1.0); }
#endif
#ifdef WB_GC
in vec3 vWbGc;   // x bladeT, y rigid (rock / pot / curb), z per-instance variation
#endif
#ifdef WB_TERRAIN
uniform vec4 uFoliage;   // season weights (spring, summer, autumn, winter): the winter lawn cooling
#endif
uniform float uAtlasMix;
${WB_INK_GLSL}
${WB_TONE_GLSL}
${LAMP_WAVE_GLSL}
${WB_SURFACE_PARS_GLSL}
${WB_CARVE_GLSL}
#ifdef WB_FOLIAGE
// gamma-space HSL saturation of red-led pixels capped at ${WB_DUSK_BLOSSOM_SAT} (pastelCap mirrors it at k = 1)
vec3 wbPastelCap(vec3 c, float k) {
  if (k <= 0.0) return c;
  vec3 g = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
  float mx = max(g.r, max(g.g, g.b)), mn = min(g.r, min(g.g, g.b));
  float l = 0.5 * (mx + mn);
  float s = (mx - mn) / max(1.0 - abs(2.0 * l - 1.0), 1e-4);
  float warm = smoothstep(0.02, 0.08, g.r - max(g.g, g.b));
  if (s <= ${f(WB_DUSK_BLOSSOM_SAT)} || warm <= 0.0) return c;
  vec3 capped = pow(vec3(l) + (g - vec3(l)) * (${f(WB_DUSK_BLOSSOM_SAT)} / s), vec3(2.2));
  return mix(c, capped, warm * k);
}
#endif
#if defined(WB_FOLIAGE) || defined(WB_TERRAIN)
${WB_SCARLET_GUARD_GLSL}
#endif
// P1-01: the ramp's cool shade band (wbRamp at min(light, ${f(WB_SHADOW_WASH.shadeLight)}), same core and shade pigments): what a cast key
// shadow or a cloud shadow prints over a lit face, reached through the continuous shadow wash, never a band step
vec3 wbRampShade(vec3 albedo, float light, vec3 inkShadow, vec3 coolShadow) {
  vec3 core = mix(albedo * 0.26 * wbHue(coolShadow, 0.7), inkShadow, ${f(WB_RAMP.coreInk)});
  vec3 shade = albedo * 0.54 * wbHue(coolShadow, 0.48);
  return mix(core, shade, wbStep(min(light, ${f(WB_SHADOW_WASH.shadeLight)}), ${f(WOODBLOCK_BANDS[0])}));
}
// P1-06 bero-ai storm curve (beroAi mirrors it): the DEWS contraction pulls the darks almost wholly into Prussian indigo
// (${f(WB_BERO_AI.dark)}) and the pale stone less (${f(WB_BERO_AI.pale)}), luminance-weighted, instead of a flat 40 % neutral grey
vec3 wbBeroAi(vec3 c, float sat) {
  float y = wbLuma(c);
  vec3 toward = mix(vec3(y), y * WB_PRUSSIAN_HUE, mix(${f(WB_BERO_AI.dark)}, ${f(WB_BERO_AI.pale)}, smoothstep(${f(WB_BERO_AI.y[0])}, ${f(WB_BERO_AI.y[1])}, y)));
  return mix(toward, c, clamp(sat, 0.0, 1.0));
}
void main() {
  vec4 base = vec4(uWbBase, 1.0) * vec4(vWbColor.rgb, 1.0);
#ifdef WB_MAP
  base *= texture(uWbMap, vWbUv);
#endif
  // (the WB_ALPHA_CUT cut-out runs at the very end, after the last fwidth: derivatives stay defined across every 2×2 quad)
  vec3 n = normalize(vWbNormal);
  vec3 vn = normalize(vWbViewNormal);
#ifdef WB_FOLIAGE
  if (!gl_FrontFacing) { n = -n; vn = -vn; }
#endif
  vec3 V = normalize(cameraPosition - vWbWorld);
  vec3 L = normalize(uSunDir);
  float ndl = dot(n, L);
#ifdef WB_FOLIAGE
  // massed crowns read as one silhouette: half-Lambert wrap capped under band 3 (like WB_TERRAIN_CRAFT.lawnCap)
  float lambert = min(clamp(ndl * 0.5 + 0.5, 0.0, 1.0) * 0.92, ${f(WB_FOLIAGE_LIGHT_CAP)});
#ifdef WB_GC
  // ground-cover rocks, pots and curbs are solid: a near-Lambert with a touch of wrap
  lambert = mix(lambert, clamp((ndl + 0.1) / 1.1, 0.0, 1.0), vWbGc.y);
#endif
#elif defined(WB_TERRAIN)
  // a soft diffuse wrap on the steep faces only: smooth spline-sculpted slopes glide across the 4-band ramp instead of
  // snapping band to band, while the flat up-facing lawns keep a plain Lambert capped under band 3 (terrainLambert
  // mirrors it), so 12:00 grass prints rich woodblock green, never chalky paper-highlight putty
  float tWrap = ${f(WB_TERRAIN_CRAFT.wrap)} * smoothstep(${f(WB_TERRAIN_CRAFT.wrapSteep[0])}, ${f(WB_TERRAIN_CRAFT.wrapSteep[1])}, 1.0 - abs(n.y));
  float lambert = min(clamp((ndl + tWrap) / (1.0 + tWrap), 0.0, 1.0), mix(1.0, ${f(WB_TERRAIN_CRAFT.lawnCap)}, smoothstep(0.7, 0.85, n.y)));
#elif defined(WB_ARCH)
  // P1-01 noon arch wrap (archLambert mirrors it): a high sun grazes the walls (cos 58° = 0.53, a hair over band 2's
  // ${f(WOODBLOCK_BANDS[1])}), so a gently curved course split between sun plane and shade; under a high sun a wrap of up to
  // ${f(WB_ARCH_WRAP.k)} lifts every sun-facing wall clear of the edge (a low sun keeps its plain Lambert drama)
  float aWrap = ${f(WB_ARCH_WRAP.k)} * smoothstep(${f(WB_ARCH_WRAP.sunY[0])}, ${f(WB_ARCH_WRAP.sunY[1])}, L.y);
  float lambert = clamp((ndl + aWrap) / (1.0 + aWrap), 0.0, 1.0);
#else
  float lambert = max(ndl, 0.0);
#endif
  // P1-01: the crisp band steps (wbStep) see the geometric form light only; the cast key shadow and the drifting cloud
  // shadow wash over the printed ramp continuously afterwards (shadowWash), so a PCF penumbra or a 100 m-soft cloud
  // edge never snaps into a 1-px band cliff or a vertical seam down a bridge course
  float keyShadow = wbKeyShadow(vWbWorld, n);
  float shadow = keyShadow * hbCloudShadow(vWbWorld.xz);
  float shadowWash = smoothstep(${f(WB_SHADOW_WASH.s[0])}, ${f(WB_SHADOW_WASH.s[1])}, shadow);
  // RT1 inShadow bit: the cast key shadow alone (a drifting cloud edge never flips the keyline weight)
  float inShadow = 1.0 - step(${f(WB_SHADOW_WASH.inShadow)}, keyShadow);
  float light = lambert;
  vec3 albedo = base.rgb;
  vec3 wp = vWbWorld;
#ifdef WB_VEG
  float leafK = floor(vWbVeg.x + 0.5);
  float leaf = step(0.5, leafK);
  float deciduous = leaf * (1.0 - step(abs(leafK - ${f(WB_VEG_LEAF.evergreen)}), 0.25));
  float seed = vWbVeg.z;
  albedo *= vWbVeg.y * mix(vec3(1.0), vec3(1.0) + 0.07 * (seed - 0.5) * vec3(1.0, 0.35, -0.7), leaf);
  float lum0 = wbLuma(albedo);
  // spring: the almond blossom pales toward a warm paper white
  float blossom = step(abs(leafK - ${f(WB_VEG_LEAF.blossom)}), 0.25);
  float fall = wbVegFall() * deciduous;
  albedo = mix(albedo, WB_VEG_BLOSSOM * max(lum0, 0.02) / wbLuma(WB_VEG_BLOSSOM) * 1.15, blossom * uFoliage.x * 0.55);
  // autumn: explicit ochre-amber stops per seed (no lum0 scaling, so pale pink almonds never bleach to dull cream)
  vec3 autumnStop = mix(WB_VEG_AUTUMN_DARK, WB_VEG_AUTUMN, smoothstep(0.1, 0.9, seed)) * clamp(vWbVeg.y, 0.72, 1.15);
  albedo = mix(albedo, autumnStop, deciduous * uFoliage.z * (0.65 + 0.3 * seed));
  // late autumn / winter: no leaf drops out (the crown stays one cohesive block, true to its depth shadow); the
  // deciduous crowns re-print in a dormant umber and the almonds in a pale frost-sage, each at the pigment's own value
  vec3 dormant = mix(WB_VEG_WINTER / wbLuma(WB_VEG_WINTER), WB_VEG_FROST / wbLuma(WB_VEG_FROST), blossom) * max(lum0, 0.02);
  albedo = mix(albedo, dormant, fall * ${f(WB_VEG_SEASON.dormant)});
  // winter: evergreen needles cool a touch toward the mood's shade
  albedo = mix(albedo, albedo * wbHue(uWbCoolShadow, 0.6), leaf * (1.0 - deciduous) * uFoliage.w * ${f(WB_VEG_SEASON.winterCool)});
#endif
#ifdef WB_FOLIAGE
  // carved needle-fan tufts: the mid / lit band edges are cut into clustered fans (light nudged ±0.09), so a crown
  // reads as a hand-cut foliage block, never a smooth blob; fades with its period
  vec3 tq = wp * vec3(0.9, 1.15, 0.9);
  float fan = sin(tq.x * 2.1 + 1.7 * sin(tq.z * 1.3)) * sin(tq.z * 1.9 + 1.4 * sin(tq.y * 1.6)) * sin(tq.y * 2.6 + 0.8 * tq.x);
  float tuftFade = wbCarveFade(fwidth(tq.x * 0.33) + fwidth(tq.y * 0.42));
#ifdef WB_GC
  tuftFade *= 1.0 - vWbGc.y;
#endif
  float fanMask = smoothstep(0.22, 0.5, light) * (1.0 - smoothstep(0.60, 0.78, light));
#ifdef WB_GC
  float fCap = mix(${f(WB_FOLIAGE_LIGHT_CAP)}, 1.0, vWbGc.y);
#else
  float fCap = ${f(WB_FOLIAGE_LIGHT_CAP)};
#endif
  light = clamp(light + 0.09 * fan * tuftFade * fanMask, 0.0, fCap);
#endif
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  float steep = smoothstep(0.35, 0.8, 1.0 - abs(n.y));
  float wallUp = 1.0 - smoothstep(0.55, 0.9, n.y);
  vec2 fuv = wbFaceUv(wp, n);
#endif
#ifdef WB_TERRAIN
  // limestone / basalt strata: a crisp seam every ${f(WB_CARVE.strataM)} m of (gently undulating) elevation, and vertical
  // cleavage joints, staggered per stratum, on the steep dark basalt faces; both fade to mean pigment with distance
  float sh = (wp.y + 0.7 * sin(wp.x * 0.045 + wp.z * 0.031) + 0.45 * sin(wp.z * 0.07 - wp.x * 0.02)) / ${f(WB_CARVE.strataM)};
  float strata = wbSeam(sh, 0.04);
  float basalt = 1.0 - smoothstep(0.06, 0.2, wbLuma(albedo));
  // battered garden walls / dressed limestone (steep light stone, never the dark basalt cleavage): the geological strata
  // step aside there (× (1 − masonry)), so a ${f(WB_CARVE.strataM)} m seam never cuts across the ${f(WB_TERRAIN_CRAFT.courseM)} m ashlar courses
  float masonry = smoothstep(0.55, 0.85, 1.0 - abs(n.y)) * (1.0 - basalt) * smoothstep(0.12, 0.22, wbLuma(albedo));
  float ju = fuv.x / ${f(WB_CARVE.jointM)};
  float joint = wbSeamW(ju + wbHash12(vec2(floor(sh), 3.7)), fwidth(ju), 0.035);
  albedo *= 1.0 - steep * (0.2 * strata * (1.0 - masonry) + 0.14 * joint * basalt);
  // shin-hanga bokashi on the up-facing lawns: a low-frequency world-XZ tonal wash (±${Math.round(WB_TERRAIN_CRAFT.washValue * 100)} % value and a warm/cool
  // hue drift) laid like a hand-wiped block, then a fine dry-brush moss stipple that fades to its mean with its period
  float lawn = smoothstep(0.7, 0.85, n.y);
  vec2 wq = wp.xz / ${f(WB_TERRAIN_CRAFT.washM)};
  float wash = sin(wq.x * 1.7 + 1.3 * sin(wq.y * 1.1)) * sin(wq.y * 1.4 - 0.9 * sin(wq.x * 0.8 + 0.6));
  albedo *= 1.0 + ${f(WB_TERRAIN_CRAFT.washValue)} * wash * lawn;
  albedo *= mix(vec3(1.0), vec3(1.0 + ${f(WB_TERRAIN_CRAFT.washHue)} * wash, 1.0, 1.0 - ${f(WB_TERRAIN_CRAFT.washHue)} * wash), lawn);
  // winter: the green lawns cool toward a muted frost-olive at their own value, cohesive with the winter crowns and the
  // ground cover (sand, stone and basalt are not green and keep their pigment)
  const vec3 WB_LAWN_FROST = ${v3(linearOf(WB_TERRAIN_CRAFT.winterLawn))};
  float green = smoothstep(0.005, 0.04, albedo.g - max(albedo.r, albedo.b));
  albedo = mix(albedo, WB_LAWN_FROST * (wbLuma(albedo) / wbLuma(WB_LAWN_FROST)), lawn * green * uFoliage.w * ${f(WB_TERRAIN_CRAFT.winterLawnMix)});
  vec2 sq = wp.xz / ${f(WB_TERRAIN_CRAFT.stippleM)};
  float brushS = sin(sq.x * 6.2831853 + 2.1 * sin(sq.y * 2.3)) * sin(sq.y * 10.681415 + 1.6 * sin(sq.x * 1.3));
  float stipple = brushS * (0.75 + 0.5 * sin(sq.x * 0.37 + 1.9 * sin(sq.y * 0.29)));
  albedo *= 1.0 + ${f(WB_TERRAIN_CRAFT.stipple)} * stipple * lawn * wbCarveFade(fwidth(sq.x) + fwidth(sq.y));
  // damp moss at terrace, boulder and tree feet (baked AO < ${f(WB_TERRAIN_CRAFT.mossAo)}): darker, cooler, greener
  const vec3 WB_MOSS = ${v3(linearOf(WB_TERRAIN_CRAFT.moss))};
  float damp = 1.0 - smoothstep(0.4, ${f(WB_TERRAIN_CRAFT.mossAo)}, clamp(vWbColor.a, 0.0, 1.0));
  albedo = mix(albedo, albedo * 0.8 * wbHue(WB_MOSS, 0.55), damp * ${f(WB_TERRAIN_CRAFT.mossMix)} * (1.0 - steep));
  // battered garden walls / dressed limestone: staggered ${f(WB_TERRAIN_CRAFT.courseM)} m stone courses with faint mortar and a per-block
  // pillowed relief on the face (wbFaceUv), only on the masonry mask above
  float crow = fuv.y / ${f(WB_TERRAIN_CRAFT.courseM)};
  float ccol = fuv.x / ${f(WB_TERRAIN_CRAFT.blockM)} + 0.5 * mod(floor(crow), 2.0);
  float cFw = fwidth(fuv.x / ${f(WB_TERRAIN_CRAFT.blockM)});
  float cFade = wbCarveFade(cFw) * masonry;
  float cMortar = max(wbSeam(crow, 0.035), wbSeamW(ccol, cFw, 0.02));
  vec2 cell = fract(vec2(ccol, crow)) - 0.5;
  float pillow = 1.0 - 4.0 * max(cell.x * cell.x, cell.y * cell.y);
  albedo *= 1.0 + ${f(WB_TERRAIN_CRAFT.relief)} * (pillow - 0.5 + 0.6 * (wbHash12(floor(vec2(ccol, crow))) - 0.5)) * cFade;
  albedo = mix(albedo, albedo * 0.55 * wbHue(uWbInkShadow, 0.6), cMortar * masonry * ${f(WB_TERRAIN_CRAFT.mortar)});
#endif
#ifdef WB_ARCH
  // procedural architectural carving, by recovered kit pattern (Blender Pharos / civic kit) or by pigment + attitude
  float lum = wbLuma(albedo), warmth = albedo.r / max(albedo.b, 1e-3);
#ifdef WB_PATTERN_ATTR
  float pid = floor(vWbPattern + 0.5);
  float isStone = step(abs(pid - ${f(KIT_PATTERNS.ashlar)}), 0.25) + 0.35 * step(abs(pid - ${f(KIT_PATTERNS.plain)}), 0.25);
  float isRoof = step(abs(pid - ${f(KIT_PATTERNS.tiles)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.slate)}), 0.25);
  float isTimber = step(abs(pid - ${f(KIT_PATTERNS.boards)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.planks_x)}), 0.25)
    + step(abs(pid - ${f(KIT_PATTERNS.planks_y)}), 0.25) + step(abs(pid - ${f(KIT_PATTERNS.strakes)}), 0.25);
  isStone *= 1.0 - smoothstep(0.7, 0.95, abs(n.y));
#else
  float isStone = (1.0 - smoothstep(0.35, 0.6, abs(n.y))) * smoothstep(0.15, 0.3, lum);
  float isRoof = smoothstep(0.3, 0.55, n.y) * (1.0 - smoothstep(0.92, 0.98, n.y)) * (1.0 - smoothstep(0.06, 0.14, lum)) * (1.0 - step(1.3, warmth));
  float isTimber = smoothstep(1.8, 2.6, warmth) * (1.0 - smoothstep(0.1, 0.2, lum)) * (1.0 - isRoof);
#endif
  // staggered ${f(WB_CARVE.courseM)} m ashlar courses: faint sumi mortar ticks and ±${Math.round(WB_CARVE.blockVar * 100)} % warm mineral block variation
  float row = fuv.y / ${f(WB_CARVE.courseM)};
  float colu = fuv.x / ${f(WB_CARVE.blockM)};
  float colm = colu + 0.5 * mod(floor(row), 2.0);
  float colFw = fwidth(colu);
  float mortar = max(wbSeam(row, 0.03), wbSeamW(colm, colFw, 0.016));
  float blockK = wbCarveFade(colFw) * isStone;
  albedo *= 1.0 + ${f(2 * WB_CARVE.blockVar)} * (wbHash12(floor(vec2(row, colm))) - 0.5) * blockK * vec3(1.0, 0.97, 0.92);
  albedo = mix(albedo, albedo * 0.55 * wbHue(uWbInkShadow, 0.6), mortar * isStone * 0.42);
  // slate / tile roofs: rhythmic fluted ribs down the pitch, faint tile courses across it
  vec2 rt = normalize(vec2(-n.z, n.x) + vec2(1e-4, 0.0));
  float rib = dot(wp.xz, rt) / ${f(WB_CARVE.ribM)};
  float flute = (0.5 + 0.5 * cos(6.2831853 * rib)) * wbCarveFade(fwidth(rib));
  albedo *= 1.0 - isRoof * (0.16 * flute + 0.1 * wbSeam(wp.y / 0.36, 0.05));
  // cedar / Bengara timber: elongated mokume grain along the beam (horizontal on walls)
  float gv = fuv.y / ${f(WB_CARVE.grainM)} + 0.35 * sin(fuv.x * 0.7) + 0.2 * sin(fuv.x * 1.9 + fuv.y * 3.0);
  // centred on 0: as the grain fades with distance the cedar returns to its mean pigment, never a dark bias
  float grain = 0.5 * sin(6.2831853 * gv) * wbCarveFade(fwidth(gv));
  albedo *= 1.0 + isTimber * 0.14 * grain;
#endif
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  // vertical sea-to-crest bokashi: a wet salt-darkened Prussian-indigo toe at the waterline rising into sunlit ivory
  float toe = (1.0 - smoothstep(0.3, ${f(WB_CARVE.tideTop)}, wp.y)) * wallUp;
  float crestK = smoothstep(${f(WB_CARVE.tideTop * 2)}, ${f(WB_CARVE.crestY)}, wp.y) * (1.0 - uNight);
  albedo = mix(albedo, albedo * 0.58 * wbHue(WB_TIDE, 0.75), toe * 0.55);
  albedo = mix(albedo, albedo * 1.06 * wbHue(WB_IVORY, 0.6), crestK * 0.45);
#endif
  vec3 col = wbRamp(albedo, light, uWbInkShadow, uWbCoolShadow, uWbSunTint, uWbPaperHi);
  col = mix(wbRampShade(albedo, light, uWbInkShadow, uWbCoolShadow), col, shadowWash);
#if defined(WB_TERRAIN) || defined(WB_ARCH)
  // 45° sumi chisel hatching inside the deep shadow cores (band 0): world-stabilised on the face, thinning out with
  // distance and gone at Atlas altitude, so near shadows print as carved inked block, never flat grey
  vec2 hq = fuv / ${f(WB_CARVE.hatchM)};
  float hx = hq.x + hq.y;
  float hatch = wbSeam(hx, 0.13) * wbCarveFade(fwidth(hx) * 1.3);
  float coreK = 1.0 - wbStep(light, ${f(WOODBLOCK_BANDS[0])} * 0.8) * shadowWash;
  col = mix(col, uWbInkShadow * 0.85, hatch * coreK * 0.32 * (1.0 - uAtlasMix) * (1.0 - 0.6 * uNight));
#endif
  // Golden-dusk bounced sky-glow: backlit limestone & cliffs catch warm parchment sunset light instead of cool mint-sage
  float clearSky = smoothstep(0.50, 0.92, uAizuriSat);
  float duskBounce = (1.0 - uNight) * clearSky * (1.0 - smoothstep(0.14, 0.45, uSunDir.y));
#if defined(WB_ARCH) || defined(WB_TERRAIN)
  float bounceW = duskBounce * smoothstep(-0.3, 0.75, n.y + 0.35) * mix(0.75, 0.35, wbStep(light, ${f(WOODBLOCK_BANDS[1])}) * shadowWash);
  vec3 warmStone = albedo * mix(0.84, 1.06, wbStep(light, ${f(WOODBLOCK_BANDS[0])}) * shadowWash) * wbHue(uWbSunTint, 0.82);
  col = mix(col, warmStone, bounceW * ${f(0.58)});
  // low-sun upward warm bounce (WB_DUSK_TOP_BOUNCE): sunlit horizontal tops at a low clear sun lift off the shadow core
  // in the warm sun tint; walls (n.y), cast and cloud shadows (shadowWash) and the lit bands keep their own ramp
  float topBounce = smoothstep(0.55, 0.9, n.y) * max(duskBounce, uWbDusk * clearSky) * shadowWash * (1.0 - wbStep(light, ${f(WOODBLOCK_BANDS[1])}));
  col += albedo * wbHue(uWbSunTint, 0.85) * (topBounce * ${f(WB_DUSK_TOP_BOUNCE)});
#endif
#ifdef WB_ARCH
  // Alexandrian parchment-ochre at golden dusk: the sunlit and sun-facing ashlar (Pharos, Heptastadion, Acropolis)
  // warms toward ${WB_DUSK_PARCHMENT} at its own value, a touch lifted; the shadow core keeps its cool indigo
  // (uWbDusk is the long evening, from a late-afternoon sun down: the sun-height dusk bounce opens too late for it)
  // (a sunlit top under band 0 at a low sun takes it through its upward bounce: topBounce)
  float parchK = max(max(duskBounce, uWbDusk * clearSky) * wbStep(light, ${f(WOODBLOCK_BANDS[0])}) * mix(0.75, 1.0, wbStep(light, ${f(WOODBLOCK_BANDS[1])}))
    * smoothstep(-0.1, 0.45, ndl) * shadowWash, 0.75 * topBounce);
  vec3 parchment = WB_PARCHMENT * (wbLuma(col) / wbLuma(WB_PARCHMENT)) * ${f(WB_DUSK_PARCHMENT_LIFT)};
  col = mix(col, parchment, parchK * ${f(WB_DUSK_PARCHMENT_MIX)});
  // luminous soffits: downward faces (Heptastadion cedar coffers, arch undersides, eaves) catch the sea's warm
  // turquoise-and-gold bounce by day instead of printing a black ceiling (strongest just above the water)
  float soffit = smoothstep(0.15, 0.6, -n.y);
  float dayK = (1.0 - uNight) * smoothstep(-0.05, 0.25, uSunDir.y);
  float glint = 0.5 + 0.5 * sin(wp.x * 0.8 + uTime * 1.3) * sin(wp.z * 0.7 - uTime * 1.1);
  vec3 bounce = albedo * 0.6 * wbHue(mix(WB_SOFFIT_TURQ, WB_SOFFIT_GOLD, glint * 0.6), 0.65);
  col = mix(col, bounce, soffit * dayK * mix(0.45, 0.8, 1.0 - smoothstep(4.0, 24.0, wp.y)));
  // animated Waterline caustics dancing on the cedar coffers and the lower fluted piers (day only, clear sky; Law 4:
  // exactly 0 at night), the soffit's to its height cap, the walls' close above the water
  float wallC = steep * exp(-max(wp.y, 0.0) / ${f(WB_CAUSTIC.wallFoldM)}) * (1.0 - smoothstep(${f(WB_CAUSTIC.wallTopM - 8)}, ${f(WB_CAUSTIC.wallTopM)}, wp.y));
  float softC = soffit * (1.0 - smoothstep(${f(WB_CAUSTIC.softHeightM - 10)}, ${f(WB_CAUSTIC.softHeightM)}, wp.y)) * mix(1.0, 0.68, smoothstep(10.0, 22.0, wp.y));
  float causticK = max(softC, wallC) * dayK * clearSky * (1.0 - uAtlasMix);
  // a uniform branch (sun, night, sky and altitude only): dark nights and the Atlas skip it; fwidth stays defined
  if (dayK * clearSky * (1.0 - uAtlasMix) > 0.002) {
    vec2 cq = wbCaustic(abs(n.y) > 0.5 ? wp.xz : fuv, uTime);
    vec3 cTint = mix(WB_SOFFIT_TURQ, WB_SOFFIT_GOLD, smoothstep(0.35, 0.65, cq.y));
    col += albedo * wbHue(cTint, 0.7) * cq.x * causticK * ${f(WB_CAUSTIC.gain)};
  }
#endif
  // baked vertex AO (COLOR_0.a): a cool woodblock tint, never a black multiply
  float ao = clamp(vWbColor.a, 0.0, 1.0);
#ifdef WB_TERRAIN
  // terrain: a firmer ramp, so wall bases and tree feet ground in cool Prussian shadow
  col *= mix(${f(WB_TERRAIN_CRAFT.aoFloor)} * wbHue(mix(uWbCoolShadow, WB_TIDE, 0.35), 0.6), vec3(1.0), smoothstep(${f(WB_TERRAIN_CRAFT.aoRamp[0])}, ${f(WB_TERRAIN_CRAFT.aoRamp[1])}, ao));
#else
  col *= mix(0.62 * wbHue(uWbCoolShadow, 0.5), vec3(1.0), smoothstep(0.15, 0.85, ao));
#endif
  col *= uWbValue;
#ifdef WB_GC
  // Law 4: the unlit ground cover sinks under ${f(WB_GC_NIGHT_Y)} finished linear Y at night (groundCoverNight mirrors it)
  col *= mix(1.0, min(1.0, ${f(WB_GC_NIGHT_Y)} / max(wbLuma(col), 1e-4)), smoothstep(0.3, 0.9, uNight));
#elif !defined(WB_EMISSIVE)
  // Law 4 pale ceiling: unlit pale albedos (limestone ornament / coping curbs, pale terrain, WB_VEG blossom crowns) sink
  // under ${f(WB_NIGHT_PALE.y)} finished linear Y as the night closes, so the warm amber lanterns lead (paleNightCeiling mirrors it)
  float paleK = smoothstep(${f(WB_NIGHT_PALE.pale[0])}, ${f(WB_NIGHT_PALE.pale[1])}, wbLuma(albedo));
#ifdef WB_VEG
  paleK = max(paleK, blossom);
#endif
  col *= mix(1.0, min(1.0, ${f(WB_NIGHT_PALE.y)} / max(wbLuma(col), 1e-4)), smoothstep(${f(WB_NIGHT_PALE.night[0])}, ${f(WB_NIGHT_PALE.night[1])}, uNight) * paleK);
#endif
#ifndef WB_EMISSIVE
  // Decision #8 sheet lightning: the one strike's flash (uLightning) catches masonry and roofs in a cold lift of their
  // own pigment, most on up-facing and strike-facing faces; a uniform branch, skipped between strikes
  if (uLightning > 0.002) {
    float flashFace = ${f(WB_LIGHTNING.floor)} + ${f(1 - WB_LIGHTNING.floor)} * max(max(n.y, 0.0), max(dot(n, normalize(uWbFlashDir)), 0.0));
    col += albedo * ${v3(linearOf(WB_LIGHTNING.tint))} * (uLightning * ${f(WB_LIGHTNING.gain)} * flashFace * ao);
  }
#endif
  // sun-facing cream-gold rim on eligible crests, eaves and arches (shadowed faces & storms never catch it)
  float crest = smoothstep(0.05, 0.55, n.y + 0.35);
  float goldK = uWbGold * crest;
  float rim = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 3.0) * smoothstep(0.0, 0.3, ndl) * shadow * goldK * (1.0 - smoothstep(0.15, 0.7, uNight)) * clearSky;
  col += uWbRim * rim * ${f(WB_RAMP.rim)};
  // lantern pools: up-facing ground and, under hanging arch lamps, the down-facing coffers; at night bound the pool
  // addition on non-emissive brass/stone/pavilion faces under Law 4 (<= 0.21 B, the housing rung) so no fixture trim
  // or shore pavilion pediment flares past the decorative lamp rung
  float poolFace = max(smoothstep(0.1, 0.6, n.y + 0.4), ${f(WB_SOFFIT_LANTERN)} * smoothstep(0.15, 0.6, -n.y));
  vec3 poolAdd = wbLanternPool(vWbWorld) * poolFace * ao;
  float poolRoom = max(${f(WB_DECOR_RUNG.housing)} * uWbLadderRef - wbLuma(col), 0.0);
  col += mix(poolAdd, poolAdd * min(1.0, poolRoom / max(wbLuma(poolAdd), 1e-4)), smoothstep(0.2, 0.7, uNight));
#ifdef WB_EMISSIVE
  // windows, lanterns, civic fires: decorative lanterns follow the lamp wave (uLampArrive / hbLampGlow) so housings,
  // sprites and water bars ignite together; capped on the night ladder (display-referred)
  float waveG = hbLampGlow(uWindowGlow, hbLampRank(vWbWorld, hbLampJitter(vWbWorld.xz)));
  float glow = smoothstep(0.02, 0.6, uWbIsLantern > 0.5 ? waveG : uWindowGlow);
  // P1-13 windows (a prepared pane: vWbPane.w = 1; lanterns and civic glass carry none): each pane leans toward the
  // floor tint by its own hash and keeps a share of the rung, with the lamp low in the pane; the rung clamp comes first
  // so the brightest pane sits ON the window rung and the facade varies below it, never above
  float pane = vWbPane.w * (1.0 - uWbIsLantern);
  float paneWarm = fract(vWbPane.z * 7.31) * ${f(WB_WINDOW_PANE.warm)};
  // decorative lantern glass takes the honey amber (WB_LANTERN_HONEY) at its own luminance: a black lens stays black
  vec3 lampTint = mix(uWbEmissive, WB_LANTERN_HONEY * (wbLuma(uWbEmissive) / wbLuma(WB_LANTERN_HONEY)), ${f(WB_LANTERN_HONEY_PULL)} * uWbIsLantern);
  vec3 e = mix(lampTint, ${v3(linearOf(WB_WINDOW_TINT_FLOOR))}, paneWarm * pane) * glow;
  float el = wbLuma(e) * uWbExposure;
  e *= min(1.0, uWbEmissiveCap * uWbLadderRef / max(el, 1e-4));
  e *= mix(1.0, (${f(WB_WINDOW_PANE.dim)} + ${f(1 - WB_WINDOW_PANE.dim)} * vWbPane.z) * (1.0 - ${f(WB_WINDOW_PANE.lowLamp)} * smoothstep(0.25, 1.0, vWbPane.y)), pane);
  col = mix(col, col * 0.35, glow) + e * uWbExposure;
#endif
#ifdef WB_EMISSIVE
  // P1-06 shelter warmth: a lit shoji or lantern keeps ~70 % of its amber through a DANGER storm (glow-weighted), the
  // cold contraction falls on the stone around it
  col = wbBeroAi(col, mix(uAizuriSat, 1.0, ${f(WB_BERO_AI.shelter)} * glow));
#else
  col = wbBeroAi(col, uAizuriSat);
#endif
  // bokashi: the air graded in flat planes toward the horizon (warm apricot air at golden dusk, never clinical mint).
  // P1-06 one air (hbAerial's density): it thins with height (exp(-y / ${f(WB_AERIAL.heightM)} m)), so low coasts settle into the
  // haze while the crags, towers and the Pharos stay crisp
  float dist = length(vWbWorld - cameraPosition);
  float air = 1.0 - exp(-dist * uWbFog * exp(-max(vWbWorld.y, 0.0) / ${f(WB_AERIAL.heightM)}));
  air = (floor(air * 4.0) + smoothstep(0.35, 0.65, fract(air * 4.0))) * 0.25;
  // D3-04: uWbHaze is the dome's horizon pigment (before its aizuri-e): contracted here as the dome contracts it
  vec3 hazeCol = wbAizuri(mix(uWbHaze, uWbSunTint * 0.92, duskBounce * 0.55), uAizuriSat);
  // High only (uWbDetail, a uniform branch: Medium keeps the height decay alone): hbAerial's sun-side Mie forward
  // scatter warms the air when looking toward a low clear sun (0 at night and in a storm)
  if (uWbDetail > 0.75) {
    float mieW = smoothstep(-0.02, 0.08, L.y) * (${f(WB_AERIAL.mie[0])} + ${f(WB_AERIAL.mie[1])} * (1.0 - smoothstep(0.08, 0.55, L.y))) * (1.0 - uNight) * clearSky;
    float mie = pow(max(dot(-V, L), 0.0), 6.0) * mieW;
    hazeCol += uWbHaze * ${v3(WB_AERIAL.mieTint)} * mie;
  }
  float hazeK = air * 0.55;
#ifdef WB_EMISSIVE
  // Law 4, after the haze: the rung bounds the finished pixel (lit housing, its own lantern pool AND the veil), so
  // neither the white body nor a warm dusk veil carries a lamp past it. Only the lamp's body is scaled into the room
  // the veil leaves under the rung (emissiveAfterHaze mirrors it); a lamp in a bright veil never prints darker than it.
  vec3 veil = hazeCol * hazeK;
  vec3 body = col * (1.0 - hazeK);
  float room = max(uWbEmissiveCap * uWbLadderRef - wbLuma(veil), 0.0);
  col = body * mix(1.0, min(1.0, room / max(wbLuma(body), 1e-4)), glow) + veil;
#else
  col = mix(col, hazeCol, hazeK);
#endif
#ifdef WB_FOLIAGE
  // Law 3 at golden dusk: the warm sun plane and apricot air never push almond blossom out of pastel peach
  col = wbPastelCap(col, smoothstep(0.02, 0.2, max(duskBounce, uWbDusk * clearSky)));
#endif
#if defined(WB_FOLIAGE) || defined(WB_TERRAIN)
  // One Scarlet firewall (mirrors SCARLET_GUARD: 335°–35°, S <= 0.44) applied after dusk tint, band 3 and haze
  col = wbScarletGuard(col);
#endif
#ifdef WB_ALPHA_CUT
  if (base.a < uWbAlphaCut) discard;
#endif
  gColor = vec4(col / max(uWbExposure, 1e-3), 1.0);
#ifndef HB_LITE
  float oid = vWbObject >= 0.0 ? vWbObject : uWbObjectId;
  gInk = wbInkTexel(vn, oid, uWbInk, uWbThin, goldK > 0.5 ? 1.0 : 0.0, inShadow);
#endif
}
`;

/** Uniform values a woodblock surface program reads (shared objects; see WoodblockMaterials). */
export type WoodblockUniforms = Record<string, THREE.IUniform>;

export interface WoodblockSurfaceParams {
  kind: WoodblockKind;
  /** Shared uniform objects (same references across programs, so one write updates all). */
  shared: WoodblockUniforms;
  base?: THREE.Color | undefined;
  objectId?: number | undefined;
  emissive?: { color: THREE.Color; role: EmissiveRole } | undefined;
  map?: THREE.Texture | null | undefined;
  alphaCut?: number | undefined;
  objectAttr?: boolean | undefined;
  lite?: boolean | undefined;
  side?: THREE.Side | undefined;
  patternAttr?: boolean | undefined;
  /**
   * WB_VEG instanced flora: the world uniforms it adds (uSwayWind, uSwayTime, uSwayK, uSwayGust, uFoliage, uSeasonPhase).
   * hb_wb_terrain takes only its uFoliage (the winter lawn cooling).
   */
  veg?: WoodblockUniforms | undefined;
  /**
   * WB_GC instanced ground cover (foliage kind only, with `veg` for the sway / season uniforms): its own uniforms
   * (uWbFlowerScale). The program is hb_wb_groundcover: thin silhouette ink at WB_GC_INK under one shared object id.
   */
  gc?: WoodblockUniforms | undefined;
}

/** Builds one woodblock surface program (GLSL3). Per-material uniforms are fresh; world/mood uniforms are shared. */
export function createWoodblockSurface(p: WoodblockSurfaceParams): THREE.ShaderMaterial {
  const flags = WOODBLOCK_KIND_FLAGS[p.kind];
  const gc = !!p.gc && p.kind === "foliage";
  const opts: WoodblockProgramOptions = {
    objectAttr: p.objectAttr, map: !!p.map, alphaCut: p.alphaCut !== undefined, patternAttr: p.patternAttr, veg: !!p.veg && p.kind === "foliage", gc,
  };
  const name = gc ? WB_GC_PROGRAM : WOODBLOCK_PROGRAMS[p.kind];
  const defines = woodblockDefines(p.kind, opts);
  if (p.lite) defines.HB_LITE = "";
  const uniforms: WoodblockUniforms = {
    uWbDusk: { value: 0 },
    uWbShadowK: { value: new THREE.Vector4(0.2, 4, 0, 0) },
    uLightning: { value: 0 },
    uWbFlashDir: { value: new THREE.Vector3(0, 1, 0) },
    uAtlasMix: woodblockGlobals.uAtlasMix,
    uWbLadderRef: woodblockGlobals.uWbLadderRef,
    uWbDetail: woodblockGlobals.uWbDetail,
    ...p.shared,
    ...(opts.veg || gc ? p.veg : {}),
    ...(gc ? p.gc : {}),
    ...(p.kind === "terrain" && p.veg?.uFoliage ? { uFoliage: p.veg.uFoliage } : {}),
    uWbBase: { value: (p.base ?? new THREE.Color(1, 1, 1)).clone() },
    uWbObjectId: { value: p.objectId ?? (gc ? WOODBLOCK_OBJECT_IDS.groundcover : WOODBLOCK_OBJECT_IDS.none) },
    uWbInk: { value: gc ? WB_GC_INK : flags.ink },
    uWbThin: { value: flags.thin },
    uWbGold: { value: flags.gold },
  };
  // hb_wb_terrain reads the season (winter lawn cooling): the world's uFoliage when the owner shares it, else summer
  if (p.kind === "terrain") uniforms.uFoliage ??= { value: new THREE.Vector4(0, 1, 0, 0) };
  if (p.map) uniforms.uWbMap = { value: p.map };
  if (p.alphaCut !== undefined) uniforms.uWbAlphaCut = { value: p.alphaCut };
  if (p.kind === "emissive") {
    const role = p.emissive?.role ?? "window";
    const fallback = role === "window" ? WB_WINDOW_TINT : WOODBLOCK_TOKENS.paperRim;
    uniforms.uWbEmissive = { value: (p.emissive?.color ?? new THREE.Color(fallback)).clone() };
    uniforms.uWbEmissiveCap = { value: EMISSIVE_CAPS[EMISSIVE_ROLES[role]] };
    // the lamp-wave role is explicit: a calibrated window cap must never be mistaken for a lantern's
    uniforms.uWbIsLantern = { value: role === "lantern" ? 1 : 0 };
    uniforms.uWbLadderRef ??= { value: WB_FINISHED_BEACON };
  }
  const m = new THREE.ShaderMaterial({
    name,
    glslVersion: THREE.GLSL3,
    vertexShader: WOODBLOCK_VERT,
    fragmentShader: WOODBLOCK_FRAG,
    uniforms,
    defines,
    // WB_GC writes its own pigment and ground AO (the HBGC geometry carries no COLOR_0)
    vertexColors: !gc,
    side: p.side ?? (p.kind === "foliage" ? THREE.DoubleSide : THREE.FrontSide),
    fog: false,
    lights: false,
    toneMapped: false,
  });
  m.customProgramCacheKey = () => `${name}_v1_${Object.keys(m.defines ?? {}).sort().join(".")}`;
  // P1-13: lantern / civic glass carries no pane attributes; pin them to zero (never a stale generic attribute value)
  if (p.kind === "emissive") Object.assign(m.defaultAttributeValues as Record<string, number[]>, { hbWin: [0, 0, 0, 0], hbWinC: [0, 0, 0] });
  m.userData.wbMrt = true;
  return m;
}
