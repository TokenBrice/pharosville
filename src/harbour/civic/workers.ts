import * as THREE from "three";
import type { HarbourMaterials } from "../world/materials";
import { ball, box, buildGeometry, chainedKitMaterial, newPartMesh, posedDepthMaterial, prism } from "../life/figure-kit";
import { patch } from "../engine/shader-patch";
import { NIGHT_LUMINANCE_LADDER } from "../world/woodblock-palette";
import { WB_SNOW, woodblockGlobals } from "../world/shaders/woodblock";

/**
 * Workers — mint hands, shipwrights and the Acropolis staffage: tiny Alexandrian figures (Nagasaki-e covenant: the
 * noun stays Mediterranean) in a kinari chiton, a himation draped over the left shoulder in one mineral pigment, a
 * wide-brimmed petasos, and — for half of them — a small brass lanterna hanging from the left hand that warms with
 * the town's lamps at dusk (vertex-masked emissive held on the Law 4 housing rung, 0.21 B: it never reaches the bloom). One
 * instanced draw, one program. The CPU places each (instance matrix); the vertex shader poses them: a walking gait,
 * or a hammer swung in a rhythm (shipwrights at a hull, minters at a bench). Their number and tempo carry the
 * yard's / the mint's activity; the staffage (staffageStations) only gives the quarter its scale.
 */

const P_LEG_L = 0, P_LEG_R = 1, P_BODY = 2, P_ARM_L = 3, P_ARM_R = 4, P_HEAD = 5, P_HAT = 6, P_TOOL = 7, P_LAMP = 8;
/** The himation: poses with the torso (every body test reads it as 2) but alone takes the figure's pigment. */
const P_DRAPE = 2.25;
const HIP = 0.86, SHOULDER = 1.38, LEG_X = 0.095, ARM_X = 0.27;

/** Fixed figure pigments (sRGB, every hex in this file passes the scarlet and warm-hue guards: civic.test.ts). */
const SKIN = "#D8BC9C", CHITON = "#EFE5CF", PETASOS = "#B49A72", BRASS = "#B08D57";
/** The himation pigments: kinari, indigo, sage, ochre, slate-blue, muted terracotta-ochre (all pass the warm-hue guard). */
export const COATS = ["#EFE5CF", "#274159", "#7E8F76", "#C9B79A", "#5F788C", "#8C5A3C"] as const;
/** The lanterna's warm lamp hex (the harbour's contract lamp amber) and its night rung (Law 4: the lantern housing, × B). */
export const LANTERNA_HEX = "#ffe7ab";
export const LANTERNA_RUNG = NIGHT_LUMINANCE_LADDER.lanternHousing;
/** Linear #ffe7ab and its luminance (the emissive is normalised by it, so the glass lands ON the rung). */
const AMBER = [1.0, 0.7991, 0.4072] as const;
const LUMA = [0.2126, 0.7152, 0.0722] as const;
const AMBER_Y = AMBER[0] * LUMA[0] + AMBER[1] * LUMA[1] + AMBER[2] * LUMA[2];
/** Finished display-linear Y ceiling: the rung × B (uWkLadder) less the post-FXAA washi grain's headroom (WB_SNOW.washi). */
const CEIL = `(${LANTERNA_RUNG.toFixed(2)} * uWkLadder - ${WB_SNOW.washi.toFixed(3)})`;

