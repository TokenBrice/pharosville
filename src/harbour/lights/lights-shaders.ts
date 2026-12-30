/**
 * The lights' shader text (lights-system.ts draws it): the Law 4 decorative rungs with their CPU twins, the pool,
 * sprite / bead and pillar programs, and the point-light loop patch. Importing this module applies that patch to
 * THREE.ShaderChunk, so it must load before any lit program compiles.
 */
import * as THREE from "three";
import { patch } from "../engine/shader-patch";
import { BEAM_LIGHT_GLSL } from "../beam/beam-light-glsl";
import { WB_DECOR_RUNG, WB_FINISHED_BEACON } from "../world/shaders/woodblock";
import { LAMP_WAVE_GLSL } from "./lamp-wave";

/**
 * P1-12 Law 4 (v3 woodblock press only), ratio-only: every cap is a ratio of the finished beacon B (WB_FINISHED_BEACON),
 * printed × uWbLadderRef (= B). Pass A prints a lamp's glass housing on DECOR_HOUSING_CAP (0.21 B, hb_wb_emissive,
 * clamped after the haze). Pass B's bead (every non-analytical kind: the Stroll Garden's stone lanterns, pierheads,
 * harbour lights, braziers, the waterfront lamps) is MAX-blended over it (harbour-light-beads: THREE.MaxEquation), so the
 * two never add: the bead is NOT split below the housing (the old 0.04 bead under 0.11 glass printed nothing). Its wick
 * core (<= 3 px) prints ON DECOR_WICK_CAP (0.28 B, under the 0.32 B windows, clearly over its 0.21 B glass); its two
 * bokashi rings (0.5×, 0.22× the core) replace lamp bloom and print only off the glass. A beam passing over a dim lamp
 * lifts it by at most DECOR_BEAM_LIFT, never past its rung. A light's fade (setIntensity: a hover lantern, the outer
 * ports' stale-data fog) scales the bead AFTER the rung limiter (the iK attribute), so a saturated lamp still dims. A
 * lamp's footprint stays under DECOR_LANTERN_CAP (0.235 B). A decorative pillar or glint on the water peaks at
 * DECOR_REFLECTION_CAP (0.18 B); an outer-port lantern's bead at DECOR_OUTER_CAP (0.18 B). Analytical lights (the storm
 * signal's lanterns, the keeper's vigil) never take it.
 */
export const DECOR_LANTERN_CAP = WB_DECOR_RUNG.finished;
export const DECOR_HOUSING_CAP = WB_DECOR_RUNG.housing;
export const DECOR_WICK_CAP = WB_DECOR_RUNG.wick;
export const DECOR_REFLECTION_CAP = WB_DECOR_RUNG.reflection;
export const DECOR_OUTER_CAP = WB_DECOR_RUNG.outer;
export const DECOR_BEAM_LIFT = 0.25;
/** The wick core's largest diameter on screen (CSS px at the render DPR): a tight hot point, never a bulb. */
export const WICK_CORE_PX = 3;
/** The bead's two bokashi halo rings: [radius, share of the core] (the bead quad's r units; the core sits inside 0.36). */
export const BEAD_RINGS: readonly [readonly [number, number], readonly [number, number]] = [[0.65, 0.5], [1.05, 0.22]];
/**
 * P1-13 the outer-port constellation at Atlas pitch: a bead on a rung under the wick core (the outer-port lanterns) never
 * shrinks under this core diameter (CSS px), so its 28 corner lamps stay 2-3 px points instead of sub-pixel specks.
 */
export const OUTER_CORE_PX = 2.5;
/**
 * The bead core's edge half-width in fwidth(r) units (fwidth over-reads up to √2 on a diagonal): at most 0.5 px, so a
 * 2.5 px core keeps a full-coverage plateau of >= 0.75 px radius and the pixel nearest the lamp (<= 0.71 px away)
 * always prints the whole rung.
 */
export const BEAD_CORE_AA = 0.35;

