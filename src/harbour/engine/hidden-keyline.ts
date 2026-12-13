import * as THREE from "three";
import { woodblockGlobals } from "../world/shaders/woodblock";
import { segmentOccludedByBVH, type OcclusionBVH } from "./bvh";

/**
 * Render the tracked signal proxies alone into a depth mask. Comparing the
 * nearest surface at each pixel avoids drawing back faces through visible hulls.
 * The caller supplies a scene containing only the tracked objects, with white
 * for selected signals and black for hover, distress and lamp silhouettes.
 *
 * The destination is the woodblock press's scene-linear input buffer (pre-exposure, pre-softclip, pre-sRGB): the
 * pigments are linear and divided by uWbExposure, exactly like the composite's own keyline ink, so a dash prints as
 * Prussian ink #092032 or parchment gold #ffe7ab once WoodblockCompositePass applies the exposure.
 */
export class HiddenKeylinePass {
  private readonly mask = new THREE.WebGLRenderTarget(1, 1, {
    depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  readonly material = new THREE.ShaderMaterial({
    name: "hb_wb_hidden_keyline",
    glslVersion: THREE.GLSL3,
    depthTest: true, depthFunc: THREE.GreaterDepth, depthWrite: false, transparent: true,
    toneMapped: false,
    uniforms: {
      uDepth: { value: this.mask.depthTexture }, uSignal: { value: this.mask.texture },
      uInk: { value: new THREE.Color("#092032") }, uGold: { value: new THREE.Color("#ffe7ab") },
      uWbExposure: woodblockGlobals.uWbExposure,
    },
    vertexShader: `
      void main() { gl_Position = vec4(position.xy, 0., 1.); }
    `,
    fragmentShader: `
      precision highp float;
      uniform sampler2D uDepth, uSignal;
      uniform vec3 uInk, uGold;
      uniform float uWbExposure;
      out vec4 fragColor;
      float depthAt(ivec2 p) {
        return texelFetch(uDepth, clamp(p, ivec2(0), textureSize(uDepth, 0)-1), 0).r;
      }
      void main() {
        ivec2 p = ivec2(gl_FragCoord.xy);
        float z = depthAt(p);
        if (z >= 1.) discard;
        vec4 neighbours = vec4(depthAt(p+ivec2(2,0)), depthAt(p-ivec2(2,0)),
                               depthAt(p+ivec2(0,2)), depthAt(p-ivec2(0,2)));
        if (all(lessThan(neighbours, vec4(1.)))) discard;
        // Unequal slopes avoid a continuous stripe on either diagonal.
        float phase = mod(gl_FragCoord.x + 0.65 * gl_FragCoord.y, 10.);
        if (phase > 6.) discard;
        gl_FragDepth = z - 0.000001;
        vec3 col = mix(uInk, uGold, step(0.5, texelFetch(uSignal,p,0).r));
        // scene-linear destination: the composite multiplies by uWbExposure, the finish softclips
        fragColor = vec4(col / max(uWbExposure, 1e-3), 1.);
      }
    `,
  });
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
  private readonly size = new THREE.Vector2();

  constructor() {
    this.quad.frustumCulled = false;
    this.quad.raycast = () => {};
  }

  /** The fullscreen quad (for program preparation). */
  get surface(): THREE.Mesh { return this.quad; }

  /** Call with the opaque scene depth still bound, before transparent overlays. Free when nothing is tracked. */
  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, signals: THREE.Scene): void {
    if (!hasVisibleChild(signals)) return;
    const destination = renderer.getRenderTarget(), auto = renderer.autoClear;
    if (destination) this.size.set(destination.width, destination.height);
    else renderer.getDrawingBufferSize(this.size);
    this.mask.setSize(this.size.x, this.size.y);
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(this.mask);
      renderer.clear();
      renderer.render(signals, camera);
      renderer.setRenderTarget(destination);
      renderer.render(this.quad, camera);
    } finally {
      renderer.autoClear = auto;
      if (renderer.getRenderTarget() !== destination) renderer.setRenderTarget(destination);
    }
  }

  dispose(): void {
    this.quad.geometry.dispose();
    this.material.dispose();
    this.mask.dispose();
  }
}

function hasVisibleChild(scene: THREE.Object3D): boolean {
  const ch = scene.children;
  for (let i = 0; i < ch.length; i++) if (ch[i].visible) return true;
  return false;
}

// ------------------------------------------------------------------------------------------------ tracked proxies

/** What the tracker reads each frame (all optional: services may arrive late). */
export interface KeylineSources {
  camera: THREE.Camera;
  occlusion?: OcclusionBVH | null;
  pose?: { readonly count: number; readonly ids: readonly string[]; readonly position: ArrayLike<number>; readonly heading: ArrayLike<number> } | null;
  hull?: { readonly loa: Record<string, number>; readonly beam: Record<string, number>; readonly mastAboveDeck: Record<string, number> } | null;
  deckY?: number | undefined;
  boats?: readonly { readonly id: string; readonly hullClass: string; readonly state: string }[] | null;
  /** The Pharos fire (world), keylined in ink when a crag or the arch hides it. */
  lantern?: THREE.Vector3 | null;
  seaLevel?: number;
}

/** Ids the UI tracks this frame (written by the UI store; null when nothing is hovered / selected). */
export interface KeylineTargets { selected: string | null; hovered: string | null }

