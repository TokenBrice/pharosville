import * as THREE from "three";
import type { HarbourMaterials } from "../world/materials";
import { buildGeometry, chainedKitMaterial, newPartMesh, prism } from "./figure-kit";
import { rng } from "./rng";

/**
 * GULLS — declared decorative. A few wheel over the harbour mouth and the Pharos, glide across the town,
 * and settle on chimney pots, lamp heads and pier heads. Soft flaps posed in the vertex shader (inner and
 * outer wing panels, the outer lagging), wings folded when perched. One instanced draw.
 *
 * Gulls are drawn a little larger than life (≈ 2.4 m span) so they read as birds at harbour zoom, the same
 * licence the key art took.
 *
 * 09-L6: now and then two or three peel off and trail a hull that is casting off, for 20–40 s, then go back to
 * wheeling. The hull is chosen UNIFORMLY AT RANDOM among those casting off (never by size, supply or flow), so it
 * says nothing about the coin. Some also stand on the masthead of a hull at rest (the fleet's 'mastheads' service:
 * never a titan's, whose house flag must stay clear) and take off when she gets under way.
 */
import type { MastheadService } from "../fleet/mastheads";

const P_BODY = 0, P_WING_IN_L = 1, P_WING_OUT_L = 2, P_WING_IN_R = 3, P_WING_OUT_R = 4, P_FORK = 5;
/** 09-L7 swallows over the squares at dusk (spring / summer): the same draw, small, dark, a forked tail. */
const SWALLOWS = 16;
/** aKind per instance: the one draw carries every bird (the shader tints and tails them by kind). */
const K_SWALLOW = 1, K_DOVE = 2, K_CRANE = 3, K_STARLING = 4;
/**
 * O7-I10 the hour told by doves (the decorative score, V26): on each hour bell from 06 to 22 a flock lifts from the
 * Tower of the Winds, circles it about 25 s and settles back into it. Extra instances in this draw.
 */
export const DOVES = 12;
const DOVE_SCALE = 1.1;
const DOVE_R = 19, DOVE_UP = 11, DOVE_W = 0.42, DOVE_FLIGHT = 28;
/**
 * O7-I11 seasonal skies (the score's rare cues, life/score.ts): a crane V crossing high in its passage, and a starling
 * murmuration over the west lobe at winter dusk. Extra instances in this draw, drawn only while they fly.
 */
export const CRANES = 15, STARLINGS = 160;
/** cranes: big, dark ash grey and long (neck out, legs trailing: the body axis stretched) so they never read as gulls or sails */
const CRANE_SCALE = 2.5, CRANE_LONG = 1.8;
/** starlings: dark specks in one dense cloud (drawn a little larger than life, the gulls' licence) */
const STARLING_SCALE = 0.42;
/** ground speed (m/s), metres from mid-crossing where a crane is drawn, rank spacing behind / aside (m) */
const CRANE_V = 13, CRANE_HALF = 560, CRANE_BACK = 8, CRANE_SIDE = 7;
const CRANE_RANKS = (CRANES - 1) / 2;
/** the murmuration's whole run (s): streaming in, murmuring, pouring down to the roost */
const MUR_S = 100;
const SWALLOW_SCALE = 0.3;
const SPAN_IN = 0.55, SPAN_OUT = 1.2;
/** Drawn larger than life so a gull reads as a bird, not a speck, at harbour zoom (key-art licence). */
const GULL_SCALE = 1.35;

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
  sagi: { kind: K_DOVE, scale: 1.55, long: 1.35, rate: 3.2, flap: 0.12, burst: 0.4, v: 5 },
  tobi: { kind: K_STARLING, scale: 2.1, long: 1, rate: 2.6, flap: 0.03, burst: 0.12, v: 6.5 },
  kari: { kind: K_CRANE, scale: 1.6, long: 1.5, rate: 4.6, flap: 0.36, burst: 0, v: 11 },
};
/** The geese's crossing: ground speed (m/s), metres from mid-crossing they are drawn, the pair's spacing back / aside. */
const KARI_HALF = 420, KARI_BACK = 6, KARI_SIDE = 5;

const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** Write a yaw (about y) · roll (about the flight line) · uniform scale matrix into the instance buffer (no Euler). */
function place(e: Float32Array, i: number, p: THREE.Vector3, yaw: number, roll: number, sc: number, long = 1): void {
  const cy = Math.cos(yaw) * sc, sy = Math.sin(yaw) * sc, cr = Math.cos(roll), sr = Math.sin(roll), o = i * 16;
  // Ry · Rz · S (the gulls' YXZ Euler without pitch; `long` stretches the body axis), column-major
  e[o] = cy * cr; e[o + 1] = sr * sc; e[o + 2] = -sy * cr; e[o + 3] = 0;
  e[o + 4] = -cy * sr; e[o + 5] = cr * sc; e[o + 6] = sy * sr; e[o + 7] = 0;
  e[o + 8] = sy * long; e[o + 9] = 0; e[o + 10] = cy * long; e[o + 11] = 0;
  e[o + 12] = p.x; e[o + 13] = p.y; e[o + 14] = p.z; e[o + 15] = 1;
}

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
  // a swallow's forked tail (collapsed on gulls)
  for (const s of [-1, 1]) push(V(s * 0.03, 0.03, -0.36), V(s * 0.2, 0.03, -0.95), V(s * 0.02, 0.03, -0.5), "#F2EFE8", P_FORK);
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
attribute float aKind;  // 0 gull, 1 swallow
uniform float uLifeT;
vec3 gRotZ(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z); }
vec3 gullPose(vec3 p, float dir) {
  float part = aPart;
  if (part < 0.5) return p;
  if (part > 4.5) return ((aKind > 0.5 && aKind < 1.5) || dir > 0.5) ? p : vec3(0.0);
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

type Mode = "circle" | "transit" | "perch" | "follow";

/** Collapse every drawn instance past the first `cap` shown (a zero-scale record draws nothing). */
function capShown(e: Float32Array, count: number, cap: number): void {
  let shown = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 16;
    if (e[o] * e[o] + e[o + 1] * e[o + 1] + e[o + 2] * e[o + 2] <= 1e-12) continue;
    if (++shown > cap) e.fill(0, o, o + 16);
  }
}