/**
 * CPU twin of the sprite's v3 decorative gain (lhDecorGain): a peak display luminance `peak` prints at most on `cap` (a
 * ratio of B) × the ladder reference (uWbLadderRef = B); the beam lifts a dim lamp by up to DECOR_BEAM_LIFT, never past it.
 */
export function decorativeSpriteGain(peak: number, beam = 0, cap: number = DECOR_WICK_CAP, ladderRef: number = WB_FINISHED_BEACON): number {
  return Math.min(cap * ladderRef / Math.max(peak, 1e-4), 1 + DECOR_BEAM_LIFT * Math.min(1, Math.max(0, beam)));
}

/** Finished peak of a v3 decorative bead: the lamp's own `peak` through the rung limiter, then its fade `k` (iK). */
export function decorativeBeadPeak(peak: number, k = 1, beam = 0, cap: number = DECOR_WICK_CAP, ladderRef: number = WB_FINISHED_BEACON): number {
  return peak * decorativeSpriteGain(peak, beam, cap, ladderRef) * Math.min(1, Math.max(0, k));
}

/**
 * The per-light iAna attribute: 1 = analytical; otherwise minus the bead's rung (a ratio of B: the wick core, or a
 * kind's own KindSpec.rung such as the outer-port lantern's), read back by lhDecor / lhRung.
 */
export function beadAttr(analytic: boolean, rung: number | undefined): number {
  return analytic ? 1 : -(rung ?? DECOR_WICK_CAP);
}

/**
 * All tiers keep sixteen shader slots (changing `visible` changes NUM_POINT_LIGHTS and recompiles
 * every lit program). By day and beyond the tier's promotion budget the lights sit at
 * intensity 0 (uniform colour 0). Patch three's point-light loop to skip those (a uniform branch) and to
 * skip RE_Direct when the light is out of range (directLight.visible). Both contributed exactly zero.
 * Applied at module scope, before any program compiles (the chunk is resolved at compile time); idempotent
 * under HMR re-evaluation.
 */
const POINT_LOOP = /(pointLight = pointLights\[ i \];)([\s\S]*?)(RE_Direct\( directLight, [^;]*\);)(\s*\}\s*#pragma unroll_loop_end)/;
const POINT_SKIP = "if ( pointLight.color != vec3( 0.0 ) ) {";
{
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  if (!chunk.includes(POINT_SKIP)) {
    THREE.ShaderChunk.lights_fragment_begin = patch(chunk, POINT_LOOP, `$1\n\t\t${POINT_SKIP}$2if ( directLight.visible ) $3\n\t\t}$4`, { id: "lights.dark-point-loop" });
  }
}

const GLSL_HASH = /* glsl */ `
float lhHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float lhNoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(lhHash(i), lhHash(i + vec2(1, 0)), u.x), mix(lhHash(i + vec2(0, 1)), lhHash(i + vec2(1, 1)), u.x), u.y); }
`;

/**
 * Light glow per kind from the shared clock: windows follow uWindowGlow; lamps come on a little earlier.
 * Each decorative light sees the clock through the lamplighting wave (lamp-wave.ts): later the further from the Pharos.
 * An analytical light (iAna = 1, KindSpec.analytic: the storm signal's lanterns, the keeper's vigil) sees the clock
 * itself (D11): its state shows at once, never held back by the lamp round or the arrival beat.
 */
const GLSL_GLOW = /* glsl */ `
uniform float uWindowGlow;
${LAMP_WAVE_GLSL}
float lhGlowAt(float kind, vec3 pos, float analytic) {
  float g = analytic > 0.5 ? uWindowGlow : hbLampGlow(uWindowGlow, hbLampRank(pos, hbLampJitter(pos.xz)));
  return kind < 0.0 ? g : smoothstep(0.02, 0.55, g);
}
`;