/** Distressed Shoals vessels keylined at once, at most (the rest are not hidden for long). */
export const KEYLINE_MAX_DISTRESS = 6;

/**
 * The pooled signal proxy scene for HiddenKeylinePass: a generous hull box plus a sail box per tracked ship and a
 * lamp box for the Pharos fire. White (gold dash) for the selected ship, black (ink dash) for hover, distress and the
 * lamp. Proxies are posed only for targets the occlusion BVH proves hidden from the camera, so with nothing occluded
 * the scene has no visible child and the pass costs nothing. No per-frame allocation.
 */
export class KeylineSignals {
  readonly scene = new THREE.Scene();
  private readonly box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  private readonly gold = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  private readonly ink = new THREE.MeshBasicMaterial({ color: 0x000000, toneMapped: false });
  private readonly pool: THREE.Mesh[] = [];
  private used = 0;

  constructor(readonly capacity = 2 * (2 + KEYLINE_MAX_DISTRESS) + 1) {
    for (let i = 0; i < capacity; i++) {
      const m = new THREE.Mesh(this.box, this.ink);
      m.visible = false;
      m.frustumCulled = false;
      m.raycast = () => {};
      m.matrixAutoUpdate = true;
      this.pool.push(m);
      this.scene.add(m);
    }
  }

  /** Proxies posed this frame. */
  get active(): number { return this.used; }

  /** Pose the proxies for this frame's hidden targets; returns how many proxies are live. */
  track(src: KeylineSources, targets: KeylineTargets): number {
    this.used = 0;
    const bvh = src.occlusion;
    if (bvh) {
      const pose = src.pose, hull = src.hull;
      if (pose && hull) {
        if (targets.selected) this.ship(src, targets.selected, true);
        if (targets.hovered && targets.hovered !== targets.selected) this.ship(src, targets.hovered, false);
        const boats = src.boats;
        if (boats) {
          // bounded: at most twice the keyline budget is ray-tested per frame, however deep the depeg
          let n = 0, tested = 0;
          for (let i = 0; i < boats.length && n < KEYLINE_MAX_DISTRESS && tested < 2 * KEYLINE_MAX_DISTRESS; i++) {
            const b = boats[i];
            if (b.state !== "shoals" || b.id === targets.selected || b.id === targets.hovered) continue;
            tested++;
            if (this.ship(src, b.id, false, b.hullClass, 280)) n++;
          }
        }
      }
      const l = src.lantern;
      if (l && this.hidden(src, l.x, l.y, l.z, l.x, l.y + 4, l.z)) this.place(l.x, l.y - 4, l.z, 0, 9, 10, 9, false);
    }
    for (let i = this.used; i < this.pool.length; i++) this.pool[i].visible = false;
    return this.used;
  }

  private ship(src: KeylineSources, id: string, gold: boolean, hullClass?: string, maxDist = Infinity): boolean {
    const pose = src.pose!, hull = src.hull!;
    const i = pose.ids.indexOf(id);
    if (i < 0 || i >= pose.count) return false;
    let cls = hullClass;
    if (!cls && src.boats) for (let k = 0; k < src.boats.length; k++) if (src.boats[k].id === id) { cls = src.boats[k].hullClass; break; }
    const loa = (cls && hull.loa[cls]) || 24, beam = (cls && hull.beam[cls]) || loa * 0.28, mast = (cls && hull.mastAboveDeck[cls]) || loa * 0.6;
    const sea = src.seaLevel ?? 0, deck = src.deckY ?? 1.2;
    const x = pose.position[i * 3], z = pose.position[i * 3 + 2], h = pose.heading[i];
    if (maxDist < Infinity && Math.hypot(x - src.camera.position.x, z - src.camera.position.z) > maxDist) return false;
    const top = sea + deck + mast;
    if (!this.hidden(src, x, sea + deck, z, x, top * 0.9, z)) return false;
    if (this.used + 2 > this.pool.length) return false;
    // generous proxies: their silhouette sits outside the real hull, so a visible ship never dashes its own planking;
    // the hull box stands clear of the swell, or its underwater edge would dash through open water
    this.place(x, sea + 0.4, z, h, beam * 1.2, deck + 1.4, loa * 1.08, gold);
    this.place(x, sea + deck, z, h, Math.max(beam * 1.7, loa * 0.22), mast * 0.95, loa * 0.62, gold);
    return true;
  }

  /** Hidden when either the deck point or the high point is behind solid ground from the camera. */
  private hidden(src: KeylineSources, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const bvh = src.occlusion!, c = src.camera.position;
    return segmentOccludedByBVH(bvh, c.x, c.y, c.z, ax, ay, az, 1.5) || segmentOccludedByBVH(bvh, c.x, c.y, c.z, bx, by, bz, 1.5);
  }

  private place(x: number, y: number, z: number, heading: number, sx: number, sy: number, sz: number, gold: boolean): void {
    if (this.used >= this.pool.length) return;
    const m = this.pool[this.used++];
    m.position.set(x, y, z);
    m.rotation.set(0, heading, 0);
    m.scale.set(Math.max(0.5, sx), Math.max(0.5, sy), Math.max(0.5, sz));
    m.material = gold ? this.gold : this.ink;
    m.visible = true;
  }

  dispose(): void {
    this.box.dispose();
    this.gold.dispose();
    this.ink.dispose();
    this.scene.clear();
  }
}