function workerGeometry(): THREE.BufferGeometry {
  const m = newPartMesh();
  for (const [s, part] of [[-1, P_LEG_L], [1, P_LEG_R]] as const) {
    const x = s * LEG_X;
    box(m, x - 0.06, 0.1, -0.06, x + 0.06, HIP + 0.02, 0.06, SKIN, part);
    box(m, x - 0.07, 0, -0.085, x + 0.07, 0.11, 0.13, "#3A2E26", part);
  }
  // the chiton, knee length; the himation wrapped about the hips and thrown over the left shoulder
  prism(m, 0, 0, 0.5, 1.44, 0.25, 0.2, 6, CHITON, P_BODY, 0.8);
  box(m, -0.23, 1.34, -0.12, 0.23, 1.45, 0.12, CHITON, P_BODY);
  prism(m, 0, 0, 0.6, 1.06, 0.275, 0.255, 6, "#FFFFFF", P_DRAPE, 0.82);
  box(m, -0.26, 0.98, -0.16, -0.05, 1.48, 0.16, "#FFFFFF", P_DRAPE);
  for (const [s, part] of [[-1, P_ARM_L], [1, P_ARM_R]] as const) {
    const x = s * ARM_X;
    box(m, x - 0.05, 0.86, -0.05, x + 0.05, SHOULDER + 0.04, 0.05, SKIN, part);
  }
  ball(m, 0, 1.6, 0, 0.145, SKIN, P_HEAD, 1.08);
  // the petasos: a flat wide brim and a low domed crown (never a conical kasa)
  prism(m, 0, 0, 1.705, 1.73, 0.3, 0.29, 8, PETASOS, P_HAT);
  prism(m, 0, 0, 1.72, 1.84, 0.135, 0.06, 7, PETASOS, P_HAT);
  // the mallet in the right hand (hangs at rest, swung by the arm)
  box(m, ARM_X - 0.02, 0.62, -0.02, ARM_X + 0.02, 0.92, 0.02, "#7A5A3A", P_TOOL);
  box(m, ARM_X - 0.07, 0.58, -0.05, ARM_X + 0.07, 0.66, 0.05, "#4A4A4E", P_TOOL);
  // the lanterna, hanging by its bail from the left hand, held just clear of the himation's hem
  box(m, -0.35, 0.75, -0.01, -0.31, 0.88, 0.01, BRASS, P_LAMP);
  prism(m, -0.34, 0, 0.6, 0.76, 0.06, 0.03, 6, BRASS, P_LAMP);
  return buildGeometry(m);
}

const HEAD = /* glsl */ `
attribute float aPart;
attribute vec3 aTint;
attribute vec4 aAnim;          // x phase (≥ 0.5 carries a lanterna), y gait 0..1, z hammer 0..1, w tempo (strikes / s)
uniform float uWorkT;
vec3 wkRotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c); }
vec3 wkPose(vec3 p, float dir) {
  // the empty-handed half: the lanterna folds to a point (zero-area, never rasterised)
  if (aPart > 7.5 && aAnim.x < 0.5 && dir < 0.5) return vec3(0.0);
  float gait = aAnim.y, ham = aAnim.z;
  float ph = uWorkT * 5.4 + aAnim.x * 6.2831;
  float sw = sin(ph);
  // hammer: a quick strike, then a slow lift (sawtooth eased), offset per worker
  float hp = fract(uWorkT * aAnim.w + aAnim.x);
  float lift = hp < 0.78 ? smoothstep(0.0, 0.78, hp) : 1.0 - smoothstep(0.78, 0.9, hp);
  float stoop = ham * (0.18 + 0.06 * lift);
  vec3 piv;
  if (aPart < 1.5) {
    float s = aPart < 0.5 ? 1.0 : -1.0;
    piv = vec3(0.0, ${HIP.toFixed(2)}, 0.0) * (1.0 - dir);
    p = piv + wkRotX(p - piv, -0.5 * gait * sw * s - ham * 0.12 * s);
  } else if (aPart > 2.5 && aPart < 4.5 || aPart > 6.5) {
    bool right = aPart > 3.5 && aPart < 7.5;
    float a = 0.42 * gait * sw * (right ? -1.0 : 1.0);
    if (right) a = mix(a, -0.4 - 2.3 * lift, ham);           // the hammer arm: raised high, brought down
    else a = mix(a, -0.65, ham);                              // the other hand steadies the work
    piv = vec3(right ? ${ARM_X.toFixed(2)} : -${ARM_X.toFixed(2)}, ${SHOULDER.toFixed(2)}, 0.0) * (1.0 - dir);
    p = piv + wkRotX(p - piv, a);
  }
  // a stoop over the work: the upper body leans forward about the hips
  if (aPart > 1.5) { piv = vec3(0.0, ${HIP.toFixed(2)}, 0.0) * (1.0 - dir); p = piv + wkRotX(p - piv, stoop); }
  if (dir < 0.5) p.y += gait * 0.03 * (0.5 - 0.5 * cos(2.0 * ph));
  return p;
}`;

const POSE = /* glsl */ `transformed = wkPose(transformed, 0.0);`;
const NORMAL = /* glsl */ `objectNormal = normalize(wkPose(objectNormal, 1.0));`;
const COLOR = /* glsl */ `
  #ifdef USE_COLOR
  if (abs(aPart - 2.25) < 0.1) vColor.rgb *= aTint;
  #endif
  vWkLamp = step(7.5, aPart);`;