/**
 * Law 4 (v3): uWbDecor = 1 on the woodblock press. lhDecor marks a decorative (non-analytical) light; lhDecorGain scales
 * its colour so the peak display luminance (× the woodblock exposure) sits under `cap` (its pass's finished share),
 * with DECOR_BEAM_LIFT of headroom inside it for the beam passing over (decorativeSpriteGain mirrors it).
 */
const GLSL_DECOR = /* glsl */ `
uniform float uWbDecor, uWbExposure, uWbLadderRef;
float lhDecor(float analytic) { return uWbDecor > 0.5 && analytic < 0.5 ? 1.0 : 0.0; }
// a decorative light's bead rung (iAna = -rung; 0 on legacy buffers reads as the wick core)
float lhRung(float analytic) { return analytic < -0.001 ? -analytic : ${DECOR_WICK_CAP.toFixed(4)}; }
float lhDecorGain(vec3 c, float beamK, float cap) {
  float peak = dot(c, vec3(0.2126, 0.7152, 0.0722)) * uWbExposure;
  return min(cap * uWbLadderRef / max(peak, 1e-4), 1.0 + ${DECOR_BEAM_LIFT.toFixed(2)} * clamp(beamK, 0.0, 1.0));
}
`;

/** Peak of a pillar's ripple (across × along × shimmer) that the v3 decorative gain is measured against. */
const PILLAR_PEAK = 1.9;

/** Pool projection (top-down, additive rgb, MAX height in alpha). */
export const POOL_VERT = /* glsl */ `
        uniform vec4 uBounds, uArchBounds;
        uniform float uArchPass;
        attribute vec3 iPos; attribute vec4 iCol; attribute vec4 iPar; attribute float iArch;
        varying vec2 vQ; varying vec3 vC; varying float vH; varying float vMount; varying float vR;
        void main() {
          float R = iPar.z;
          vR = R;
          vQ = position.xy * 2.0 * R;
          vC = iCol.rgb * abs(iPar.w);
          vH = iPos.y; vMount = max(abs(iPar.y), 0.5);
          vec2 w = iPos.xz + position.xy * 2.0 * R;
          vec4 B = uArchPass > 0.5 ? uArchBounds : uBounds;
          vec2 uv = (w - B.xy) * B.zw;
          bool pass = (iArch > 0.5) == (uArchPass > 0.5);
          // Never write MAX height for a dark lamp, even when it has a pool radius.
          bool lit = iPar.z > 0.0 && max(iCol.r, max(iCol.g, iCol.b)) > 1e-4;
          gl_Position = lit && pass ? vec4(uv * 2.0 - 1.0, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
        }`;
export const POOL_FRAG = /* glsl */ `
        varying vec2 vQ; varying vec3 vC; varying float vH; varying float vMount; varying float vR;
        void main() {
          float r2 = dot(vQ, vQ);
          float h2 = vMount * vMount;
          float f = pow(h2 / (r2 + h2), 1.5) * (1.0 - smoothstep(0.55 * vR, vR, sqrt(r2)));
          // P1-13: a zero-intensity corner writes no height (MAX-blended alpha), so an elevated lamp's quad corner never
          // lifts a lower lantern's pool.a height gate
          gl_FragColor = vec4(vC * f, f > 0.001 ? vH : 0.0);
        }`;

