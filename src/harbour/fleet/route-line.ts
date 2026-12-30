import * as THREE from "three";
import type { EngineContext } from "../engine/types";
import type { Boat } from "../model/types";
import { OCEAN_DISP_GLSL } from "../ocean/shaders/ocean-disp";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { nightCapped } from "./selection-marks";

/**
 * The route as a chart line (12-M3): when a circuit boat is selected, today's rounds under the plan are
 * pencilled on the water as a navigator would — the leg she is on in brass dashes that draw on once the
 * camera has landed (fading out behind her), later legs fainter and finer, a *ya-jirushi* chevron on every 5th dash
 * pointing along her course, an engraved brass lozenge at each port of call (the next stop ◈). Dock time uses a
 * rounded weight for the stops retained in the simulation. The panel keeps reported chain amounts and simulated time
 * separate. Static single-chain hulls draw no route. By night it prints under the nav-lamp rung (Law 4).
 *
 * One draw (a screen-width ribbon expanded in the vertex shader), ≤ ~4k vertices, only while selected.
 */

/** Spacing (m) of the ribbon's samples (paths are sampled finer; this is plenty for a calm curve). */
export const ROUTE_STEP_M = 4;
/** Height above mean sea level (m): above the swell's usual troughs, so the line lies on the water. */
const LIFT_M = 0.8;
/** Dash period at the camera target in CSS px, before foreshortening. */
const DASH_PX = 13;
/** Draw-on time (s) after the glide lands. */
const DRAW_S = 0.6;
/** Re-read the itinerary this often (s): she casts off for the next leg, or the plan changes. */
const REFRESH_S = 2;
/** Faster re-read in backing-line mode so dashed arcs smoothly track sailing backed core stablecoins. */
const BACKING_REFRESH_S = 0.5;

export interface Itinerary {
  legs: Array<{ pts: Float32Array; current: boolean }>;
  ports: Array<[number, number]>;
  /**
   * Backing-line mode (selected tokenized fund → backed core stablecoins, and P2-A's reverse custody threads: selected
   * core stablecoin → the Reserve funds backed by her): full arcs with no behind-boat fade, in stitched thread (short
   * running stitches, no chevrons).
   */
  backing?: boolean;
}

/** Points per custody arc (a gentle quadratic bow, as `backingItinerary`'s fund → coin arcs). */
export const CUSTODY_ARC_STEPS = 15;
/**
 * P2-A reverse custody threads (fundMeta.backedIds, the stablecoins register): from a selected core stablecoin to every
 * live Reserve Anchorage fund whose backing names her, bowed alternately left and right. Null when none (or she is
 * not on the water). Pure; `funds` are the funds that name her.
 */
export function custodyItinerary(coreId: string, funds: readonly string[], pose: { ids: readonly string[]; position: ArrayLike<number> }, indexOf: (id: string) => number = (id) => pose.ids.indexOf(id)): Itinerary | null {
  if (!funds.length) return null;
  const ci = indexOf(coreId);
  if (ci < 0) return null;
  const cx0 = pose.position[ci * 3], cz0 = pose.position[ci * 3 + 2];
  const legs: Itinerary["legs"] = [], ports: Itinerary["ports"] = [];
  for (const id of funds) {
    const fi = indexOf(id);
    if (fi < 0) continue;
    const fx = pose.position[fi * 3], fz = pose.position[fi * 3 + 2];
    const dx = fx - cx0, dz = fz - cz0, dist = Math.hypot(dx, dz);
    if (dist < 0.5) continue;
    const bow = Math.min(24, dist * 0.12) * (legs.length % 2 === 0 ? -1 : 1);
    const mx = (cx0 + fx) * 0.5 - (dz / dist) * bow, mz = (cz0 + fz) * 0.5 + (dx / dist) * bow;
    const pts = new Float32Array((CUSTODY_ARC_STEPS + 1) * 2);
    for (let k = 0; k <= CUSTODY_ARC_STEPS; k++) {
      const t = k / CUSTODY_ARC_STEPS, u = 1 - t;
      pts[k * 2] = u * u * cx0 + 2 * u * t * mx + t * t * fx;
      pts[k * 2 + 1] = u * u * cz0 + 2 * u * t * mz + t * t * fz;
    }
    legs.push({ pts, current: true });
    ports.push([fx, fz]);
  }
  return legs.length ? { legs, ports, backing: true } : null;
}