const FRAG_HEAD = /* glsl */ `uniform float uWkLamp, uWkExposure, uWkLadder;\nvarying float vWkLamp;`;
/**
 * The glass at full glow: linear #ffe7ab whose exposed (display) luminance is exactly the ceiling, so the brightest
 * lanterna sits ON the housing rung. Scene-linear: divided by the press exposure the composite multiplies back.
 */
export const EMISSIVE = /* glsl */ `totalEmissiveRadiance += vec3(${AMBER.map((v) => v.toFixed(4)).join(", ")}) * (uWkLamp * vWkLamp * ${CEIL} / (${AMBER_Y.toFixed(4)} * max(uWkExposure, 1e-3)));`;
/**
 * Law 4, the last word on a lanterna (after the ambient and direct light, the lantern pools, the haze and the storm
 * grade, just before the opaque write): its finished display Y is scaled, hue kept, under the ceiling. Weighted by the
 * lamp (uWkLamp) like the woodblock glass: by day (uWkLamp = 0) the brass is untouched; by night it never passes it.
 */
export const LANTERNA_CAP = /* glsl */ `
  float wkY = dot(outgoingLight, vec3(${LUMA.join(", ")})) * max(uWkExposure, 1e-3);
  outgoingLight *= mix(1.0, min(1.0, ${CEIL} / max(wkY, 1e-4)), uWkLamp * step(0.5, vWkLamp));`;

export interface WorkerSlot {
  /** World position of the feet and heading (layout convention: facing along (sin h, cos h)). */
  x: number; y: number; z: number; h: number;
  /** 0 standing … 1 walking. */
  gait: number;
  /** 0 … 1 hammering. */
  hammer: number;
  /** Strikes per second. */
  tempo: number;
  visible: boolean;
}

export class Workers {
  readonly mesh: THREE.InstancedMesh;
  readonly slots: WorkerSlot[];
  private readonly anim: THREE.InstancedBufferAttribute;
  private readonly u = { uWorkT: { value: 0 }, uWkLamp: { value: 0 }, uWkExposure: woodblockGlobals.uWbExposure, uWkLadder: woodblockGlobals.uWbLadderRef };
  private t = 0;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3(1, 1, 1);
  private readonly zero = new THREE.Matrix4().makeScale(0, 0, 0);
  /** Last visible local placements, independent of the shader's live hammer/walk clock. */
  private readonly placements: Float64Array;
  private readonly visible: Uint8Array;