/** The sprites and, on v3, the decorative beads (uWbBeadPass) over the same instances. */
export const SPRITE_VERT = /* glsl */ `
        ${GLSL_GLOW}
        ${BEAM_LIGHT_GLSL}
        ${GLSL_DECOR}
        uniform float uPx, uWbBeadPass;
        attribute vec3 iPos; attribute vec4 iCol; attribute vec4 iPar; attribute float iAna; attribute float iK;
        varying vec2 vQ; varying vec3 vC; varying float vHalo; varying float vBead; varying float vCore;
        void main() {
          vQ = position.xy * 2.0;
          vec4 mv = viewMatrix * vec4(iPos, 1.0);
          float d = -mv.z;
          float size = max(iPar.x, d * uPx * 2.4) * 2.0;
          float k = iPar.x / size;                 // shrink brightness as the min-pixel clamp grows it
          // at overview distance the min-pixel clamp and the halo made a string of pearls along every quay (bloom
          // grew it further): far lamps keep a small point, a faint halo and a little less light
          float far = smoothstep(560.0, 1000.0, d);
          size = max(iPar.x, d * uPx * mix(2.4, 1.3, far)) * 2.0;
          vHalo = mix(0.10, 0.03, far);
          // P1-12 the wick core: r units are half the sprite size (m); never wider than ${WICK_CORE_PX} px across
          vCore = min(0.36, ${(WICK_CORE_PX / 2).toFixed(1)} * 2.0 * max(d * uPx, 1e-5) / max(size, 1e-5));
          // P1-13 an outer-port bead (a rung under the wick core) keeps a ${OUTER_CORE_PX} px core out to Atlas pitch
          if (lhDecor(iAna) > 0.5 && lhRung(iAna) < ${(DECOR_WICK_CAP - 0.005).toFixed(4)}) vCore = max(vCore, ${(OUTER_CORE_PX / 2).toFixed(3)} * 2.0 * max(d * uPx, 1e-5) / max(size, 1e-5));
          // toward the eye along the view ray (never along view z): an off-axis wick stays centred on its own glass
          mv.xyz += normalize(-mv.xyz) * 0.6;
          mv.xy += position.xy * size * 3.0;
          vC = iCol.rgb * iCol.a * lhGlowAt(iPar.y, iPos, iAna) * (0.35 + 0.65 * k) * (1.0 - 0.5 * far);
          // the quay lamps answer the beam as it passes over them (05-P1)
          float beamK = dot(hbBeamLight(iPos, vec3(0.0, 1.0, 0.0)), vec3(0.3333));
          vBead = lhDecor(iAna);
          // the rung limiter reads the lamp's own colour; its fade (iK) lands after it, so a saturated lamp still dims
          if (vBead > 0.5) vC *= lhDecorGain(vC / max(iK, 1e-3), beamK, lhRung(iAna));
          else vC *= 1.0 + 0.8 * beamK;
          bool other = uWbDecor > 0.5 && (vBead > 0.5) != (uWbBeadPass > 0.5);
          gl_Position = iPar.x > 0.0 && iCol.a > 0.0 && !other ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
        }`;
export const SPRITE_FRAG = /* glsl */ `
        varying vec2 vQ; varying vec3 vC; varying float vHalo; varying float vBead; varying float vCore;
        void main() {
          float r2 = dot(vQ, vQ) * 9.0;
          // uniform control flow: the bead's derivative before any branch
          float r = sqrt(r2), aa = fwidth(r) + 1e-3;
          if (vBead > 0.5) {
            // v3 (P1-12): a crisp wick core (<= ${WICK_CORE_PX} px) on the lamp's full rung and two flat bokashi rings (no gaussian
            // airbrush, no lamp bloom); MAX-blended over its own glass, so only the core rises above the housing
            float core = 1.0 - smoothstep(vCore - aa * ${BEAD_CORE_AA.toFixed(2)}, vCore + aa * ${BEAD_CORE_AA.toFixed(2)}, r);
            float halo = vHalo * 10.0;   // 1 near … 0.3 far: only the rings collapse with distance
            float ring1 = (1.0 - smoothstep(${BEAD_RINGS[0][0].toFixed(2)} - aa, ${BEAD_RINGS[0][0].toFixed(2)} + aa, r)) * ${BEAD_RINGS[0][1].toFixed(2)} * halo;
            float ring2 = (1.0 - smoothstep(${BEAD_RINGS[1][0].toFixed(2)} - aa, ${BEAD_RINGS[1][0].toFixed(2)} + aa, r)) * ${BEAD_RINGS[1][1].toFixed(2)} * halo;
            gl_FragColor = vec4(vC * max(core, max(ring1, ring2)), 0.0);   // MAX blend: alpha 0 keeps the target's alpha
            return;
          }
          float core = exp(-r2 * 6.0);
          float halo = exp(-r2 * 1.1) * vHalo;
          gl_FragColor = vec4(vC * (core + halo), 1.0);
        }`;