const BACKING_ARC_STEPS = 15;

/** Gentle curved backing arcs on the water from a selected tokenized fund to each live backed core stablecoin. */
export function backingItinerary(
  fund: Boat,
  pose: { ids: readonly string[]; position: ArrayLike<number> },
  allowId?: (id: string) => boolean,
): Itinerary | null {
  const backedIds = fund.fundMeta?.backedIds;
  if (!backedIds?.length) return null;
  const fi = pose.ids.indexOf(fund.id);
  if (fi < 0) return null;
  const fx = pose.position[fi * 3], fz = pose.position[fi * 3 + 2];
  const legs: Itinerary["legs"] = [];
  const ports: Itinerary["ports"] = [];
  for (const id of backedIds) {
    if (allowId && !allowId(id)) continue;
    const bi = pose.ids.indexOf(id);
    if (bi < 0) continue;
    const bx = pose.position[bi * 3], bz = pose.position[bi * 3 + 2];
    const dx = bx - fx, dz = bz - fz, dist = Math.hypot(dx, dz);
    if (dist < 0.5) continue;
    const bow = Math.min(24, dist * 0.12) * (legs.length % 2 === 0 ? 1 : -1);
    const cx = (fx + bx) * 0.5 - (dz / dist) * bow;
    const cz = (fz + bz) * 0.5 + (dx / dist) * bow;
    const pts = new Float32Array((BACKING_ARC_STEPS + 1) * 2);
    for (let k = 0; k <= BACKING_ARC_STEPS; k++) {
      const t = k / BACKING_ARC_STEPS, u = 1 - t;
      pts[k * 2] = u * u * fx + 2 * u * t * cx + t * t * bx;
      pts[k * 2 + 1] = u * u * fz + 2 * u * t * cz + t * t * bz;
    }
    legs.push({ pts, current: true });
    ports.push([bx, bz]);
  }
  return legs.length ? { legs, ports, backing: true } : null;
}

/**
 * Resample a polyline (x, z interleaved) to a fixed step, keeping both ends. Pure; unit-tested.
 */
export function resample(pts: Float32Array, step: number): number[] {
  const out: number[] = [];
  const n = pts.length >> 1;
  if (n === 0) return out;
  out.push(pts[0], pts[1]);
  let carry = 0;
  for (let i = 1; i < n; i++) {
    const ax = pts[i * 2 - 2], az = pts[i * 2 - 1], bx = pts[i * 2], bz = pts[i * 2 + 1];
    const len = Math.hypot(bx - ax, bz - az);
    let d = step - carry;
    while (d <= len) { const t = d / len; out.push(ax + (bx - ax) * t, az + (bz - az) * t); d += step; }
    carry = len - (d - step);
  }
  const lx = pts[n * 2 - 2], lz = pts[n * 2 - 1];
  if (out[out.length - 2] !== lx || out[out.length - 1] !== lz) out.push(lx, lz);
  return out;
}

/** Half width (px) the leg ribbon is expanded to: the hairline keeps its own, the chevrons take the rest. */
const RIBBON_PX = 4;
/** Port lozenge half size (m): CSS-scaled with the camera's distance, so the stops survive Atlas. */
export const portRadius = (distance: number): number => Math.min(7, Math.max(2.2, 2.2 * distance / 410));