/** The fleet as the gulls see it (the sim's pose buffer: ids, positions, headings, phases). */
export interface GullShips {
  readonly count: number;
  readonly ids: readonly string[];
  readonly position: Float32Array;
  readonly heading: Float32Array;
  readonly phase: Uint8Array;
}
/** PHASES index of "casting-off" (sim/sim.ts). */
const PH_CASTING_OFF = 1;
interface Gull {
  mode: Mode;
  t: number;          // seconds left in this mode
  // circle
  cx: number; cz: number; cy: number; r: number; ang: number; dir: number;
  // transit (quadratic bezier p0 → c → p1)
  p0: THREE.Vector3; c: THREE.Vector3; p1: THREE.Vector3; dur: number; u: number; next: Mode;
  perch: number;      // perch index (when perched)
  /** standing on a hull's masthead: pose index + id (-1 = not) */
  mast: number; mastId: string;
  /** following a hull: pose index + id, and where off her stern (back, side, height) */
  fi: number; fid: string; fb: number; fs: number; fh: number;
  pos: THREE.Vector3; prev: THREE.Vector3;
  yaw: number; roll: number; pitch: number;
  flap: number; fold: number; rate: number; phase: number;
  r01: () => number;
  visible: boolean;
  /** P3-02: the cast role (null = a plain gull), where it lives, its rank among the geese and its eased presence 0..1 */
  role: BirdRole | null; home: THREE.Vector3 | null; rank: number; show: number;
}

interface Crane { rank: number; side: number; ph: number }
interface Starling { o: THREE.Vector3; enter: number; ph: number; pos: THREE.Vector3; prev: THREE.Vector3; yaw: number }

/** A dove of the hour's flock: take-off stagger (s), place in the flock (rad along the circle), radial and height offsets. */
interface Dove { delay: number; lag: number; dr: number; dy: number; ph: number; pos: THREE.Vector3; prev: THREE.Vector3; yaw: number; roll: number }

interface Swallow { c: THREE.Vector3; rx: number; rz: number; wx: number; wz: number; wy: number; p1: number; p2: number; h: number; rank: number; pos: THREE.Vector3; prev: THREE.Vector3; yaw: number; roll: number }

export interface GullSites {
  /** wheel centres (x, y, z): the mouth, the Pharos, the bay */
  circles: THREE.Vector3[];
  /** perches (top surface point) */
  perches: THREE.Vector3[];
  /** open squares the swallows hawk over at dusk */
  squares?: THREE.Vector3[];
  /** O7-I10: where the doves live, inside the Tower of the Winds (none = no doves) */
  roost?: THREE.Vector3 | null;
  /** O7-I11: the score's skies (none = no cranes or starlings) */
  skies?: ScoreSkies | null;
  /** P3-02: the archipelago's cast; when given, its slots replace the gulls (one instance each, in priority order) */
  cast?: readonly BirdSlot[] | null;
  /**
   * W3-01 M10 the hard cap on birds drawn at once (every kind, the geese included; the first in instance order win):
   * the one bird budget the whole sky shares (the dome paints none of its own).
   */
  maxShown?: number;
}

/** Where the rare skies fly: the crane V's line, and the murmuration's cloud, entry and roost. */
export interface ScoreSkies {
  /** the point the lead crane passes at mid-crossing (its height is the V's) */
  cranes: THREE.Vector3;
  /** the cloud's centre over the west lobe; where the birds stream in from (far, high); where they pour down to (below the trees) */
  murmur: THREE.Vector3; murmurFrom: THREE.Vector3; murmurTo: THREE.Vector3;
}

export class Gulls {
  readonly mesh: THREE.InstancedMesh;
  private readonly gulls: Gull[] = [];
  private readonly swallows: Swallow[] = [];
  /** first instance after the gulls and swallows; the doves' first instance */
  private readonly base: number;
  private readonly doveBase: number;
  private readonly doves: Dove[] = [];
  /** seconds into the doves' flight (-1 = home in the tower) */
  private doveT = -1;
  private readonly craneBase: number;
  private readonly starBase: number;
  private readonly cranes: Crane[] = [];
  private readonly starlings: Starling[] = [];
  /** seconds into the crane V's crossing / the murmuration (-1 = none); the V's heading (rad) */
  private craneT = -1;
  private craneH = 0;
  /** P3-02 seconds into the geese's crossing (-1 = none) and their heading (rad) */
  private geeseT = -1;
  private geeseH = 0;
  private murT = -1;
  private readonly wing: THREE.InstancedBufferAttribute;
  readonly uniforms = { uLifeT: { value: 0 } };
  private taken: Int8Array;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly s = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();