/** The water pillars. */
export const PILLAR_VERT = /* glsl */ `
        ${GLSL_GLOW}
        ${GLSL_DECOR}
        uniform float uPillarCloseFade;
        attribute vec3 iPos; attribute vec4 iCol; attribute vec4 iPar; attribute float iWet; attribute float iAna; attribute float iK;
        varying vec2 vQ; varying vec3 vC; varying vec2 vW; varying vec2 vL;
        void main() {
          vec2 toCam = normalize(cameraPosition.xz - iPos.xz);
          vec2 side = vec2(-toCam.y, toCam.x);
          float h = max(iPos.y, 1.0);
          float len = 3.5 + h * 1.5;                  // short: a pillar, not a laser down the bay
          float wid = 0.9 + max(iPar.x, 0.4) * 1.6;
          float t = position.y + 0.5;                 // 0 under the light … 1 toward the camera
          vec2 p = iPos.xz + side * position.x * wid * (1.0 + t * 0.6) + toCam * (iWet + (t - 0.04) * len);
          vQ = vec2(position.x * 2.0, t); vW = p;
          vL = vec2(position.x * wid, t * len + iPos.x * 0.37 + iPos.z * 0.61);   // pillar frame (m), per-light phase
          // fade with distance (the overview keeps a hint); on High retire close flat quads (< 560 m) in favour of DynPool and glints
          float camD = distance(cameraPosition, iPos);
          float closeFade = mix(1.0, smoothstep(360.0, 560.0, camD), uPillarCloseFade);
          vC = iCol.rgb * lhGlowAt(iPar.y, iPos, iAna) * 0.85 * mix(1.0, 0.3, smoothstep(220.0, 900.0, camD)) * closeFade * (iPar.x < 0.4 ? 0.5 : 1.0);
          // v3: a decorative lamp's ripple stays on its reflection share of the finished decorative rung
          // (on the lamp's own colour: its fade, iK, lands after the limiter)
          if (lhDecor(iAna) > 0.5) vC *= lhDecorGain(vC / max(iK, 1e-3) * ${PILLAR_PEAK.toFixed(1)}, 0.0, ${DECOR_REFLECTION_CAP.toFixed(4)});
          bool show = iCol.a > 0.0 && iPar.w < 0.0 && closeFade > 0.001;
          gl_Position = show ? projectionMatrix * viewMatrix * vec4(p.x, 1.1, p.y, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);   // above the swell crests
        }`;
export const PILLAR_FRAG = /* glsl */ `
        ${GLSL_HASH}
        uniform float uTime; uniform sampler2D uGround; uniform vec4 uGroundB; uniform float uHasGround;
        varying vec2 vQ; varying vec3 vC; varying vec2 vW; varying vec2 vL;
        void main() {
          if (uHasGround > 0.5) {
            vec2 guv = vec2((vW.x - uGroundB.x) * uGroundB.z, (uGroundB.y - vW.y) * uGroundB.w);
            if (texture2D(uGround, guv).r > 0.15) discard;
          }
          // ripple bands run across the streak: fine along it, broad across it
          float n = lhNoise(vec2(vL.x * 0.9, vL.y * 1.3 - uTime * 0.9));
          float n2 = lhNoise(vec2(vL.x * 2.1 + 7.0, vL.y * 0.55 + uTime * 0.35));
          float across = exp(-vQ.x * vQ.x * 3.2);
          float along = pow(max(1.0 - vQ.y, 0.0), 0.9) * smoothstep(0.0, 0.06, vQ.y);
          float shimmer = smoothstep(0.35, 0.85, n * 0.7 + n2 * 0.45);
          gl_FragColor = vec4(vC * across * along * (0.3 + 1.6 * shimmer), 1.0);
        }`;