export const ROUTE_VERT = /* glsl */ `
attribute vec2 aSide;
attribute vec2 aNormal;
attribute float aS;
uniform vec2 uPixel;
uniform float uOceanOn, uPortR;
uniform vec3 uCameraPos;
varying float vS;
varying float vKind;
varying float vSide;
${OCEAN_DISP_GLSL}
void main() {
  vS = aS;
  vKind = aSide.y;
  vSide = aSide.x;
  vec3 p = position;
  // a port lozenge is a world quad (corners aSide.x, aNormal.x), the next stop 1.5x; a leg, a ribbon RIBBON_PX a side
  float port = step(1.5, vKind);
  p.xz += port * vec2(aSide.x, aNormal.x) * uPortR * (1.0 + 0.5 * step(2.5, vKind));
  if (uOceanOn > 0.5) {
    float coast, damp;
    p.y += hbOceanDisp(p.xz, length(p.xz - uCameraPos.xz), coast, damp);
  }
  // Expand across the projected tangent, so even an east-west course keeps its hairline.
  mat4 pv = projectionMatrix * modelViewMatrix;
  vec4 c = pv * vec4(p, 1.0);
  vec4 t = pv * vec4(aNormal.y, 0.0, -aNormal.x, 0.0);
  vec2 d = (t.xy * c.w - c.xy * t.w) / uPixel;
  c.xy += vec2(d.y, -d.x) / max(length(d), 0.001) * uPixel * c.w * ${RIBBON_PX.toFixed(1)} * (1.0 - port) * vSide;
  gl_Position = c;
}`;

/**
 * The legs: brass dashes (the hairline 1.3 px a side, later legs 1.0), every 5th dash carrying a *ya-jirushi* chevron
 * pointing along the course (+s); the ports of call: engraved lozenges (◇), the next stop ◈. Derivatives first (uniform
 * control flow), then the draw-on discard.
 */
