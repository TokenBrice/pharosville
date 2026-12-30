import * as THREE from "three";
import type { HarbourMaterials } from "../world/materials";
import { buildGeometry, chainedKitMaterial, newPartMesh, prism } from "./figure-kit";
import { rng } from "./rng";

/**
 * GULLS — declared decorative: the archipelago's small cast of birds (BIRD_ROLES), the whole sky's one bird budget.
 * Soft flaps posed in the vertex shader (inner and outer wing panels, the outer lagging), wings folded when standing.
 * One instanced draw. Nothing here carries data.
 *
 * The birds are drawn a little larger than life so they read as birds at harbour zoom, the same licence the key art
 * took.
 */
const P_BODY = 0, P_WING_IN_L = 1, P_WING_OUT_L = 2, P_WING_IN_R = 3, P_WING_OUT_R = 4;
/** aKind per instance: the one draw carries every bird (the shader tints them by kind; 0 = gull-white). */
const K_EGRET = 2, K_GOOSE = 3, K_KITE = 4;
const SPAN_IN = 0.55, SPAN_OUT = 1.2;

/**
 * P3-02 the archipelago's cast (W3-01 M10: at most 6 birds out at once): each slot of this one draw plays a role, told
 * apart only by the kit's kind tint, scale, wing beat and wheel (0 new GLBs, 0 new programs):
 *   chidori  shore plovers skimming low and brisk in a zigzag over the Koi Lagoon and the Shoals (small, gull-white)
 *   sagi     a white egret wading at the lagoon's edge, now and then a slow regal glide high over the garden
 *   tobi     a black kite soaring a lazy thermal high beside the Pharos (sumi, broad, hardly a beat)
 *   kari     wild geese: a quiet V-pair crossing on autumn / winter passage (ash, long-necked), hidden otherwise
 * Reduced motion: the egret stands, the kite holds still, the plovers and geese are hidden. At night the kite and the
 * plovers roost (hidden) and the egret stands.
 */
export type BirdRole = "chidori" | "sagi" | "tobi" | "kari";
/** One slot of the cast: its role and where it lives (plover wheel, egret's stand, kite's thermal, geese mid-crossing). */
export interface BirdSlot { readonly role: BirdRole; readonly at: THREE.Vector3 }
/** Per role: kind tint, scale, body stretch, wing-beat rate, glide flap and burst, wheel speed (m/s). */
export const BIRD_ROLES: Readonly<Record<BirdRole, { kind: number; scale: number; long: number; rate: number; flap: number; burst: number; v: number }>> = {
  chidori: { kind: 0, scale: 0.62, long: 1, rate: 15, flap: 0.42, burst: 0.25, v: 9.5 },
  sagi: { kind: K_EGRET, scale: 1.55, long: 1.35, rate: 3.2, flap: 0.12, burst: 0.4, v: 5 },
  tobi: { kind: K_KITE, scale: 2.1, long: 1, rate: 2.6, flap: 0.03, burst: 0.12, v: 6.5 },
  kari: { kind: K_GOOSE, scale: 1.6, long: 1.5, rate: 4.6, flap: 0.36, burst: 0, v: 11 },
};
/** The geese's crossing: ground speed (m/s), metres from mid-crossing they are drawn, the pair's spacing back / aside. */
const KARI_HALF = 420, KARI_BACK = 6, KARI_SIDE = 5;

const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