  constructor(private readonly sites: GullSites, mats: HarbourMaterials, count: number, seed = 31) {
    const r = rng(seed);
    const cast = sites.cast ?? null, n = cast ? cast.length : count;
    this.taken = new Int8Array(sites.perches.length);
    const geo = gullGeometry();
    const sq = sites.squares?.length ? sites.squares : [];
    const ns = sq.length ? SWALLOWS : 0;
    // the score's birds after the gulls and swallows (drawn only while they fly: mesh.count)
    this.base = n + ns;
    this.doveBase = this.base;
    const nd = sites.roost ? DOVES : 0;
    this.craneBase = this.base + nd;
    const nc = sites.skies ? CRANES : 0, nst = sites.skies ? STARLINGS : 0;
    this.starBase = this.craneBase + nc;
    const total = this.starBase + nst;
    // one wing record per instance (swallows included)
    const wing = new Float32Array(total * 4);
    this.wing = new THREE.InstancedBufferAttribute(wing, 4);
    this.wing.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aWing", this.wing);
    const kind = new Float32Array(total);
    for (let k = 0; k < nd; k++) {
      kind[this.doveBase + k] = K_DOVE;
      const dr = rng(seed * 577 + k * 23);
      this.doves.push({ delay: k * 0.17 + dr() * 0.25, lag: (k / DOVES - 0.5) * 0.9 + (dr() - 0.5) * 0.12, dr: (dr() - 0.5) * 6, dy: (dr() - 0.5) * 5, ph: dr() * 6.28, pos: new THREE.Vector3(), prev: new THREE.Vector3(), yaw: 0, roll: 0 });
    }
    // the V: the lead, then the two arms rank by rank
    for (let k = 0; k < nc; k++) {
      kind[this.craneBase + k] = K_CRANE;
      this.cranes.push({ rank: Math.ceil(k / 2), side: k === 0 ? 0 : k % 2 ? -1 : 1, ph: rng(seed * 211 + k * 7)() * 6.28 });
    }
    // the murmuration: a flattened ball of birds (the cloud's own shape is posed per frame)
    for (let k = 0; k < nst; k++) {
      kind[this.starBase + k] = K_STARLING;
      const sr = rng(seed * 389 + k * 59 + 7);
      const u = sr() * 2 - 1, a = sr() * Math.PI * 2, rad = Math.cbrt(sr()), q = Math.sqrt(1 - u * u);
      this.starlings.push({ o: new THREE.Vector3(q * Math.cos(a) * rad, u * rad, q * Math.sin(a) * rad), enter: sr() * 10, ph: sr() * 6.28, pos: new THREE.Vector3(), prev: new THREE.Vector3(), yaw: 0 });
    }
    for (let k = 0; k < ns; k++) {
      kind[n + k] = K_SWALLOW;
      const sr = rng(seed * 389 + k * 41);
      this.swallows.push({
        c: sq[k % sq.length], rx: 7 + sr() * 9, rz: 7 + sr() * 9, wx: 0.8 + sr() * 0.5, wz: 0.8 + sr() * 0.5, wy: 0.5 + sr() * 0.4,
        p1: sr() * 6.28, p2: sr() * 6.28, h: 3 + sr() * 4, rank: sr(), pos: new THREE.Vector3(), prev: new THREE.Vector3(), yaw: 0, roll: 0,
      });
    }
    let geese = 0;
    for (let i = 0; i < n; i++) {
      const gr = rng(seed * 733 + i * 97);
      const slot = cast?.[i], role = slot?.role ?? null;
      const g: Gull = {
        mode: "circle", t: 0, cx: 0, cz: 0, cy: 0, r: 0, ang: gr() * Math.PI * 2, dir: gr() < 0.5 ? -1 : 1,
        p0: new THREE.Vector3(), c: new THREE.Vector3(), p1: new THREE.Vector3(), dur: 1, u: 0, next: "circle",
        perch: -1, mast: -1, mastId: "", fi: -1, fid: "", fb: 0, fs: 0, fh: 0, pos: new THREE.Vector3(), prev: new THREE.Vector3(), yaw: 0, roll: 0, pitch: 0,
        flap: 0, fold: 0, rate: role ? BIRD_ROLES[role].rate * (0.92 + gr() * 0.16) : 7 + gr() * 2, phase: gr() * 6.28, r01: gr, visible: true,
        role, home: slot?.at.clone() ?? null, rank: role === "kari" ? geese++ : 0, show: role === "kari" ? 0 : 1,
      };
      if (role) kind[i] = BIRD_ROLES[role].kind;
      // the egret starts wading at its stand; the geese wait for their passage
      if (role === "sagi") { g.mode = "perch"; g.t = 20 + gr() * 60; g.pos.copy(g.home!); g.fold = 1; }
      else if (role === "kari") g.pos.copy(g.home!);
      // a third of the plain gulls start perched, the rest on the wing
      else if (!role && i % 3 === 2 && this.perchAt(g)) { g.mode = "perch"; g.t = 10 + gr() * 50; g.pos.copy(sites.perches[g.perch]); g.fold = 1; }
      else this.startCircle(g, true);
      g.prev.copy(g.pos);
      this.gulls.push(g);
    }
    geo.setAttribute("aKind", new THREE.InstancedBufferAttribute(kind, 1));
    void r;
    const mat = chainedKitMaterial(mats, "gull", {
      vertexHead: VERTEX_HEAD, vertexPose: "transformed = gullPose(transformed, 0.0);", normalPose: "objectNormal = normalize(gullPose(objectNormal, 1.0));",
      // swallows dark, doves white (no dark wing tips), cranes ash grey, starlings near black
      colorPose: "#ifdef USE_COLOR\n  if (aKind > 0.5 && aKind < 1.5) vColor.rgb *= vec3(0.16, 0.17, 0.25);\n  else if (aKind > 1.5 && aKind < 2.5) vColor.rgb = mix(vColor.rgb, vec3(0.9, 0.9, 0.88), 0.8);\n  else if (aKind > 2.5 && aKind < 3.5) vColor.rgb = mix(vColor.rgb, vec3(0.2, 0.21, 0.23), 0.85);\n  else if (aKind > 3.5) vColor.rgb *= vec3(0.1, 0.1, 0.12);\n#endif", uniforms: this.uniforms,
    }, THREE.FrontSide);
    this.mesh = new THREE.InstancedMesh(geo, mat, total);
    this.mesh.count = this.base;
    this.mesh.name = "life-gulls";
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
  }

