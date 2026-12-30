import * as THREE from "three";
import type { EngineContext, PreparationEntry } from "../engine/types";
import type { QualitySettings } from "../engine/quality";
import type { WorldUniforms } from "../engine/uniforms";
import { SeaShadowMask, sunShadowUniforms } from "./sun-shadow";
import { castFadeUniforms, contactShare, FIGURE_SHADOW_DIST, ShadowCasters, type CasterState, type CasterView } from "./shadow-casters";
import { ContactShadows } from "./contact-shadows";

const UP_Y = new THREE.Vector3(0, 1, 0);
const UP_Z = new THREE.Vector3(0, 0, 1);

/**
 * D3-03 / Decision #6 shadow distance: the fit covers only the view frustum within `k × rig distance` of the camera
 * (never under `min` metres, never past the diagonal of the shadow bounds, where nothing is left to shadow), so close
 * views (Waterline, Heart) spend the one map's texels on what they show instead of on the whole sea. The woodblock
 * surfaces fade the key shadow out over `fade` (shares of that distance) before the map's edge: no hard clip.
 * P1-01 / VIS-LIGHT-02 close-up fit: k 2.8 → 1.9 and min 160 → 75 m (~0.07 m per texel at a 160 m Waterline view on
 * High's 4096²), so railing and rigging shadows stop printing chunky and detached. Zero cost: same map, same cadence.
 */
export const SHADOW_DISTANCE = { k: 1.9, min: 75, fade: [0.75, 0.94] } as const;

/**
 * The shadow distance (m, along the view rays) for a rig distance: clamp(k × rigDistance, min, span), span being the
 * diagonal of the shadow bounds (minX, minZ, maxX, maxZ) and no further than 0.9 × the camera's far plane. An unknown
 * rig distance (no rig yet) keeps the whole span.
 */
export function shadowDistance(rigDistance: number | undefined, bounds: THREE.Vector4, far: number): number {
  const span = Math.min(far * 0.9, Math.max(SHADOW_DISTANCE.min, Math.hypot(bounds.z - bounds.x, bounds.w - bounds.y)));
  if (rigDistance === undefined || !(rigDistance > 0)) return span;
  return THREE.MathUtils.clamp(rigDistance * SHADOW_DISTANCE.k, Math.min(SHADOW_DISTANCE.min, span), span);
}

/**
 * P0-04: the key light's shadow target, as three's PCF WebGLShadowMap would build it (r186 WebGLShadowMap.render:
 * DepthTexture UnsignedIntType / DepthFormat, compare LessEqual or GreaterEqual on a reversed depth buffer, linear
 * filters, `<light>.shadowMap` name), but with a 1-byte R8 colour attachment instead of its unused RGBA8 one. Three
 * samples the depth texture (only a RGFormat VSM map reads `.texture`) and needs a colour attachment (`count >= 1`),
 * so R8 is the smallest legal one: −48 / −12 / −3 MiB on High / Medium / Low. three keeps an assigned map (it builds its
 * own only while `shadow.map === null` or the shadow type changed).
 */
export function createShadowTarget(size: number, name: string, reversedDepth = false): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, type: THREE.UnsignedByteType });
  target.texture.name = `${name}.shadowMapColor`;
  const depth = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  depth.format = THREE.DepthFormat;
  depth.name = `${name}.shadowMap`;
  depth.compareFunction = reversedDepth ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
  depth.minFilter = THREE.LinearFilter;
  depth.magFilter = THREE.LinearFilter;
  target.depthTexture = depth;
  return target;
}

/**
 * Key light (sun by day, moon by night) with ONE shadow map fitted to what the camera sees, a shadowless
 * fill sun and the world (hemisphere) light — all driven by the shared uniforms (TimeOfDay).
 *
 * Shadow fit: the view frustum's ground footprint (y = 0 and y = top) is clipped to the island bounds,
 * projected into light space, and the ortho box is quantised (extent steps + texel-snapped centre) so
 * panning/zooming never swims the shadow edges.
 *
 * E05 still shadows: the map is a cache. update() (before the casters) fits it and resolves the sea mask of the last
 * map; finalize() (scene.onBeforeRender: after every caster updated, before three renders the map) asks the caster
 * registry (world/shadow-casters.ts) what changed and re-renders only on a fit / sun-drift / tier change, a change of
 * what the map holds, or at the tier cadence while a dynamic caster is in it. A held frame does no shadow or mask work.
 */