function gullGeometry(): THREE.BufferGeometry {
  const m = newPartMesh();
  // body: a slim spindle along +z (head forward), tail wedge behind
  prism(m, 0, 0, -0.22, 0.22, 0.13, 0.13, 6, "#F2EFE8", P_BODY, 1);
  // turn the prism's y axis onto z (a rotation about x, so the winding survives): the body lies along the flight line
  for (let i = 0; i < m.pos.length; i += 3) {
    const y = m.pos[i + 1], z = m.pos[i + 2];
    m.pos[i + 1] = -z * 0.8; m.pos[i + 2] = y * 1.9;
    const ny = m.nor[i + 1], nz = m.nor[i + 2];
    m.nor[i + 1] = -nz; m.nor[i + 2] = ny;
  }
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const col = (h: string) => new THREE.Color(h);
  const push = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, hex: string, part: number) => {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    if (n.y < 0) { n.negate(); [b, c] = [c, b]; }
    const cc = col(hex);
    for (const v of [a, b, c]) { m.pos.push(v.x, v.y, v.z); m.nor.push(n.x, n.y, n.z); m.col.push(cc.r, cc.g, cc.b); m.part.push(part); }
  };
  // head + beak
  push(V(-0.07, 0.04, 0.4), V(0.07, 0.04, 0.4), V(0, 0.02, 0.56), "#F7F4ED", P_BODY);
  push(V(-0.02, 0.02, 0.55), V(0.02, 0.02, 0.55), V(0, 0.0, 0.66), "#E0B23A", P_BODY);
  // tail
  push(V(-0.1, 0.03, -0.38), V(0.1, 0.03, -0.38), V(0, 0.05, -0.62), "#ECE8E0", P_BODY);
  for (const s of [-1, 1]) {
    const inner = s < 0 ? P_WING_IN_L : P_WING_IN_R, outer = s < 0 ? P_WING_OUT_L : P_WING_OUT_R;
    // inner panel: root chord 0.42 → elbow chord 0.36, light grey mantle
    const r0 = V(s * 0.08, 0.06, 0.2), r1 = V(s * 0.08, 0.06, -0.22), e0 = V(s * SPAN_IN, 0.06, 0.16), e1 = V(s * SPAN_IN, 0.06, -0.2);
    push(r0, r1, e1, "#B9C0C6", inner); push(r0, e1, e0, "#B9C0C6", inner);
    // outer panel tapering to a dark tip
    const t0 = V(s * (SPAN_IN + SPAN_OUT * 0.62), 0.06, 0.06), t1 = V(s * (SPAN_IN + SPAN_OUT * 0.55), 0.06, -0.2), tip = V(s * (SPAN_IN + SPAN_OUT), 0.06, -0.12);
    push(e0, e1, t1, "#AEB6BD", outer); push(e0, t1, t0, "#AEB6BD", outer);
    push(t0, t1, tip, "#2E3237", outer);
  }
  // single-sided wings would vanish from below: duplicate wing triangles with flipped winding
  const n0 = m.pos.length / 3;
  for (let v = 0; v < n0; v += 3) {
    if (m.part[v] === P_BODY) continue;
    for (const k of [0, 2, 1]) {
      const i = (v + k) * 3;
      m.pos.push(m.pos[i], m.pos[i + 1] - 0.005, m.pos[i + 2]); m.nor.push(-m.nor[i], -m.nor[i + 1], -m.nor[i + 2]);
      m.col.push(m.col[i] * 0.85, m.col[i + 1] * 0.85, m.col[i + 2] * 0.85); m.part.push(m.part[v + k]);
    }
  }
  return buildGeometry(m);
}

const VERTEX_HEAD = /* glsl */ `
attribute float aPart;
attribute vec4 aWing;   // x flap amplitude, y phase, z fold 0..1, w flap rate
attribute float aKind;  // the role's tint: 0 plover, 2 egret, 3 goose, 4 kite
uniform float uLifeT;
vec3 gRotZ(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z); }
vec3 gullPose(vec3 p, float dir) {
  float part = aPart;
  if (part < 0.5) return p;
  float s = (part < 2.5) ? -1.0 : 1.0;
  bool outer = part > 1.5 && part < 2.5 || part > 3.5;
  float ph = uLifeT * aWing.w + aWing.y;
  float flap = aWing.x * sin(ph);
  float fold = aWing.z;
  // inner panel rotates about the body axis; the outer one about the elbow, lagging and adding a little
  float a1 = s * (flap + 0.12 - fold * 0.1);
  float a2 = s * (aWing.x * 0.7 * sin(ph - 0.9) - 0.05);
  // folded: the span collapses along the body (wings tucked to the flanks)
  vec3 q = p;
  if (fold > 0.0) {
    float t = abs(q.x);
    q.x = mix(q.x, s * (0.12 + 0.02 * t), fold);
    q.z = mix(q.z, q.z - t * 0.42, fold);
    q.y = mix(q.y, q.y + 0.05, fold);
  }
  vec3 elbow = vec3(s * ${SPAN_IN.toFixed(2)}, 0.06, 0.0) * (1.0 - dir);
  if (outer) q = elbow + gRotZ(q - elbow, a2 * (1.0 - fold));
  vec3 root = vec3(s * 0.08, 0.06, 0.0) * (1.0 - dir);
  q = root + gRotZ(q - root, a1 * (1.0 - fold));
  return q;
}
`;