  /**
   * More perches once their owner has placed them (Wreck Cove's hulks load after the first frame); `seat` gulls
   * still on the wing are settled on them straight away.
   */
  addPerches(points: readonly THREE.Vector3[], seat = 0): void {
    const at = this.sites.perches.length;
    this.sites.perches.push(...points);
    const taken = new Int8Array(this.sites.perches.length);
    taken.set(this.taken);
    this.taken = taken;
    for (let i = 0, k = 0; i < this.gulls.length && k < Math.min(seat, points.length); i++) {
      const g = this.gulls[i];
      if (g.mode === "perch" || g.role) continue;
      g.perch = at + k; this.taken[at + k] = 1; k++;
      g.mode = "perch"; g.t = 60 + g.r01() * 90; g.pos.copy(this.sites.perches[g.perch]); g.prev.copy(g.pos); g.fold = 1; g.flap = 0;
    }
  }

  private perchAt(g: Gull): boolean {
    const P = this.sites.perches;
    if (!P.length) return false;
    for (let k = 0; k < 6; k++) {
      const i = Math.floor(g.r01() * P.length);
      if (!this.taken[i]) { this.taken[i] = 1; g.perch = i; return true; }
    }
    return false;
  }

  private startCircle(g: Gull, place: boolean): void {
    const h = g.home;
    if (h && g.role === "chidori") {
      // a tight low wheel, skimming 2-3 m over the water (≤ 9.5 m from home, zigzag included)
      g.cx = h.x + (g.r01() - 0.5) * 3; g.cz = h.z + (g.r01() - 0.5) * 3; g.cy = h.y + g.r01() * 0.8;
      g.r = 4 + g.r01() * 2; g.t = 16 + g.r01() * 24;
    } else if (h && g.role === "sagi") {
      // a slow regal round high over the garden's crowns, back to the stand after
      g.cx = h.x + (g.r01() - 0.5) * 6; g.cz = h.z + (g.r01() - 0.5) * 6; g.cy = h.y + 24 + g.r01() * 4;
      g.r = 10 + g.r01() * 4; g.t = 18 + g.r01() * 14;
    } else if (h && g.role === "tobi") {
      // the kite's thermal: high, wide and lazy, all day
      g.cx = h.x + (g.r01() - 0.5) * 16; g.cz = h.z + (g.r01() - 0.5) * 16; g.cy = h.y + g.r01() * 10;
      g.r = 38 + g.r01() * 8; g.t = Infinity;
    } else {
      const C = this.sites.circles;
      const c = C[Math.floor(g.r01() * C.length)];
      g.cx = c.x + (g.r01() - 0.5) * 30; g.cz = c.z + (g.r01() - 0.5) * 30; g.cy = c.y + g.r01() * 16;
      g.r = 18 + g.r01() * 30;
      g.t = 18 + g.r01() * 40;
    }
    if (place) { g.mode = "circle"; g.pos.set(g.cx + Math.cos(g.ang) * g.r, g.cy, g.cz + Math.sin(g.ang) * g.r); }
  }