export class SunRig {
  readonly key = new THREE.DirectionalLight(0xffffff, 1);
  readonly fill = new THREE.DirectionalLight(0xffffff, 1);
  /** World light at 0.85 × the Blender-equivalent π: the height-field AO only darkens, never adds back the EEVEE bounce. */
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, Math.PI * 0.85);
  readonly group = new THREE.Group();
  /** World-space region the shadow may cover: (minX, minZ, maxX, maxZ) and max structure height. */
  bounds = new THREE.Vector4(-400, -400, 400, 400);
  topY = 36;
  private mapSize: number;
  private quality: QualitySettings | null = null;
  private sinceShadow = 1e9;
  private framesSinceShadow = 1e9;
  private readonly heldSun = new THREE.Vector3(0, 1, 0);
  /** half extent, centre x/y, depth range, sun direction of the last fit */
  private readonly lastFit = new Float64Array(8);
  private readonly lightView = new THREE.Matrix4();
  private readonly lightViewInv = new THREE.Matrix4();
  private readonly ray = new THREE.Ray();
  private readonly pts: THREE.Vector3[] = Array.from({ length: 32 }, () => new THREE.Vector3());
  private readonly tmp = new THREE.Vector3();
  private readonly ndc = new THREE.Vector3();
  /** the sea's resolved shadow (world/sun-shadow.ts); dirty while a requested map render has not been resolved */
  private readonly seaMask = new SeaShadowMask();
  private seaMaskDirty = false;
  private seaMaskValid = false;
  /** E05: what the map holds, and the contact quads far casters hand their shadow over to */
  readonly casters = new ShadowCasters();
  readonly contacts = new ContactShadows();
  /**
   * E05 diagnostics (dev captures): map renders asked vs frames held, why the last render was asked, and the running
   * count per reason (P0-02: the idle / orbiting histogram the High 30 Hz cadence bank is measured from)
   */
  readonly stats = { renders: 0, holds: 0, live: false, reason: "", byReason: { tier: 0, fit: 0, casters: 0, live: 0 } };
  private ctx: EngineContext | null = null;
  /** The depth compare the shadow target was built for (a reversed depth buffer compares GreaterEqual). */
  private mapReversed = false;
  /** Our last target until a render of it is asked (finalize): it holds no map yet, so the sea mask never resolves it. */
  private unrendered: THREE.WebGLRenderTarget | null = null;
  private scene: THREE.Scene | null = null;
  private sceneBeforeRender: THREE.Object3D["onBeforeRender"] | null = null;
  /** update() → finalize(): a forced (tier) or moved (fit / sun) map, and the tier cadence having elapsed */
  private readonly pending = { force: false, moved: false, cadence: false };
  private finalized = true;
  private wasLive = false;
  private readonly casterState: CasterState = { live: false, changed: false };
  private readonly casterView: { camera: THREE.PerspectiveCamera; viewHeight: number; sun: THREE.Vector3; frustum: THREE.Frustum | null } =
    { camera: new THREE.PerspectiveCamera(), viewHeight: 1, sun: this.heldSun, frustum: null };
  /**
   * World metres per shadow-map texel of the current fit (the larger axis). The v3 woodblock surfaces derive their
   * bounded receiver bias from it; the v2 kit and sea programs do not read it.
   */
  shadowTexelWorld = 0.2;
  /**
   * D3-03: the woodblock surfaces' key-shadow fade (camera distance, m): fully cast up to `start`, gone by `end`, both
   * inside the capped fit (SHADOW_DISTANCE). 0 / 0 until the first fit (no fade).
   */
  readonly shadowFade = { start: 0, end: 0 };
  /** The canvas CSS height, read once per resize (P-PERF: read each frame, it forced a style and layout pass mid-frame). */
  private viewH = 0;

  constructor(mapSize = 4096) {
    this.mapSize = mapSize;
    const k = this.key;
    k.castShadow = true;
    k.shadow.mapSize.set(mapSize, mapSize);
    k.shadow.radius = 1.75;
    k.shadow.bias = -0.00025;
    k.shadow.camera.near = 1;
    k.shadow.camera.far = 2000;
    this.assignShadowTarget(false);
    this.fill.castShadow = false;
    this.group.add(k, k.target, this.fill, this.fill.target, this.hemi, this.contacts.mesh);
    this.group.name = "harbour-sun-rig";
  }

  preparationEntry(): PreparationEntry { return this.seaMask.preparationEntry(); }

  /** P0-04: (re)build the key light's R8 shadow target at the current map size (see createShadowTarget). */
  private assignShadowTarget(reversedDepth: boolean): void {
    const shadow = this.key.shadow as { map: THREE.WebGLRenderTarget | null };
    shadow.map?.dispose();   // disposes its depth texture too (three's deallocateRenderTarget)
    shadow.map = this.unrendered = createShadowTarget(this.mapSize, this.key.name, reversedDepth);
    this.mapReversed = reversedDepth;
  }

  /** Follow this scene: census its casters, watch the depth twin's uniforms, and finalize each frame before its render. */
  private attach(scene: THREE.Scene, u: WorldUniforms): void {
    this.detach();
    this.scene = scene;
    this.casters.attach(scene);
    // the kit's shadow twin drops bare crowns by these (world/materials.ts kitDepth): a season step re-renders the map
    this.casters.watch(u.uFoliage); this.casters.watch(u.uSeasonPhase);
    const before = this.sceneBeforeRender = scene.onBeforeRender;
    scene.onBeforeRender = (...args: Parameters<THREE.Object3D["onBeforeRender"]>) => {
      before.apply(scene, args);
      const cam = args[2];
      if (this.ctx && cam && cam !== this.ctx.camera) return;
      this.finalize();
    };
  }

  private detach(): void {
    if (this.scene && this.sceneBeforeRender) this.scene.onBeforeRender = this.sceneBeforeRender;
    this.scene = null; this.sceneBeforeRender = null;
    this.casters.detach();
  }

  /**
   * Shadow-map caching: the map is re-rendered only when the fitted light frustum moved (pan/zoom, sun
   * drift beyond ~0.1°), when the quality tier changed, when what it holds changed (finalize), or on the
   * tier's refresh interval while a dynamic caster is in it (boats, figures near the camera). High/Medium
   * refresh at 30 Hz then (P0-02), Low at 15 Hz while the camera is still, and never two frames running on
   * the interval alone (at 15-30 fps the interval would otherwise elapse every frame). A fit (pan / zoom /
   * sun step) still re-renders at once on every tier.
   */
  update(ctx: EngineContext, delta = 0): void {
    const u = ctx.uniforms;
    this.ctx = ctx;
    if (this.scene !== ctx.scene && ctx.scene) this.attach(ctx.scene, u);
    const q = ctx.services.get("quality")?.settings;
    let force = false;
    if (q && q !== this.quality) {
      this.quality = q;
      if (this.key.shadow.mapSize.x !== q.shadowMapSize) {
        this.key.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
        this.mapSize = q.shadowMapSize;
        this.assignShadowTarget(this.mapReversed);
        this.seaMaskValid = false;
      }
      force = true;
    }
    // P0-04: three left with no target would build its RGBA8 default; a reversed depth buffer needs the other compare
    const reversed = ctx.renderer.state?.buffers.depth.getReversed() === true;
    if (!this.key.shadow.map || reversed !== this.mapReversed) {
      this.assignShadowTarget(reversed);
      this.seaMaskValid = false;
      force = true;
    }
    this.key.color.copy(u.uSunColor.value);
    this.fill.color.copy(u.uFillColor.value);
    this.hemi.color.copy(u.uHemiSky.value);
    this.hemi.groundColor.copy(u.uHemiGround.value);
    this.fill.position.copy(u.uFillDir.value).multiplyScalar(100);
    this.fill.target.position.set(0, 0, 0);
    // moonlight: softer, lighter shadows
    this.key.shadow.intensity = 1 - 0.3 * u.uNight.value;
    // 02-L6: a low sun's long shadows soften with distance (penumbra by elevation; crisp colonnades at midday)
    const elDeg = Math.asin(THREE.MathUtils.clamp(u.uSunDir.value.y, -1, 1)) * THREE.MathUtils.RAD2DEG;
    this.key.shadow.radius = 1.75 + 2.0 * u.uNight.value + 2.2 * (1 - THREE.MathUtils.smoothstep(elDeg, 5, 28)) * (1 - u.uNight.value);
    // hold the shadow sun until it drifted ~0.1° (or a live refresh is due): a running clock must not force a re-render
    const interval = q?.shadowInterval ?? 0;
    this.sinceShadow += delta;
    this.framesSinceShadow++;
    const cadence = this.sinceShadow >= interval && (interval <= 0 || this.framesSinceShadow >= (q?.shadowMinFrames ?? 1));
    if (force || (cadence && this.wasLive) || this.heldSun.angleTo(u.uSunDir.value) > 0.002) this.heldSun.copy(u.uSunDir.value);
    // D3-03: the fit stops at the shadow distance (k × rig distance); the surfaces fade out before it
    const maxDist = shadowDistance(ctx.rig?.distance, this.bounds, ctx.camera.far);
    this.shadowFade.start = maxDist * SHADOW_DISTANCE.fade[0];
    this.shadowFade.end = maxDist * SHADOW_DISTANCE.fade[1];
    const moved = this.fitShadow(ctx.camera, this.heldSun, maxDist);
    const sm = ctx.renderer.shadowMap;
    sm.autoUpdate = false;
    // 02-L1: the sea reads the same map through a resolved mask (world/sun-shadow.ts); 4 taps on High, 1 on Medium/Low.
    // three clears needsUpdate once it rendered the map we asked for (last frame): resolve it before asking again
    const target = this.key.shadow.map;
    const ss = sunShadowUniforms, map = target && target !== this.unrendered ? target.depthTexture : null;
    const consumer = ctx.services.has("ocean") && q?.tier !== "low";
    ss.uKeyShadowP.value.set(0, (this.key.shadow.radius * 0.8) / this.mapSize, q?.tier === "high" ? 4 : 1, this.key.shadow.intensity);
    if (!consumer) {
      this.seaMask.suspend(); this.seaMaskValid = false; this.seaMaskDirty = true;
    } else if (map && this.seaMaskDirty && !sm.needsUpdate) {
      this.seaMaskValid = this.seaMask.resolve(ctx.renderer, map, this.mapSize, this.key.shadow.matrix);
      this.seaMaskDirty = !this.seaMaskValid;
    }
    ss.uKeyShadowP.value.x = consumer && map && this.seaMaskValid ? 1 : 0;
    const p = this.pending;
    p.force ||= force; p.moved ||= moved; p.cadence = cadence;
    this.finalized = false;
    this.contacts.begin(q?.tier !== "low");
  }

  /**
   * E05: after every caster updated, before three renders the map (scene.onBeforeRender, once a frame): gate the
   * figure crowds for the zoom, ask the registry what the map holds, and request a render only when needed.
   */
  finalize(): void {
    const ctx = this.ctx;
    if (this.finalized || !ctx || !this.scene) return;
    this.finalized = true;
    const distance = ctx.rig.distance;
    this.casters.gateFigures(distance, this.scene);
    castFadeUniforms.uHbFigureFade.value = contactShare(distance, FIGURE_SHADOW_DIST);
    const view = this.view(ctx);
    const s = this.casters.check(this.scene, view, this.casterState), p = this.pending;
    const reason = p.force ? "tier" : p.moved ? "fit" : s.changed ? "casters" : s.live && p.cadence ? "live" : "";
    const sm = ctx.renderer.shadowMap;
    if (reason) {
      sm.needsUpdate = true; this.seaMaskDirty = true; this.sinceShadow = 0; this.framesSinceShadow = 0;
      this.unrendered = null;   // three draws it before the next update; until then needsUpdate holds the mask back
      this.casters.drawn(view);
      this.stats.renders++; this.stats.reason = reason; this.stats.byReason[reason]++;
    } else this.stats.holds++;
    this.stats.live = this.wasLive = s.live;
    p.force = p.moved = false;
    this.contacts.end(ctx.uniforms, this.key.shadow.intensity, this.casters.crowds, castFadeUniforms.uHbFigureFade.value, this.scene);
  }

  /** The canvas may have changed size: its height is read again on the next frame. */
  resize(): void { this.viewH = 0; }

  /** This frame's view of the casters: the camera, its CSS height, the map's sun and its light frustum (fitted). */
  private view(ctx: EngineContext): CasterView {
    const v = this.casterView, k = this.key;
    v.camera = ctx.camera;
    v.viewHeight = this.viewH ||= ctx.renderer.domElement.clientHeight || globalThis.innerHeight || 1;
    k.updateWorldMatrix(true, false);
    k.target.updateWorldMatrix(true, false);
    k.shadow.updateMatrices(k);
    v.frustum = k.shadow.getFrustum();
    return v;
  }

  /**
   * Fits the shadow camera to the view frustum's footprint within `maxDist` (m along each ray: the shadow distance);
   * returns true when the light frustum changed (the cached map is stale).
   */
  private fitShadow(camera: THREE.PerspectiveCamera, sunDir: THREE.Vector3, maxDist = camera.far * 0.9): boolean {
    // light basis (looking along -sunDir)
    const up = Math.abs(sunDir.y) > 0.98 ? UP_Z : UP_Y;
    this.lightView.lookAt(this.tmp.set(0, 0, 0), this.ndc.copy(sunDir).negate(), up);
    this.lightViewInv.copy(this.lightView).invert();

    // ground footprint of the view frustum at y = 0 and y = topY, each ray stopped at the shadow distance (an upward
    // or grazing ray no longer stretches the map to the far plane / the whole bounds)
    const b = this.bounds;
    let n = 0;
    for (let sy = -1; sy <= 1; sy++) {
      for (let sx = -1; sx <= 1; sx++) {
        if (sx === 0 && sy === 0) continue;
        this.ndc.set(sx, sy, 0.5).unproject(camera);
        this.ray.origin.copy(camera.position);
        this.ray.direction.copy(this.ndc).sub(camera.position).normalize();
        for (let hi = 0; hi < 2; hi++) {
          const h = hi === 0 ? 0 : this.topY;
          const d = this.ray.direction.y < -1e-4 ? (h - this.ray.origin.y) / this.ray.direction.y : maxDist;
          const p = this.pts[n++].copy(this.ray.direction).multiplyScalar(Math.min(Math.max(d, 0), maxDist)).add(this.ray.origin);
          p.x = THREE.MathUtils.clamp(p.x, b.x, b.z);
          p.z = THREE.MathUtils.clamp(p.z, b.y, b.w);
          p.y = h;
        }
      }
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const p = this.tmp.copy(this.pts[i]).applyMatrix4(this.lightViewInv);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    // quantise the extent (16 m steps) and snap the centre to whole texels. 02-L6 long-shadow texel guard: each axis
    // keeps its own extent, so a low sun (whose ground footprint is foreshortened along light-space y) spends the
    // map's rows on that short axis instead of on empty square margin: long shadows keep their edge, not stair-steps
    const step = 16;
    const half = Math.ceil(((maxX - minX) * 0.5 + 6) / step) * step;
    const halfY = Math.ceil(((maxY - minY) * 0.5 + 6) / step) * step;
    const texel = (2 * half) / this.mapSize, texelY = (2 * halfY) / this.mapSize;
    const ix = Math.round((minX + maxX) * 0.5 / texel), iy = Math.round((minY + maxY) * 0.5 / texelY);
    const cx = ix * texel, cy = iy * texelY;
    // E05: the map's first column / row as a global texel index, mod 4 (the handover dither's world anchor;
    // mapSize / 2 is a multiple of 4)
    castFadeUniforms.uHbCastPhase.value.set(((ix % 4) + 4) % 4, ((iy % 4) + 4) % 4);

    // depth range: the island box in light space
    let minZ = Infinity, maxZ = -Infinity;
    for (let c = 0; c < 8; c++) {
      const p = this.tmp.set(c & 1 ? b.z : b.x, c & 4 ? this.topY + 6 : -6, c & 2 ? b.w : b.y).applyMatrix4(this.lightViewInv);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    const centre = this.tmp.set(cx, cy, maxZ + 12).applyMatrix4(this.lightView);
    const k = this.key;
    k.position.copy(centre);
    k.target.position.copy(centre).sub(sunDir);
    const cam = k.shadow.camera;
    cam.left = -half; cam.right = half; cam.top = halfY; cam.bottom = -halfY;
    cam.near = 1; cam.far = maxZ - minZ + 28;
    cam.updateProjectionMatrix();
    this.shadowTexelWorld = Math.max(texel, texelY);
    k.shadow.normalBias = this.shadowTexelWorld * 1.15;
    k.target.updateMatrixWorld();
    const f = this.lastFit;
    const moved = f[0] !== half || f[1] !== cx || f[2] !== cy || Math.abs(f[3] - (maxZ - minZ)) > 1e-3 ||
      f[4] !== sunDir.x || f[5] !== sunDir.y || f[6] !== sunDir.z || f[7] !== halfY;
    f[0] = half; f[1] = cx; f[2] = cy; f[3] = maxZ - minZ; f[4] = sunDir.x; f[5] = sunDir.y; f[6] = sunDir.z; f[7] = halfY;
    return moved;
  }

  dispose(): void {
    this.detach();
    this.casters.dispose();
    this.contacts.dispose();
    this.key.shadow.dispose();
    this.seaMask.dispose();
    this.group.removeFromParent();
  }
}
