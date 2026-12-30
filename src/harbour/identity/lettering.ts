import * as THREE from "three";
import type { WorldUniforms } from "../engine/uniforms";
import type { OceanService } from "../ocean/ocean-system";
import { OCEAN_DISP_GLSL } from "../ocean/shaders/ocean-disp";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { labelFootprint, layoutLabel, type LabelSpec } from "./labels";
import type { ChartFont } from "./types";

/**
 * The Atlas fit (uFitScale, atlasFitScale: ~1.75 at 600×720) on both horizontal-distance fades, eased in toward the
 * Atlas on the fit-normalised uCamDist, so a narrow window's backed-out Atlas prints its names as the authored one does
 * (the raw ~1,450 m would halve THE FAR PORTS) and every closer view keeps its own falloff (1 below 460 m).
 */
export const ATLAS_FIT_GLSL = "mix(1.0, max(uFitScale, 1.0), smoothstep(460.0, 1000.0, uCamDist))";

/**
 * CHART LETTERING ON THE WATER (D18): every sea-zone name set as nautical-chart typography printed on the
 * sea itself. Two passes over shared geometry: SDF glyphs + hairline rules, riding the ocean's own Gerstner swell (same clock,
 * same coast damping), never cut by the frame edge (a name it would cut fades out whole), occluded by hulls (depth-tested, no depth write), faded by zoom per
 * class, by the coast, at grazing view angles and far off, white-reserved by day and a muted moon parchment at night
 * (each name carries its own night share of its ink, aNightInk, eased in with the silver turn after sunset).
 */