  constructor(mats: HarbourMaterials, count: number, seed = 3) {
    const g = workerGeometry();
    const tint = new Float32Array(count * 3), anim = new Float32Array(count * 4);
    let a = seed >>> 0;
    const r = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      c.set(COATS[Math.floor(r() * COATS.length)]);
      tint.set([c.r, c.g, c.b], i * 3);
      anim.set([r(), 0, 0, 1], i * 4);
    }
    g.setAttribute("aTint", new THREE.InstancedBufferAttribute(tint, 3));
    this.anim = new THREE.InstancedBufferAttribute(anim, 4);
    this.anim.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("aAnim", this.anim);
    const hooks = { vertexHead: HEAD, vertexPose: POSE, uniforms: this.u };
    const lit = { ...hooks, vertexHead: `${HEAD}\nvarying float vWkLamp;`, normalPose: NORMAL, colorPose: COLOR, fragmentHead: FRAG_HEAD, emissive: EMISSIVE };
    const mat = chainedKitMaterial(mats, "civic_worker", lit), chained = mat.onBeforeCompile.bind(mat);
    // the lanterna's night cap, in this same program (no new define, no new program): the chained kit's last word
    mat.onBeforeCompile = (shader, renderer) => {
      chained(shader, renderer);
      shader.fragmentShader = patch(shader.fragmentShader, "#include <opaque_fragment>", `${LANTERNA_CAP}\n  #include <opaque_fragment>`, { id: "civic.worker.lanterna-cap" });
    };
    this.mesh = new THREE.InstancedMesh(g, mat, count);
    this.mesh.customDepthMaterial = posedDepthMaterial("civic_worker", hooks);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.name = "civic-workers";
    this.slots = Array.from({ length: count }, () => ({ x: 0, y: 0, z: 0, h: 0, gait: 0, hammer: 0, tempo: 1, visible: false }));
    this.placements = new Float64Array(count * 4);
    this.visible = new Uint8Array(count);
    for (let i = 0; i < count; i++) this.mesh.setMatrixAt(i, this.zero);
  }

  /**
   * Push the slots to the GPU; `moving` false (reduced motion) holds every gait and hammer still. `lamp` 0…1 is how
   * lit the lanternae are (the town's window glow: dark by day).
   */
  update(dt: number, moving: boolean, lamp = 0): void {
    if (moving) this.t += dt;
    this.u.uWorkT.value = this.t;
    this.u.uWkLamp.value = lamp;
    const A = this.anim.array as Float32Array, P = this.placements;
    let matricesChanged = false, animChanged = false;
    for (let i = 0; i < this.slots.length; i++) {
      const w = this.slots[i], at = i * 4;
      if (!w.visible) {
        if (this.visible[i]) {
          this.mesh.setMatrixAt(i, this.zero);
          this.visible[i] = 0;
          matricesChanged = true;
        }
        continue;
      }
      if (!this.visible[i] || P[at] !== w.x || P[at + 1] !== w.y || P[at + 2] !== w.z || P[at + 3] !== w.h) {
        this.q.setFromAxisAngle(this.up, w.h);
        this.m4.compose(this.p.set(w.x, w.y, w.z), this.q, this.s);
        this.mesh.setMatrixAt(i, this.m4);
        P[at] = w.x; P[at + 1] = w.y; P[at + 2] = w.z; P[at + 3] = w.h;
        this.visible[i] = 1;
        matricesChanged = true;
      }
      const gait = Math.fround(w.gait), hammer = Math.fround(w.hammer), tempo = Math.fround(w.tempo);
      if (A[at + 1] !== gait || A[at + 2] !== hammer || A[at + 3] !== tempo) {
        A[at + 1] = gait; A[at + 2] = hammer; A[at + 3] = tempo;
        animChanged = true;
      }
    }
    if (matricesChanged) this.mesh.instanceMatrix.needsUpdate = true;
    if (animChanged) this.anim.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.customDepthMaterial?.dispose();
  }
}

// ------------------------------------------------------------------ staffage (D8=A: the Stroll Garden stays solitary)

/** Visible staffage per quality tier (W3-01: 16/10/4 halved). Low keeps the first 2 stations, Medium the first 5. */
export const STAFFAGE_CAP = { high: 8, medium: 5, low: 2 } as const;
export const STAFFAGE = STAFFAGE_CAP.high;

/**
 * Staffage stations on the Civic Acropolis, in priority order: [kind, x, z, turn] offsets from each building's entrance
 * in its plot frame (+z out of the door); `turn` swings the figure off the outward (seaward) view. A still tableau —
 * pairs in talk, sea-gazers at the doors — so the quarter gains scale and no motion channel (M10). Never the Stroll
 * Garden: only these four civic kinds ever host a figure.
 */
const SPOT_KINDS = ["customs", "registry", "harbourmaster", "chartroom"];
/**
 * Each kind's tread under its stations, metres off the entrance anchor (the door sill): the Customs and Registry
 * forecourts lie a step below their sills, the Chartroom's a hair below, the Harbourmaster's raised stoop at its sill.
 * Measured on the shipped east cell + civic meshes; civic.test.ts re-casts both soles of every station (≤ 0.02 m).
 */
const TREAD = [-0.4175, -0.422, 0, -0.012];
const SPOTS = [
  [0, -0.9, 1.6, 0.9], [1, 0.6, 1.4, 0], [2, 0.4, 1.4, 0], [0, 0.9, 1.6, -0.9],
  [3, 0, 1.4, 0], [1, -0.8, 1.6, 0.8], [0, 3.6, 1.8, -0.3], [2, -1.4, 1.6, 0.9],
] as const;

/** World staffage stations (x, y, z, heading) from the layout's civic plots and the manifest's entrance anchors. */
export function staffageStations(
  plots: ReadonlyArray<{ kind: string; position: readonly number[]; rotationY: number }>,
  kinds: Readonly<Record<string, { anchors?: Record<string, unknown> } | undefined>>,
): Array<[number, number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  for (const [k, ox, oz, turn] of SPOTS) {
    const kind = SPOT_KINDS[k], p = plots.find((q) => q.kind === kind), e = kinds[kind]?.anchors?.entrance as number[] | undefined;
    if (!p || !Array.isArray(e)) continue;
    const c = Math.cos(p.rotationY), s = Math.sin(p.rotationY), x = e[0] + ox, z = e[2] + oz;
    out.push([p.position[0] + x * c + z * s, p.position[1] + e[1] + TREAD[k], p.position[2] - x * s + z * c, p.rotationY + turn]);
  }
  return out;
}