export const ROUTE_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uDraw;      // drawn up to this arc length (m)
uniform float uBoatS;     // her place on the current leg (m)
uniform float uK;         // presence 0..1
uniform float uDash;
uniform float uStitch;    // 1: custody thread (backing mode): short running stitches, no chevrons
varying float vS;
varying float vKind;
varying float vSide;
void main() {
  float aa = max(0.0001, 0.5 * fwidth(vS)), mpp = max(length(vec2(dFdx(vS), dFdy(vS))), 1e-4);
  float lz = abs(vSide) + abs(vS), lw = fwidth(lz) + 1e-4;
  if (vKind < 1.5 && vS > uDraw) discard;
  float a, edge;
  if (vKind > 1.5) {
    float rim = abs(lz - 0.72) - max(0.1, 0.8 * lw);
    a = 0.9 * max(1.0 - smoothstep(-lw, lw, rim), step(2.5, vKind) * (1.0 - smoothstep(0.26 - lw, 0.26 + lw, lz)));
    edge = smoothstep(0.0, 0.1, abs(lz - 0.72) - 0.06) * step(0.4, lz);
  } else {
    bool later = vKind > 0.5;
    float period = uDash * (later ? 0.62 : 1.0) * (1.0 - 0.55 * uStitch);
    float gap = abs(fract(vS / period) - 0.5) - mix(later ? 0.18 : 0.29, 0.22, uStitch);
    float k = later ? 0.5 : 0.78 * smoothstep(uBoatS - 40.0, uBoatS - 4.0, vS);
    float px = abs(vSide) * ${RIBBON_PX.toFixed(1)}, side = px / (later ? 1.0 : mix(1.3, 0.9, uStitch));
    a = k * (1.0 - smoothstep(-aa, aa, gap * period)) * (1.0 - smoothstep(0.52, 1.0, side));
    // ya-jirushi: arms from the tip (1.5 px ahead) back to 3.5 px a side, 1.1 px thick
    float along = (fract(vS / (5.0 * period)) - 0.5) * 5.0 * period / mpp;
    float arm = abs(along - 1.5 + 0.86 * px) * 0.76;
    float chev = k * (1.0 - smoothstep(0.3, 1.0, arm)) * (1.0 - smoothstep(3.0, 3.8, px)) * (1.0 - uStitch);
    edge = chev > a ? smoothstep(0.15, 0.95, arm) : smoothstep(0.32, 0.8, side);
    a = max(a, chev);
  }
  a *= uK;
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor * (1.0 - 0.86 * edge), a);
}`;

export class RouteLine {
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private readonly mat: THREE.ShaderMaterial;
  private id: string | null = null;
  private itinerary: Itinerary | null | undefined;
  private backing = false;
  private refresh = 0;
  private total = 0;
  /** The current leg's resampled points (for her place along it). */
  private cur: number[] = [];
  private drawT = 0;
  private k = 0;

  private height = 0;
  private observer?: ResizeObserver;

  resize(): void { this.height = this.ctx.renderer.domElement.clientHeight || globalThis.innerHeight || 1; }

  private fallbackSdf: THREE.DataTexture | null = null;

  constructor(private readonly ctx: EngineContext, private readonly read: (id: string) => Itinerary | null) {
    if (typeof ResizeObserver !== "undefined" && ctx.renderer?.domElement) {
      this.observer = new ResizeObserver(() => this.resize());
      this.observer.observe(ctx.renderer.domElement);
    }
    const oc = ctx.services?.get("ocean")?.shared;
    if (!oc) {
      this.fallbackSdf = Object.assign(new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1), { needsUpdate: true });
    }
    this.mat = new THREE.ShaderMaterial({
      vertexShader: ROUTE_VERT, fragmentShader: ROUTE_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color(0.83, 0.62, 0.29) }, uDraw: { value: 0 }, uBoatS: { value: 0 },
        uK: { value: 0 }, uDash: { value: 1 }, uStitch: { value: 0 }, uPixel: { value: new THREE.Vector2() }, uPortR: { value: 2.2 },
        uOceanOn: { value: oc ? 1 : 0 },
        uTime: oc?.uTime ?? { value: 0 },
        uCameraPos: ctx.uniforms?.uCameraPos ?? { value: new THREE.Vector3() },
        uSea: oc?.uSea ?? { value: new THREE.Vector4() },
        uSdfBounds: oc?.uSdfBounds ?? { value: new THREE.Vector4(-1, -1, 1, 1) },
        uSdf: oc?.uSdf ?? { value: this.fallbackSdf },
        uSceneCenter: oc?.uSceneCenter ?? { value: new THREE.Vector2() },
        uMainlandFade: oc?.uMainlandFade ?? { value: 0 },
      },
      transparent: true, depthWrite: false, depthTest: true, fog: false,
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
  }

  /** Show a boat's rounds (null hides). */
  show(id: string | null): void {
    if (id === this.id) return;
    this.id = id;
    this.itinerary = undefined;
    this.refresh = 0;
    if (id !== null) this.drawT = 0;
  }

  /** Per frame. `landed`: the camera has finished its glide (the line draws on only then). */
  update(dt: number, landed: boolean, reduced: boolean, boat: [number, number] | null): void {
    const want = this.id && boat ? 1 : 0;
    this.k += (want - this.k) * (reduced ? 1 : 1 - Math.exp(-dt * 6));
    if (!want && this.k < 0.01) {
      this.k = 0;
      this.disposeMesh();
      this.backing = false;
      this.itinerary = undefined;
      return;
    }
    if (this.id && (this.refresh -= dt) <= 0) {
      this.rebuild(this.read(this.id));
      this.refresh = this.backing ? BACKING_REFRESH_S : REFRESH_S;
    }
    const m = this.mesh;
    if (!m) return;
    m.visible = true;
    if (landed || this.drawT > 0) this.drawT += dt;
    const u = this.mat.uniforms;
    u.uDraw.value = reduced || this.drawT >= DRAW_S ? this.total + 1 : this.total * (this.drawT / DRAW_S) ** 0.7;
    u.uK.value = this.k;
    u.uStitch.value = this.backing ? 1 : 0;
    u.uBoatS.value = this.backing ? -1e6 : boat ? this.placeOf(boat[0], boat[1]) : 0;
    if (!this.height) this.resize();
    const cam = this.ctx.camera, h = this.height;
    const dist = cam.position.distanceTo(this.ctx.rig.target);
    u.uPixel.value.set(2 / (h * cam.aspect), 2 / h);
    u.uDash.value = DASH_PX * dist * 2 / (h * cam.projectionMatrix.elements[5]);
    u.uPortR.value = portRadius(dist);
    const night = this.ctx.uniforms.uNight.value;
    // Law 4: by night the route prints no brighter than a nav lamp (0.21 B)
    if (this.backing) nightCapped(u.uColor.value.setRGB(0.8, 0.64, 0.34).multiplyScalar(1 - 0.5 * night), NIGHT_LUMINANCE_LADDER.navLight, night);
    else nightCapped(u.uColor.value.setRGB(0.83, 0.62, 0.29).multiplyScalar(1 - 0.4 * night), NIGHT_LUMINANCE_LADDER.navLight, night);
  }

  /** Her arc length on the current leg: the nearest resampled point. */
  private placeOf(x: number, z: number): number {
    const c = this.cur;
    let best = 0, bd = Infinity;
    for (let i = 0; i < c.length; i += 2) {
      const d = (c[i] - x) ** 2 + (c[i + 1] - z) ** 2;
      if (d < bd) { bd = d; best = i >> 1; }
    }
    return best * ROUTE_STEP_M;
  }

  private rebuild(it: Itinerary | null): void {
    if (it === this.itinerary) return;
    this.itinerary = it;
    this.backing = Boolean(it?.backing);
    this.disposeMesh();
    if (!it || !it.legs.length) { this.cur = []; this.total = 0; return; }
    const pos: number[] = [], side: number[] = [], nrm: number[] = [], sArr: number[] = [], idx: number[] = [];
    let s = 0, maxS = 0, v = 0;
    // corners (u, v) = (-1,-1) (1,-1) (-1,1) (1,1): wound 0 2 1 / 1 2 3 so the lozenge faces up (+Y), FrontSide from above
    const quad = () => { idx.push(v - 4, v - 2, v - 3, v - 3, v - 2, v - 1); };
    it.legs.forEach((leg, li) => {
      if (this.backing) s = 0;
      const pts = resample(leg.pts, ROUTE_STEP_M);
      if (li === 0) this.cur = pts;
      const kind = leg.current ? 0 : 1;
      const n = pts.length >> 1;
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let tx = pts[b * 2] - pts[a * 2], tz = pts[b * 2 + 1] - pts[a * 2 + 1];
        const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        if (i > 0) s += Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
        for (const sd of [-1, 1]) {
          pos.push(pts[i * 2], LIFT_M, pts[i * 2 + 1]); side.push(sd, kind); nrm.push(-tz, tx); sArr.push(s);
        }
        v += 2;
        if (i > 0) idx.push(v - 4, v - 3, v - 2, v - 3, v - 1, v - 2);
      }
      if (s > maxS) maxS = s;
    });
    this.total = this.backing ? maxS : s;
    // ports of call: an engraved brass lozenge each (shown from the start: the stops are known); on a circuit the next
    // stop (the current leg's destination, else her one port) takes the larger ◈
    const next = this.backing ? -1 : it.ports.length > 1 ? 1 : 0;
    it.ports.forEach(([x, z], pi) => {
      for (const lv of [-1, 1]) for (const lu of [-1, 1]) {
        pos.push(x, LIFT_M + 0.05, z); side.push(lu, pi === next ? 3 : 2); nrm.push(lv, 0); sArr.push(lv);
      }
      v += 4;
      quad();
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("aSide", new THREE.Float32BufferAttribute(side, 2));
    g.setAttribute("aNormal", new THREE.Float32BufferAttribute(nrm, 2));
    g.setAttribute("aS", new THREE.Float32BufferAttribute(sArr, 1));
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.name = "route-line";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 61; // just after the water (60), before the transparent fleet dressing
    this.ctx.scene.add(this.mesh);
  }

  private disposeMesh(): void {
    if (!this.mesh) return;
    this.ctx.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh = null;
  }

  dispose(): void { this.observer?.disconnect(); this.disposeMesh(); this.mat.dispose(); this.fallbackSdf?.dispose(); }
}