export const VERT_NIGHT_INK = /* glsl */ `
uniform vec3 uCameraPos;
uniform float uCamDist;
uniform float uSeaLevel;
attribute vec4 aFade;
attribute float aInk;
attribute float aNightInk;
uniform float uNight, uFitScale;
attribute float aSlot;
attribute vec4 aBoxA;
attribute vec4 aBoxB;
varying vec2 vUv;
varying float vA;
varying float vRule;
varying vec3 vWorld;
varying float vCoast;
${OCEAN_DISP_GLSL}
// how far outside the screen a point of the water is (0 = centre, 1 = the frame edge)
float edgeOf(vec2 xz) {
  vec4 c = projectionMatrix * viewMatrix * vec4(xz.x, uSeaLevel, xz.y, 1.0);
  if (c.w <= 0.0) return 9.0;
  vec2 n = abs(c.xy / c.w);
  return max(n.x, n.y);
}
void main() {
  vec3 p = position;
  float coast, damp;
  p.y += hbOceanDisp(p.xz, length(p.xz - uCameraPos.xz), coast, damp);
  p.y += uSeaLevel + 0.22;
  float f = smoothstep(aFade.x, aFade.y, uCamDist) * (1.0 - smoothstep(aFade.z, aFade.w, uCamDist));
  // close in, the print steps back so the boats lead
  vA = f * aInk * mix(0.6, 1.0, smoothstep(160.0, 460.0, uCamDist));
  vA *= mix(1.0, aNightInk, smoothstep(0.5, 0.65, uNight));
  // a name the frame edge would cut is not printed at all: the whole name fades as any corner nears the edge
  float edge = max(max(edgeOf(aBoxA.xy), edgeOf(aBoxA.zw)), max(edgeOf(aBoxB.xy), edgeOf(aBoxB.zw)));
  vA *= 1.0 - smoothstep(0.95, 1.01, edge);
  // seen at a grazing angle the print foreshortens into smears, and far off it only clutters the horizon:
  // the whole name (judged at its centre, so it fades evenly) steps back as the view flattens and recedes
  vec2 ctr = (aBoxA.xy + aBoxA.zw + aBoxB.xy + aBoxB.zw) * 0.25;
  vec3 toCam = cameraPosition - vec3(ctr.x, uSeaLevel, ctr.y);
  float sinEl = toCam.y / max(length(toCam), 1.0);
  vA *= smoothstep(0.24, 0.42, sinEl) * (1.0 - 0.5 * smoothstep(950.0, 1500.0, length(toCam.xz) / ${ATLAS_FIT_GLSL}));
  vRule = aSlot < -0.5 ? 1.0 : 0.0;
  vUv = uv;
  vWorld = p;
  vCoast = coast;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

/**
 * VIS-CART-02 *shiro-nuki* (v3): on the dark sea block the printer reserves the names, so by day and dusk they print as
 * washi `paper` cut from the sea at `dayDens` inside a crisp sumi-indigo `keyline` (the halo pass, ~1 px past the glyph
 * edge, ~1.7 px since p3: THE SHOALS on the bright reef), and after sunset cool to a muted moon parchment held under Law 4: `nightCap` × uWbLadderRef display Y.
 */
export const SHIRO_NUKI = { paper: "#f3ead4", moon: "#c8d0dc", keyline: "#0f2436", dayDens: 0.66, nightDens: 0.42, keyA: 0.92, keyPx: 1.7, nightCap: 0.21 } as const;
const f3 = (v: number) => v.toFixed(3);

/**
 * P2-C the responsive water lettering: the hovered place's ground box (min x, min z, max x, max z) and its eased share
 * (picking.ts UIPicking writes both). Names printed inside it cut a little deeper (SHIRO_HOVER), never brighter than
 * their own pigment (alpha only: Law 4 holds at night). 0, the default, prints exactly as before.
 */
export const letteringHover = { uHoverBox: { value: new THREE.Vector4(0, 0, 0, 0) }, uHoverK: { value: 0 } };
export const SHIRO_HOVER = { dens: 0.22, key: 0.3 } as const;

/** v3 lettering: *shiro-nuki* (atlas fetch and derivatives hoisted above every branch and discard: uniform control flow). */
export const FRAG_SHIRO = /* glsl */ `
uniform sampler2D uAtlas;
uniform float uNight, uCamDist, uHalo, uWbLadderRef, uWbExposure, uFitScale;
uniform vec3 uCameraPos, uInkDay, uInkNight, uHaloCol, uSunDir;
uniform vec4 uHoverBox;
uniform float uHoverK;
varying vec2 vUv;
varying float vA, vRule, vCoast;
varying vec3 vWorld;
void main() {
  float d = texture2D(uAtlas, vUv).r;
  // P2-C the hovered place's names cut a little deeper (0 everywhere while nothing is hovered)
  float hov = uHoverK * step(uHoverBox.x, vWorld.x) * step(vWorld.x, uHoverBox.z) * step(uHoverBox.y, vWorld.z) * step(vWorld.z, uHoverBox.w);
  float fd = fwidth(d), w = max(fd * 0.75, 0.012), wy = fwidth(vUv.y) * 2.0 + 1e-4;
  if (vA < 0.004) discard;
  float th = 0.45 - 0.07 * smoothstep(450.0, 1000.0, uCamDist);
  // the paper cut and, round it, the sumi keyline (~${SHIRO_NUKI.keyPx} px past the edge; a rule: its inner half on its whole width)
  float kw = th - clamp(${SHIRO_NUKI.keyPx.toFixed(2)} * fd, 0.08, 0.36), a = smoothstep(th - w, th + w, d), key = smoothstep(kw - w, kw + w, d);
  if (vRule > 0.5) {
    float across = abs(vUv.y - 0.5) * 2.0, thin = clamp(0.5 / wy, 0.25, 1.0) * smoothstep(0.0, 0.16, vUv.x) * (1.0 - smoothstep(0.84, 1.0, vUv.x));
    a = (1.0 - smoothstep(0.55 - wy, 0.55 + wy, across)) * thin;
    key = (1.0 - smoothstep(1.0 - wy, 1.0 + wy, across)) * thin;
  }
  float fade = smoothstep(1.5, 7.0, vCoast) * (1.0 - smoothstep(1500.0, 2300.0, length(vWorld.xz - uCameraPos.xz) / ${ATLAS_FIT_GLSL})) * vA;
  float silver = smoothstep(0.5, 0.65, uNight);
#ifdef HALO_PASS
  gl_FragColor = vec4(uHaloCol / max(uWbExposure, 1e-3), min(1.0, key * uHalo * mix(1.0, 0.5, silver) * fade * (1.0 + ${SHIRO_HOVER.key.toFixed(2)} * hov)));
#else
  float grain = 0.91 + 0.09 * sin(vWorld.x * 0.9 + sin(vWorld.z * 0.7) * 2.0);
  float golden = (1.0 - smoothstep(0.06, 0.36, uSunDir.y)) * smoothstep(-0.02, 0.04, uSunDir.y) * (1.0 - silver);
  float dens = mix(${f3(SHIRO_NUKI.dayDens)}, ${f3(SHIRO_NUKI.nightDens)}, silver) * grain * (1.0 + 0.20 * golden) * (1.0 + ${SHIRO_HOVER.dens.toFixed(2)} * hov);
  // noon washi cools through the evening to the moon parchment, at night held under ${SHIRO_NUKI.nightCap} x uWbLadderRef (Law 4)
  vec3 moon = uInkNight * min(1.0, ${f3(SHIRO_NUKI.nightCap)} * uWbLadderRef / max(dot(uInkNight, vec3(0.2126, 0.7152, 0.0722)), 1e-3));
  gl_FragColor = vec4(mix(uInkDay, moon, smoothstep(0.0, 0.65, uNight)) / max(uWbExposure, 1e-3), min(1.0, a * dens * fade));
#endif
}`;

export class ChartLettering {
  /** Halo pass + ink pass (same geometry). */
  readonly mesh = new THREE.Group();
  private readonly mat: THREE.ShaderMaterial;
  private readonly haloMat: THREE.ShaderMaterial;
  readonly camDist = { value: 600 };
  /** v3: the Atlas fit (atlasFitScale) both passes normalise their horizontal-distance fades by (ATLAS_FIT_GLSL). */
  readonly fitScale = { value: 1 };

  constructor(specs: readonly LabelSpec[], font: ChartFont, atlas: THREE.Texture, u: WorldUniforms, ocean: OceanService | undefined, seaLevel: number) {
    const pos: number[] = [], uv: number[] = [], fade: number[] = [], ink: number[] = [], slot: number[] = [], idx: number[] = [], boxA: number[] = [], boxB: number[] = [];
    const nightInk: number[] = [];
    const [AW, AH] = font.atlas;
    for (const spec of specs) {
      // the main (widest) line's box: its corners decide whether the frame edge would cut the name
      const box = labelFootprint(spec, font).at(-1)!;
      for (const q of layoutLabel(spec, font)) {
        const b = pos.length / 3;
        let uvs: Array<[number, number]>;
        if (q.slot < 0) uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
        else {
          const col = q.slot % font.cols, row = Math.floor(q.slot / font.cols);
          const u0 = (col * font.cell) / AW, u1 = ((col + 1) * font.cell) / AW;
          const vTop = 1 - (row * font.cell) / AH, vBot = 1 - ((row + 1) * font.cell) / AH;
          uvs = [[u0, vBot], [u1, vBot], [u1, vTop], [u0, vTop]];
        }
        // tessellated (~3.5 m cells) so the print follows the swell instead of letting crests poke through it
        const [c0, c1, , c3] = q.c;
        const nu = Math.min(14, Math.max(1, Math.ceil(Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) / 3.5)));
        const nv = Math.min(14, Math.max(1, Math.ceil(Math.hypot(c3[0] - c0[0], c3[1] - c0[1]) / 3.5)));
        const lerp2 = (a: [number, number], bb: [number, number], t: number): [number, number] => [a[0] + (bb[0] - a[0]) * t, a[1] + (bb[1] - a[1]) * t];
        for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
          const s = i / nu, t = j / nv;
          const p = lerp2(lerp2(q.c[0], q.c[1], s), lerp2(q.c[3], q.c[2], s), t);
          const w = lerp2(lerp2(uvs[0], uvs[1], s), lerp2(uvs[3], uvs[2], s), t);
          pos.push(p[0], 0, p[1]);
          uv.push(w[0], w[1]);
          fade.push(...spec.fade);
          ink.push(spec.ink);
          nightInk.push(spec.nightInk ?? 1);
          slot.push(q.slot);
          boxA.push(box[0][0], box[0][1], box[1][0], box[1][1]);
          boxB.push(box[2][0], box[2][1], box[3][0], box[3][1]);
        }
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
          const a = b + j * (nu + 1) + i, c = a + nu + 1;
          idx.push(a, a + 1, c + 1, a, c + 1, c);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute("aFade", new THREE.Float32BufferAttribute(fade, 4));
    g.setAttribute("aInk", new THREE.Float32BufferAttribute(ink, 1));
    g.setAttribute("aNightInk", new THREE.Float32BufferAttribute(nightInk, 1));
    g.setAttribute("aSlot", new THREE.Float32BufferAttribute(slot, 1));
    g.setAttribute("aBoxA", new THREE.Float32BufferAttribute(boxA, 4));
    g.setAttribute("aBoxB", new THREE.Float32BufferAttribute(boxB, 4));
    g.setIndex(idx);
    g.computeBoundingSphere();

    atlas.colorSpace = THREE.NoColorSpace;
    // The SDF shader samples only .r. DOM-source RED uploads retain the same bytes, orientation and mips.
    atlas.format = THREE.RedFormat;
    atlas.internalFormat = "R8";
    atlas.minFilter = THREE.LinearMipmapLinearFilter;
    atlas.magFilter = THREE.LinearFilter;
    atlas.anisotropy = 8;
    atlas.needsUpdate = true;
    const sh = ocean?.shared;
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT_NIGHT_INK, fragmentShader: FRAG_SHIRO,
      uniforms: {
        uTime: sh?.uTime ?? { value: 0 },
        uSea: sh?.uSea ?? { value: new THREE.Vector4(0, 0, 0, 0) },
        uSdf: sh?.uSdf ?? { value: new THREE.DataTexture(new Uint8Array([255, 0, 255, 255]), 1, 1) },
        uSdfBounds: sh?.uSdfBounds ?? { value: new THREE.Vector4(-1e4, -1e4, 1e4, 1e4) },
        uSceneCenter: sh?.uSceneCenter ?? { value: new THREE.Vector2() },
        // swell parity: the ocean's own displacement uniforms
        uMainlandFade: sh?.uMainlandFade ?? { value: 0 },
        uSeaLevel: { value: seaLevel },
        uCamDist: this.camDist, uFitScale: this.fitScale,
        uAtlas: { value: atlas },
        uNight: u.uNight,
        uCameraPos: u.uCameraPos,
        uSunDir: u.uSunDir,
        uInkDay: { value: new THREE.Color(SHIRO_NUKI.paper) },
        uInkNight: { value: new THREE.Color(SHIRO_NUKI.moon) },
        uHaloCol: { value: new THREE.Color(SHIRO_NUKI.keyline) },
        uHalo: { value: SHIRO_NUKI.keyA },
        uWbLadderRef: woodblockGlobals.uWbLadderRef, uWbExposure: woodblockGlobals.uWbExposure,
        uHoverBox: letteringHover.uHoverBox, uHoverK: letteringHover.uHoverK,
      },
      transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      // far off and grazing, the swell's own crests would nibble the print: a little depth bias (hulls still occlude)
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6,
    });
    this.haloMat = this.mat.clone();
    this.haloMat.uniforms = this.mat.uniforms;   // same uniform objects
    this.haloMat.defines = { HALO_PASS: 1 };
    const halo = new THREE.Mesh(g, this.haloMat), inkMesh = new THREE.Mesh(g, this.mat);
    // right after the sea (60), before every other transparent
    halo.renderOrder = 61; inkMesh.renderOrder = 62;
    halo.frustumCulled = inkMesh.frustumCulled = false;
    this.mesh.name = "chart-lettering";
    this.mesh.add(halo, inkMesh);
  }

  dispose(): void { (this.mesh.children[0] as THREE.Mesh).geometry.dispose(); this.mat.dispose(); this.haloMat.dispose(); }
}