  /** Fly from where the gull is to `to`, arching up, then switch to `next`. */
  private transit(g: Gull, to: THREE.Vector3, next: Mode): void {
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
  private ships: GullShips | null = null;
  private masts: MastheadService | null = null;
  /** seconds to the next look for a hull casting off */
  private followWait = 20;
  private readonly fr = rng(977);
  /** dev `?gulls=busy`: follow a hull every few seconds and favour mastheads (captures) */
  busy = false;

  /** The fleet this frame (call before update). */
  setShips(ships: GullShips | null, masts: MastheadService | null): void { this.ships = ships; this.masts = masts; }

  /** Every so often, two or three wheeling gulls trail a hull casting off (chosen uniformly at random). */
  private maybeFollow(dt: number): void {
    const S = this.ships;
    this.followWait -= dt;
    if (this.followWait > 0 || !S) return;
    this.followWait = this.busy ? 4 : 30 + this.fr() * 40;
    const casting: number[] = [];
    for (let i = 0; i < S.count; i++) if (S.phase[i] === PH_CASTING_OFF) casting.push(i);
    if (!casting.length) { this.followWait = 8; return; }
    const hi = casting[Math.floor(this.fr() * casting.length)];
    const free = this.gulls.filter((g) => g.visible && g.mode === "circle" && !g.role);
    const n = Math.min(free.length, 2 + (this.fr() < 0.5 ? 1 : 0));
    for (let k = 0; k < n; k++) {
      const g = free.splice(Math.floor(this.fr() * free.length), 1)[0];
      g.mode = "follow"; g.fi = hi; g.fid = S.ids[hi]; g.t = 20 + this.fr() * 20;
      g.fb = 7 + this.fr() * 9; g.fs = (this.fr() - 0.5) * 9; g.fh = 7 + this.fr() * 6;
    }
  }

  /** A hull at rest whose masthead is free, near the gull (index into the mastheads), or -1. */
  private pickMast(g: Gull): number {
    const M = this.masts;
    if (!M) return -1;
    const n = M.xyz.length / 3;
    for (let k = 0; k < 10; k++) {
      const i = Math.floor(g.r01() * n);
      const x = M.xyz[i * 3];
      if (!Number.isFinite(x) || Math.hypot(x - g.pos.x, M.xyz[i * 3 + 2] - g.pos.z) > 260) continue;
      if (this.gulls.some((o) => o.mast === i)) continue;
      return i;
    }
    return -1;
  }

  /**
   * @param night 0 day … 1 night: by night most gulls settle and stay settled
   * @param swallows share of the swallows out (season × the dusk hours; 0 = none)
   */
  update(dt: number, moving: boolean, visibleShare: number, night = 0, swallows = 0): void {
    this.night = night;
    this.moving = moving;
    if (moving) this.uniforms.uLifeT.value += dt;
    const w = this.wing.array as Float32Array;
    const e = this.mesh.instanceMatrix.array as Float32Array;
    const T = this.uniforms.uLifeT.value;
    if (moving) this.maybeFollow(dt);
    if (this.geeseT >= 0) this.geeseT = moving ? this.geeseT + dt : -1;
    if (this.geeseT > (2 * KARI_HALF + KARI_BACK) / BIRD_ROLES.kari.v) this.geeseT = -1;
    for (let i = 0; i < this.gulls.length; i++) {
      const g = this.gulls[i];
      g.visible = i < Math.ceil(this.gulls.length * visibleShare);
      if (g.role) { this.stepCast(g, i, dt, T, moving, w, e); continue; }
      if (moving && g.visible) this.step(g, dt, T);
      if (!moving) {
        // reduced motion: everyone perches (the ones without a free perch rest where they are, wings folded)
        if (g.mode !== "perch" || (g.mast >= 0 && !this.mastAt(g))) { g.mast = -1; g.fi = -1; if (g.perch < 0) this.perchAt(g); if (g.perch >= 0) { g.pos.copy(this.sites.perches[g.perch]); g.mode = "perch"; g.t = 30; } }
        g.fold = 1; g.flap = 0; g.roll = 0; g.pitch = 0;
      }
      w[i * 4] = g.flap; w[i * 4 + 1] = g.phase; w[i * 4 + 2] = g.fold; w[i * 4 + 3] = g.rate;
      const sc = g.visible ? GULL_SCALE : 0;
      this.e.set(g.pitch, g.yaw, g.roll, "YXZ");
      this.q.setFromEuler(this.e);
      this.s.set(sc, sc, sc);
      this.m4.compose(g.pos, this.q, this.s);
      this.m4.toArray(e, i * 16);
    }
    this.updateSwallows(T, moving ? swallows : 0, w, e);
    // the score's birds are drawn only while they fly (and only their records are uploaded); a resting group
    // below a flying one is collapsed
    const doves = this.updateDoves(dt, moving, T, w, e);
    const cranes = this.updateCranes(dt, moving, w, e);
    const stars = this.updateStarlings(dt, moving, T, w, e);
    const count = stars ? this.starBase + this.starlings.length : cranes ? this.starBase : doves ? this.craneBase : this.base;
    if (!doves && count > this.doveBase) e.fill(0, this.doveBase * 16, this.craneBase * 16);
    if (!cranes && count > this.craneBase) e.fill(0, this.craneBase * 16, this.starBase * 16);
    if (this.sites.maxShown != null) capShown(e, count, this.sites.maxShown);
    this.mesh.count = count;
    this.wing.clearUpdateRanges(); this.wing.addUpdateRange(0, count * 4);
    this.mesh.instanceMatrix.clearUpdateRanges(); this.mesh.instanceMatrix.addUpdateRange(0, count * 16);
    this.wing.needsUpdate = true;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** P3-02: the wild geese's V-pair crosses now, bound along `heading` (rad), through their mid-crossing point. */
  passGeese(heading: number): void {
    if (this.geeseT < 0 && this.gulls.some((g) => g.role === "kari")) { this.geeseT = 0; this.geeseH = heading; }
  }
  /** The geese are crossing (captures, tests). */
  get geeseOut(): boolean { return this.geeseT >= 0; }

  /** One cast bird (P3-02): its role's presence, flight and wing record, scale and body stretch. */
  private stepCast(g: Gull, i: number, dt: number, T: number, moving: boolean, w: Float32Array, e: Float32Array): void {
    const spec = BIRD_ROLES[g.role!];
    // the kite and the plovers go to roost with the night, or as the lamps round their home kindle (the roost wave)
    const roost = this.roostAt(g.home ?? g.pos) > 0.6;
    // presence: the egret always (standing), the kite and plovers by day, the geese only on their passage; reduced
    // motion hides the flocks at once and holds the rest
    const want = !g.visible ? 0 : g.role === "sagi" ? 1 : g.role === "kari" ? (this.geeseT >= 0 ? 1 : 0)
      : g.role === "chidori" ? (moving && !roost ? 1 : 0) : roost ? 0 : 1;
    g.show = moving && want > 0 ? g.show + (want - g.show) * Math.min(1, dt * 1.5) : want;
    if (g.show < 0.01 && want === 0) g.show = 0;
    let fade = 1;
    if (g.role === "kari") {
      if (this.geeseT >= 0 && g.home) {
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
      if (g.role === "sagi" && g.mode !== "perch" && g.home) { g.pos.copy(g.home); g.mode = "perch"; g.t = 30; g.fold = 1; }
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

  /** O7-I11: a crane V crosses now, bound along `heading` (rad; spring north-east, autumn south-west). */
  fly(heading: number): void { if (this.cranes.length && this.craneT < 0) { this.craneT = 0; this.craneH = heading; } }
  /** O7-I11: the starlings gather over the west lobe now. */
  murmur(): void { if (this.starlings.length && this.murT < 0) this.murT = 0; }
  /** A rare sky is out (captures, tests). */
  get skyOut(): boolean { return this.craneT >= 0 || this.murT >= 0; }

  /** The V: high, steady, straight across; slow deep beats rippling down the arms. Drawn far beyond the view at both ends. */
  private updateCranes(dt: number, moving: boolean, w: Float32Array, e: Float32Array): boolean {
    const S = this.sites.skies;
    if (!S || this.craneT < 0) return false;
    if (!moving) { this.craneT = -1; return false; }
    const t = (this.craneT += dt);
    const lead = CRANE_V * t - CRANE_HALF;
    if (lead - CRANE_RANKS * CRANE_BACK > CRANE_HALF) { this.craneT = -1; return false; }
    const dx = Math.sin(this.craneH), dz = Math.cos(this.craneH);
    for (let k = 0; k < this.cranes.length; k++) {
      const c = this.cranes[k], i = this.craneBase + k;
      const along = lead - c.rank * CRANE_BACK, side = c.side * c.rank * CRANE_SIDE;
      this.tmp.set(S.cranes.x + dx * along + dz * side, S.cranes.y + 0.8 * Math.sin(0.45 * t + c.ph), S.cranes.z + dz * along - dx * side);
      w[i * 4] = 0.38; w[i * 4 + 1] = c.ph * 0.15 - c.rank * 0.55; w[i * 4 + 2] = 0; w[i * 4 + 3] = 5.5;
      place(e, i, this.tmp, this.craneH, 0, CRANE_SCALE * smooth((CRANE_HALF - Math.abs(along)) / 60), CRANE_LONG);
    }
    return true;
  }

  /**
   * The murmuration: the birds stream in from far and high, murmur as one cloud that breathes, turns and folds over
   * the west lobe, then pour down into the roost below the trees.
   */
  private updateStarlings(dt: number, moving: boolean, T: number, w: Float32Array, e: Float32Array): boolean {
    const S = this.sites.skies;
    if (!S || this.murT < 0) return false;
    if (!moving) { this.murT = -1; return false; }
    const t = (this.murT += dt);
    if (t > MUR_S) { this.murT = -1; return false; }
    const C = S.murmur, F = S.murmurFrom, R = S.murmurTo;
    const sx = 18 * (1 + 0.4 * Math.sin(0.21 * t + 0.5)), sy = 6 * (1 + 0.6 * Math.sin(0.29 * t + 2)), sz = 13 * (1 + 0.4 * Math.sin(0.17 * t + 4));
    const th = 0.6 * Math.sin(0.05 * t) + 0.1 * t, ct = Math.cos(th), st = Math.sin(th);
    const cx = C.x + 20 * Math.sin(0.06 * t), cy = C.y + 4 * Math.sin(0.09 * t), cz = C.z + 15 * Math.sin(0.045 * t + 1);
    for (let k = 0; k < this.starlings.length; k++) {
      const b = this.starlings[k], i = this.starBase + k;
      let lx = b.o.x * sx, ly = b.o.y * sy;
      const lz = b.o.z * sz;
      ly += 4 * Math.sin(0.14 * lx + 0.9 * t); lx += 3.5 * Math.sin(0.17 * lz + 0.7 * t);
      const into = smooth((t - b.enter) / 14), down = smooth((t - 78 - 0.6 * b.enter) / 15);
      const px = cx + lx * ct - lz * st, py = cy + ly, pz = cz + lx * st + lz * ct;
      b.prev.copy(b.pos);
      b.pos.set(F.x + (px - F.x) * into, F.y + (py - F.y) * into, F.z + (pz - F.z) * into);
      b.pos.set(b.pos.x + (R.x - b.pos.x) * down, b.pos.y + (R.y - b.pos.y) * down, b.pos.z + (R.z - b.pos.z) * down);
      const dx = b.pos.x - b.prev.x, dz = b.pos.z - b.prev.z;
      if (dx * dx + dz * dz > 1e-8) b.yaw = Math.atan2(dx, dz);
      const burst = Math.max(0, Math.sin(T * 1.3 + b.ph)) ** 2;
      w[i * 4] = 0.15 + 0.45 * burst; w[i * 4 + 1] = b.ph; w[i * 4 + 2] = 0; w[i * 4 + 3] = 26;
      place(e, i, b.pos, b.yaw, 0, t > b.enter && down < 0.999 ? STARLING_SCALE * smooth((t - b.enter) / 2) : 0);
    }
    return true;
  }

  /** O7-I10: the doves lift from the tower now (the caller keeps the hour bell, the weather and the motion). */
  liftDoves(): void { if (this.doves.length && this.doveT < 0) this.doveT = 0; }
  /** The doves are out (captures, tests). */
  get dovesOut(): boolean { return this.doveT >= 0; }

  /** Out of the tower, round it as one loose flock and home again (a spiral out and back); false = all home. */
  private updateDoves(dt: number, moving: boolean, T: number, w: Float32Array, e: Float32Array): boolean {
    const R = this.sites.roost;
    if (!R || this.doveT < 0) return false;
    // reduced motion / Still world: they are home (nothing flies)
    if (!moving) { this.doveT = -1; return false; }
    const t0 = (this.doveT += dt);
    if (t0 > DOVE_FLIGHT + 3) { this.doveT = -1; return false; }
    for (let k = 0; k < this.doves.length; k++) {
      const d = this.doves[k], i = this.doveBase + k, t = t0 - d.delay;
      const out = smooth(t / 5) * (1 - smooth((t - (DOVE_FLIGHT - 6)) / 5.5));
      const a = DOVE_W * t + d.lag, r = (DOVE_R + d.dr) * out;
      d.prev.copy(d.pos);
      d.pos.set(R.x + Math.cos(a) * r, R.y + (DOVE_UP + d.dy + 1.4 * Math.sin(1.1 * T + d.ph)) * out, R.z + Math.sin(a) * r);
      const dx = d.pos.x - d.prev.x, dz = d.pos.z - d.prev.z;
      if (dx * dx + dz * dz > 1e-8) d.yaw = Math.atan2(dx, dz);
      // banked into the circle; beating harder out of and back into the tower
      d.roll = 0.38 * out;
      const burst = Math.max(0, Math.sin(T * 0.8 + d.ph)) ** 2;
      w[i * 4] = 0.28 + 0.32 * burst + 0.25 * (1 - out); w[i * 4 + 1] = d.ph; w[i * 4 + 2] = 0; w[i * 4 + 3] = 13;
      place(e, i, d.pos, d.yaw, d.roll, t > 0 && t < DOVE_FLIGHT ? DOVE_SCALE : 0);
    }
    return true;
  }

  /** Swallows hawking low over the squares: fast swooping loops (a Lissajous figure each), wings a-flicker. */
  private updateSwallows(T: number, share: number, w: Float32Array, e: Float32Array): void {
    const n = this.gulls.length;
    for (let k = 0; k < this.swallows.length; k++) {
      const b = this.swallows[k], i = n + k;
      const on = b.rank < share;
      if (on) {
        b.prev.copy(b.pos);
        b.pos.set(b.c.x + b.rx * Math.sin(T * b.wx + b.p1), b.c.y + b.h + 1.6 * Math.sin(T * b.wy + b.p2), b.c.z + b.rz * Math.sin(T * b.wz + b.p2));
        const dx = b.pos.x - b.prev.x, dz = b.pos.z - b.prev.z;
        if (dx * dx + dz * dz > 1e-6) {
          const ty = Math.atan2(dx, dz), turn = Math.atan2(Math.sin(ty - b.yaw), Math.cos(ty - b.yaw));
          b.yaw = ty; b.roll += (Math.max(-0.9, Math.min(0.9, -turn * 12)) - b.roll) * 0.2;
        }
      }
      // short bursts of fast beats between glides
      const burst = Math.max(0, Math.sin(T * 1.7 + b.p1 * 3)) ** 3;
      w[i * 4] = 0.15 + 0.45 * burst; w[i * 4 + 1] = b.p2; w[i * 4 + 2] = 0; w[i * 4 + 3] = 22;
      const sc = on ? SWALLOW_SCALE : 0;
      this.e.set(0, b.yaw, b.roll, "YXZ");
      this.q.setFromEuler(this.e);
      this.s.set(sc, sc, sc);
      this.m4.compose(b.pos, this.q, this.s);
      this.m4.toArray(e, i * 16);
    }
  }

  private step(g: Gull, dt: number, T: number): void {
    g.t -= dt;
    g.prev.copy(g.pos);
    if (g.mode === "circle") {
      const spec = g.role ? BIRD_ROLES[g.role] : null, low = g.role === "chidori";
      g.ang += (g.dir * (spec?.v ?? 8.5) / g.r) * dt;
      // a slow breathing of the circle and the height: thermals, not rails; the plovers zigzag low instead (±1.5 m
      // across the line every 7 m of it, the whole flock turning together)
      const rr = low ? g.r + 1.5 * Math.sin((g.ang * g.r * 2 * Math.PI) / 7) : g.r * (1 + 0.12 * Math.sin(T * 0.13 + g.phase));
      g.pos.set(g.cx + Math.cos(g.ang) * rr, g.cy + (low ? 0.25 : 2.5) * Math.sin(T * 0.21 + g.phase), g.cz + Math.sin(g.ang) * rr);
      // mostly gliding; a few flaps now and then (each role its own glide and beat)
      const burst = Math.max(0, Math.sin(T * 0.37 + g.phase * 3)) ** 6;
      g.flap += ((spec ? spec.flap + spec.burst * burst : 0.08 + 0.55 * burst) - g.flap) * Math.min(1, dt * 3);
      g.fold += (0 - g.fold) * Math.min(1, dt * 4);
      g.roll += ((g.dir * (low ? 0.5 : 0.32)) - g.roll) * Math.min(1, dt * 2);
      if (g.t <= 0 && g.role === "sagi" && g.home) this.transit(g, g.home, "perch");
      else if (g.t <= 0 && g.role) { const from = g.pos.clone(); this.startCircle(g, false); const to = new THREE.Vector3(g.cx + Math.cos(g.ang) * g.r, g.cy, g.cz + Math.sin(g.ang) * g.r); g.pos.copy(from); this.transit(g, to, "circle"); }
      else if (g.t <= 0) {
        const roll = g.r01();
        const mi = roll < 0.45 && g.r01() < (this.busy ? 0.9 : 0.35) ? this.pickMast(g) : -1;
        if (mi >= 0 && this.masts) {
          g.mast = mi; g.mastId = this.masts.ids[mi] ?? "";
          this.transit(g, new THREE.Vector3(this.masts.xyz[mi * 3], this.masts.xyz[mi * 3 + 1] + 0.12, this.masts.xyz[mi * 3 + 2]), "perch");
        } else if (roll < 0.45 + 0.45 * this.roostAt(g.pos) && this.perchAt(g)) this.transit(g, this.sites.perches[g.perch], "perch");
        else if (roll < 0.75) { const from = g.pos.clone(); this.startCircle(g, false); const to = new THREE.Vector3(g.cx + Math.cos(g.ang) * g.r, g.cy, g.cz + Math.sin(g.ang) * g.r); g.pos.copy(from); this.transit(g, to, "circle"); }
        else g.t = 10 + g.r01() * 20;
      }
    } else if (g.mode === "follow") {
      const S = this.ships;
      let i = g.fi;
      if (S && S.ids[i] !== g.fid) i = g.fi = S.ids.indexOf(g.fid);
      if (!S || i < 0 || g.t <= 0) { g.fi = -1; this.leave(g); return; }
      // off her stern quarter, weaving a little, gliding with now and then a few beats
      const h = S.heading[i], fx = Math.sin(h), fz = Math.cos(h);
      const w = Math.sin(T * 0.5 + g.phase) * 3;
      const tx = S.position[i * 3] - fx * g.fb + fz * (g.fs + w), tz = S.position[i * 3 + 2] - fz * g.fb - fx * (g.fs + w);
      const ty = g.fh + 1.5 * Math.sin(T * 0.33 + g.phase * 2);
      const k = Math.min(1, dt * 0.9);
      g.pos.set(g.pos.x + (tx - g.pos.x) * k, g.pos.y + (ty - g.pos.y) * k, g.pos.z + (tz - g.pos.z) * k);
      const burst = Math.max(0, Math.sin(T * 0.6 + g.phase * 3)) ** 4;
      g.flap += ((0.12 + 0.5 * burst) - g.flap) * Math.min(1, dt * 3);
      g.fold += (0 - g.fold) * Math.min(1, dt * 4);
      g.roll += (Math.max(-0.35, Math.min(0.35, (tx - g.pos.x) * fz - (tz - g.pos.z) * fx)) * 0.1 - g.roll) * Math.min(1, dt * 2);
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
      // a perched gull turns its body now and then
      if (g.r01() < dt * 0.15) g.yaw += (g.r01() - 0.5) * 1.6;
      // on a masthead: rides her as she rolls; off as soon as she gets under way
      if (g.mast >= 0 && !this.mastAt(g)) g.t = 0;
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

  /** Keep a masthead-perched gull on her masthead; false when the perch is gone (under way, struck, out of view). */
  private mastAt(g: Gull): boolean {
    const M = this.masts;
    if (!M) return false;
    let i = g.mast;
    if (M.ids[i] !== g.mastId) i = g.mast = M.ids.indexOf(g.mastId);
    if (i < 0 || !Number.isFinite(M.xyz[i * 3])) return false;
    g.pos.set(M.xyz[i * 3], M.xyz[i * 3 + 1] + 0.12, M.xyz[i * 3 + 2]);
    return true;
  }

  /** Off the perch (or done following): out to a new circle. */
  private leave(g: Gull): void {
    if (g.perch >= 0) this.taken[g.perch] = 0;
    g.perch = -1; g.mast = -1;
    const from = g.pos.clone();
    this.startCircle(g, false);
    g.pos.copy(from);
    this.transit(g, new THREE.Vector3(g.cx + Math.cos(g.ang) * g.r, g.cy, g.cz + Math.sin(g.ang) * g.r), "circle");
  }

  dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