/** Show the first `cap` stations (standing, still: nothing to freeze under reduced motion) and hide the rest. */
export function fillStaffage(out: WorkerSlot[], stations: ReadonlyArray<readonly number[]>, cap: number): void {
  out.forEach((w, i) => {
    const st = stations[i];
    w.visible = !!st && i < cap;
    if (st) { w.x = st[0]; w.y = st[1]; w.z = st[2]; w.h = st[3]; w.gait = w.hammer = 0; w.tempo = 1; }
  });
}

/**
 * THE INHABITED OUTER QUAYS (P2-B): the same instanced figures on the seven outer-port monument plazas, standing on the
 * paved rim beside the corner lanterns (port-monuments.ts OUTER_LANTERNS), front corners first. How many stand at a
 * port is its berthed boats (docked or moored at that chain's pier), capped per port: 0 when the port is empty or the
 * fleet is unavailable / not current. Still figures (no motion channel): nothing to freeze under reduced motion.
 */
export const QUAY_PER_PORT = 4;
export const QUAY_CAP: Record<"high" | "medium" | "low", number> = { high: 4, medium: 3, low: 2 };
/** Rim offsets of a figure from the plaza's half-footprint (x out along the rim edge, z back from the corner). */
const QUAY_RIM_OUT = 0.45, QUAY_RIM_BACK = 1.2;

export interface QuayPort { chain: string; stations: Array<[number, number, number, number]> }

/** Each outer port's stations (world x, y, z, heading), front corners first, facing out over the water. */
export function outerQuayStations(anchors: ReadonlyArray<{ chain: string; position: readonly number[]; yawRad: number; footprint: readonly number[] }>): QuayPort[] {
  return anchors.map((a) => {
    const c = Math.cos(a.yawRad), s = Math.sin(a.yawRad), [px, py, pz] = a.position;
    const hx = a.footprint[0] / 2 + QUAY_RIM_OUT, hz = a.footprint[1] / 2 - QUAY_RIM_BACK;
    const stations: Array<[number, number, number, number]> = [];
    for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      const lx = sx * hx, lz = sz * hz;
      // three.js Y rotation (as the lanterns): x' = x·cos + z·sin, z' = −x·sin + z·cos; facing out past its corner
      stations.push([px + lx * c + lz * s, py, pz - lx * s + lz * c, a.yawRad + sx * Math.PI * 0.5 - sx * sz * 0.35]);
    }
    return { chain: a.chain, stations };
  });
}

/**
 * Boats berthed (docked or moored, phases 0 and 4) per chain, from the sim's pose and its slots' piers. `pierChain`:
 * pier id → chain name. Writes into `out` (cleared first).
 */
export function berthedByChain(
  pose: { count: number; phase: ArrayLike<number> } | null | undefined,
  slotOf: (i: number) => { where: string } | null,
  pierChain: ReadonlyMap<string, string>,
  out: Map<string, number> = new Map(),
): Map<string, number> {
  out.clear();
  if (!pose) return out;
  for (let i = 0; i < pose.count; i++) {
    const ph = pose.phase[i];
    if (ph !== 0 && ph !== 4) continue;
    const chain = pierChain.get(slotOf(i)?.where ?? "");
    if (chain) out.set(chain, (out.get(chain) ?? 0) + 1);
  }
  return out;
}

/** Fill the quay slots: per port, min(berthed, cap) figures at its stations; the rest hidden. */
export function fillQuays(out: WorkerSlot[], ports: readonly QuayPort[], berthed: ReadonlyMap<string, number> | null, cap: number): void {
  let k = 0;
  for (const port of ports) {
    const n = Math.min(berthed?.get(port.chain) ?? 0, cap, QUAY_PER_PORT, port.stations.length);
    for (let j = 0; j < QUAY_PER_PORT && k < out.length; j++, k++) {
      const w = out[k], st = port.stations[j];
      w.visible = j < n && !!st;
      if (st) { w.x = st[0]; w.y = st[1]; w.z = st[2]; w.h = st[3]; w.gait = w.hammer = 0; w.tempo = 1; }
    }
  }
  for (; k < out.length; k++) out[k].visible = false;
}