type Mode = "circle" | "transit" | "perch";

interface Bird {
  mode: Mode;
  t: number;          // seconds left in this mode
  // circle
  cx: number; cz: number; cy: number; r: number; ang: number; dir: number;
  // transit (quadratic bezier p0 → c → p1)
  p0: THREE.Vector3; c: THREE.Vector3; p1: THREE.Vector3; dur: number; u: number; next: Mode;
  pos: THREE.Vector3; prev: THREE.Vector3;
  yaw: number; roll: number; pitch: number;
  flap: number; fold: number; rate: number; phase: number;
  r01: () => number;
  visible: boolean;
  /** P3-02: the cast role, where it lives, its rank among the geese and its eased presence 0..1 */
  role: BirdRole; home: THREE.Vector3; rank: number; show: number;
}

export class Gulls {
  readonly mesh: THREE.InstancedMesh;
  private readonly birds: Bird[] = [];
  /** P3-02 seconds into the geese's crossing (-1 = none) and their heading (rad) */
  private geeseT = -1;
  private geeseH = 0;
  private readonly wing: THREE.InstancedBufferAttribute;
  readonly uniforms = { uLifeT: { value: 0 } };
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly s = new THREE.Vector3();

  /** @param cast one instance per slot, in priority order: the cast's length is the most birds ever drawn at once */
  constructor(cast: readonly BirdSlot[], mats: HarbourMaterials, seed = 31) {
    const n = cast.length;
    const geo = gullGeometry();
    this.wing = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    this.wing.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aWing", this.wing);
    let geese = 0;
    cast.forEach(({ role, at }, i) => {
      const gr = rng(seed * 733 + i * 97);
      const g: Bird = {
        mode: "circle", t: 0, cx: 0, cz: 0, cy: 0, r: 0, ang: gr() * Math.PI * 2, dir: gr() < 0.5 ? -1 : 1,
        p0: new THREE.Vector3(), c: new THREE.Vector3(), p1: new THREE.Vector3(), dur: 1, u: 0, next: "circle",
        pos: new THREE.Vector3(), prev: new THREE.Vector3(), yaw: 0, roll: 0, pitch: 0,
        flap: 0, fold: 0, rate: BIRD_ROLES[role].rate * (0.92 + gr() * 0.16), phase: gr() * 6.28, r01: gr, visible: true,
        role, home: at.clone(), rank: role === "kari" ? geese++ : 0, show: role === "kari" ? 0 : 1,
      };
      // the egret starts wading at its stand; the geese wait for their passage; the rest start on the wing
      if (role === "sagi") { g.mode = "perch"; g.t = 20 + gr() * 60; g.pos.copy(g.home); g.fold = 1; }
      else if (role === "kari") g.pos.copy(g.home);
      else { this.startCircle(g); g.pos.set(g.cx + Math.cos(g.ang) * g.r, g.cy, g.cz + Math.sin(g.ang) * g.r); }
      g.prev.copy(g.pos);
      this.birds.push(g);
    });
    geo.setAttribute("aKind", new THREE.InstancedBufferAttribute(new Float32Array(cast.map((c) => BIRD_ROLES[c.role].kind)), 1));
    const mat = chainedKitMaterial(mats, "gull", {
      vertexHead: VERTEX_HEAD, vertexPose: "transformed = gullPose(transformed, 0.0);", normalPose: "objectNormal = normalize(gullPose(objectNormal, 1.0));",
      // the egret white (no dark wing tips), the geese ash grey, the kite near black
      colorPose: "#ifdef USE_COLOR\n  if (aKind > 1.5 && aKind < 2.5) vColor.rgb = mix(vColor.rgb, vec3(0.9, 0.9, 0.88), 0.8);\n  else if (aKind > 2.5 && aKind < 3.5) vColor.rgb = mix(vColor.rgb, vec3(0.2, 0.21, 0.23), 0.85);\n  else if (aKind > 3.5) vColor.rgb *= vec3(0.1, 0.1, 0.12);\n#endif", uniforms: this.uniforms,
    }, THREE.FrontSide);
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.name = "life-gulls";
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
  }

  /** Choose the bird's next wheel round its home (its place on it is left to the caller). */
  private startCircle(g: Bird): void {
    const h = g.home;
    if (g.role === "chidori") {
      // a tight low wheel, skimming 2-3 m over the water (≤ 9.5 m from home, zigzag included)
      g.cx = h.x + (g.r01() - 0.5) * 3; g.cz = h.z + (g.r01() - 0.5) * 3; g.cy = h.y + g.r01() * 0.8;
      g.r = 4 + g.r01() * 2; g.t = 16 + g.r01() * 24;
    } else if (g.role === "sagi") {
      // a slow regal round high over the garden's crowns, back to the stand after
      g.cx = h.x + (g.r01() - 0.5) * 6; g.cz = h.z + (g.r01() - 0.5) * 6; g.cy = h.y + 24 + g.r01() * 4;
      g.r = 10 + g.r01() * 4; g.t = 18 + g.r01() * 14;
    } else {
      // the kite's thermal: high, wide and lazy, all day
      g.cx = h.x + (g.r01() - 0.5) * 16; g.cz = h.z + (g.r01() - 0.5) * 16; g.cy = h.y + g.r01() * 10;
      g.r = 38 + g.r01() * 8; g.t = Infinity;
    }
  }

  /** Fly from where the bird is to `to`, arching up, then switch to `next`. */
  private transit(g: Bird, to: THREE.Vector3, next: Mode): void {
    g.mode = "transit"; g.next = next;
    g.p0.copy(g.pos); g.p1.copy(to);
    const d = g.p0.distanceTo(g.p1);
    g.c.copy(g.p0).add(g.p1).multiplyScalar(0.5);
    // (the plovers hop low from wheel to wheel)
    g.c.y = Math.max(g.p0.y, g.p1.y) + (g.role === "chidori" ? 1.5 : 6 + d * 0.08);
    g.dur = Math.max(3, d / 10.5);
    g.u = 0;
  }

  private night = 0;
  private moving = true;
  /**
   * The dusk roost wave (P2-B, the Kindling): 0..1 whether the lamps at (x, z) have caught (lamp-wave lampKindledAt),
   * or null (no round known: the night clock alone). A bird whose ground has kindled settles as the night would have it.
   */
  settleAt: ((x: number, z: number) => number) | null = null;
  /** The roost pull at a point: the night, or its lamps having kindled, whichever is the more settled. */
  private roostAt(p: THREE.Vector3): number {
    // reduced motion holds every bird where it is: no wave walks through a still world
    const k = this.settleAt && this.moving ? this.settleAt(p.x, p.z) : 0;
    return k > this.night ? k : this.night;
  }

  /**
   * @param visibleShare the tier's share of the cast (the first slots)
   * @param night 0 day … 1 night: by night the kite and plovers roost and the egret keeps to its stand
   */
  update(dt: number, moving: boolean, visibleShare: number, night = 0): void {
    this.night = night;
    this.moving = moving;
    if (moving) this.uniforms.uLifeT.value += dt;
    const w = this.wing.array as Float32Array;
    const e = this.mesh.instanceMatrix.array as Float32Array;
    const T = this.uniforms.uLifeT.value;
    if (this.geeseT >= 0) this.geeseT = moving ? this.geeseT + dt : -1;
    if (this.geeseT > (2 * KARI_HALF + KARI_BACK) / BIRD_ROLES.kari.v) this.geeseT = -1;
    const shown = Math.ceil(this.birds.length * visibleShare);
    this.birds.forEach((g, i) => { g.visible = i < shown; this.pose(g, i, dt, T, moving, w, e); });
    this.wing.needsUpdate = true;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** P3-02: the wild geese's V-pair crosses now, bound along `heading` (rad), through their mid-crossing point. */
  passGeese(heading: number): void {
    if (this.geeseT < 0 && this.birds.some((g) => g.role === "kari")) { this.geeseT = 0; this.geeseH = heading; }
  }
  /** The geese are crossing (captures, tests). */
  get geeseOut(): boolean { return this.geeseT >= 0; }

  /** One cast bird (P3-02): its role's presence, flight and wing record, scale and body stretch. */
  private pose(g: Bird, i: number, dt: number, T: number, moving: boolean, w: Float32Array, e: Float32Array): void {
    const spec = BIRD_ROLES[g.role];
    // the kite and the plovers go to roost with the night, or as the lamps round their home kindle (the roost wave)
    const roost = this.roostAt(g.home) > 0.6;
    // presence: the egret always (standing), the kite and plovers by day, the geese only on their passage; reduced
    // motion hides the flocks at once and holds the rest
    const want = !g.visible ? 0 : g.role === "sagi" ? 1 : g.role === "kari" ? (this.geeseT >= 0 ? 1 : 0)
      : g.role === "chidori" ? (moving && !roost ? 1 : 0) : roost ? 0 : 1;
    g.show = moving && want > 0 ? g.show + (want - g.show) * Math.min(1, dt * 1.5) : want;
    if (g.show < 0.01 && want === 0) g.show = 0;
    let fade = 1;
    if (g.role === "kari") {
      if (this.geeseT >= 0) {
        const dx = Math.sin(this.geeseH), dz = Math.cos(this.geeseH);
        const along = spec.v * this.geeseT - KARI_HALF - g.rank * KARI_BACK, side = g.rank * KARI_SIDE;
        g.prev.copy(g.pos);
        g.pos.set(g.home.x + dx * along + dz * side, g.home.y + 0.6 * Math.sin(0.4 * this.geeseT + g.rank), g.home.z + dz * along - dx * side);
        g.yaw = this.geeseH; g.roll = 0; g.pitch = 0; g.fold = 0; g.flap = spec.flap;
        fade = smooth((KARI_HALF - Math.abs(along)) / 60);
      }
    }
    if (!moving) {
      // reduced motion: the egret stands at its stand, the kite holds its thermal, every wing still
      if (g.role === "sagi" && g.mode !== "perch") { g.pos.copy(g.home); g.mode = "perch"; g.t = 30; g.fold = 1; }
      g.flap = 0; g.roll = 0; g.pitch = 0;
    } else if (g.role !== "kari" && g.show > 0) {
      // by night the egret keeps to its stand (a glide under way finishes and comes home)
      if (roost && g.role === "sagi" && g.mode === "perch") g.t = Math.max(g.t, 1);
      this.step(g, dt, T);
    }
    w[i * 4] = g.flap; w[i * 4 + 1] = g.phase + g.rank * 0.55; w[i * 4 + 2] = g.fold; w[i * 4 + 3] = g.rate;
    const sc = spec.scale * g.show * fade;
    this.e.set(g.pitch, g.yaw, g.roll, "YXZ");
    this.q.setFromEuler(this.e);
    this.s.set(sc, sc, sc * spec.long);
    this.m4.compose(g.pos, this.q, this.s);
    this.m4.toArray(e, i * 16);
  }

  private step(g: Bird, dt: number, T: number): void {
    g.t -= dt;
    g.prev.copy(g.pos);
    if (g.mode === "circle") {
      const spec = BIRD_ROLES[g.role], low = g.role === "chidori";
      g.ang += (g.dir * spec.v / g.r) * dt;
      // a slow breathing of the circle and the height: thermals, not rails; the plovers zigzag low instead (±1.5 m
      // across the line every 7 m of it, the whole flock turning together)
      const rr = low ? g.r + 1.5 * Math.sin((g.ang * g.r * 2 * Math.PI) / 7) : g.r * (1 + 0.12 * Math.sin(T * 0.13 + g.phase));
      g.pos.set(g.cx + Math.cos(g.ang) * rr, g.cy + (low ? 0.25 : 2.5) * Math.sin(T * 0.21 + g.phase), g.cz + Math.sin(g.ang) * rr);
      // mostly gliding; a few flaps now and then (each role its own glide and beat)
      const burst = Math.max(0, Math.sin(T * 0.37 + g.phase * 3)) ** 6;
      g.flap += (spec.flap + spec.burst * burst - g.flap) * Math.min(1, dt * 3);
      g.fold += (0 - g.fold) * Math.min(1, dt * 4);
      g.roll += ((g.dir * (low ? 0.5 : 0.32)) - g.roll) * Math.min(1, dt * 2);
      if (g.t <= 0) {
        if (g.role === "sagi") this.transit(g, g.home, "perch");
        else this.leave(g);
      }
    } else if (g.mode === "transit") {
      g.u = Math.min(1, g.u + dt / g.dur);
      const u = g.u, a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u;
      g.pos.set(a * g.p0.x + b * g.c.x + c * g.p1.x, a * g.p0.y + b * g.c.y + c * g.p1.y, a * g.p0.z + b * g.c.z + c * g.p1.z);
      const landing = g.next === "perch" ? Math.max(0, (u - 0.8) / 0.2) : 0;
      const takeoff = Math.max(0, 1 - u / 0.15);
      g.flap += ((0.25 + 0.45 * Math.max(landing, takeoff)) - g.flap) * Math.min(1, dt * 4);
      g.fold += (0 - g.fold) * Math.min(1, dt * 5);
      g.roll *= 1 - Math.min(1, dt * 1.5);
      if (u >= 1) {
        if (g.next === "perch") { g.mode = "perch"; g.t = (25 + g.r01() * 70) * (1 + 3 * this.roostAt(g.pos)); }
        else { g.mode = "circle"; g.ang = Math.atan2(g.pos.z - g.cz, g.pos.x - g.cx); }
      }
    } else {
      g.flap += (0 - g.flap) * Math.min(1, dt * 6);
      g.fold += (1 - g.fold) * Math.min(1, dt * 3);
      g.roll *= 1 - Math.min(1, dt * 4);
      g.pitch *= 1 - Math.min(1, dt * 4);
      // the standing egret turns its body now and then
      if (g.r01() < dt * 0.15) g.yaw += (g.r01() - 0.5) * 1.6;
      if (g.t <= 0) this.leave(g);
      return;
    }
    const dx = g.pos.x - g.prev.x, dz = g.pos.z - g.prev.z, dy = g.pos.y - g.prev.y;
    const h = Math.hypot(dx, dz);
    if (h > 1e-4) {
      const ty = Math.atan2(dx, dz);
      g.yaw += Math.atan2(Math.sin(ty - g.yaw), Math.cos(ty - g.yaw)) * Math.min(1, dt * 6);
      g.pitch += (-Math.atan2(dy, h) * 0.8 - g.pitch) * Math.min(1, dt * 3);
    }
  }

  /** Off the stand, or done with a wheel: out to a new circle. */
  private leave(g: Bird): void {
    this.startCircle(g);
    this.transit(g, new THREE.Vector3(g.cx + Math.cos(g.ang) * g.r, g.cy, g.cz + Math.sin(g.ang) * g.r), "circle");
  }

  dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
