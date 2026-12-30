import * as THREE from "three";
import type { CrestAtlas } from "./types";
import { woodblockSolid } from "../world/materials";

/**
 * Pier furniture in the chain's colours (D17): a row of short bollards along each pier head's seaward edge
 * and staggered down its arm (the cove piers' heads already stand between chain-banded dolphins and lamps);
 * a quay-only harbour also gets a banded beacon post at each seaward end of its quay. The posts are in the
 * chain's field colour with an ivory band and an iron cap. Small and few: the harbour reads as "this is Base's pier" at a glance, not as a fence.
 * Every post is the same turned profile, so beacons and bollards are ONE instanced draw.
 *
 * P2-12 (v3 archipelago): the compiler emits `finger` timber wharves (and their `quay` roots), never `thead`/`arm`, so
 * the hook used to skip every outer-port wharf. A finger now carries staggered bollards every FINGER_BOLLARD_STEP m on its
 * cedar deck and a crisp pierhead post at its tip, seated right under the layout's floating pierhead light (world.ts
 * puts it at the tip, PIERHEAD_LAMP_Y). Under the deck stand weathered cedar pilings (wharfPilings: wet-dark below the
 * tide band, a twin dolphin pair off the tip): a second instanced draw on the SAME program (no new WebGLProgram).
 * The grand Ethereum pier's five ordinary v3 fingers are processed too (before its legacy grand-quay exclusion): every
 * one of the layout's pierhead lights stands on a post and pilings.
 */
export interface MarkPier {
  chain: string;
  kind?: string;
  segments: Array<{ kind: string; a: [number, number]; b: [number, number]; width: number }>;
}

export interface MarkSite {
  x: number; z: number; beacon: boolean;
  /** Stands on a finger's timber deck (its height is at least the layout deckY, whatever the ground field reads). */
  deck?: boolean;
  /** A finger's pierhead post: reaches up to the pierhead light. */
  pierhead?: boolean;
}

/** world.ts: every finger's pierhead light hangs at its tip, this high (m). */
export const PIERHEAD_LAMP_Y = 3.6;
/** Bollards stand this far apart (m), staggered side to side, down a finger. */
export const FINGER_BOLLARD_STEP = 9;
/** Cedar pilings this far apart (m) down each side of a finger. */
export const PILING_STEP = 4.5;

export function chainSlug(name: string): string { return name.toLowerCase().trim().replace(/\s+/g, "-"); }

/** Where the posts stand (pure; heights are read later from the ground). */
export function markSites(piers: readonly MarkPier[], atWater?: (x: number, z: number) => boolean): Array<MarkSite & { chain: string }> {
  const out: Array<MarkSite & { chain: string }> = [];
  for (const p of piers) {
    const chain = chainSlug(p.chain);
    // a row of bollards along a line, offset to one side (side +1/-1), both sides staggered (side 0), or on it (off 0)
    const row = (a: [number, number], b: [number, number], off: number, side: number, step: number, skipEnds: number, deck = false) => {
      const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz);
      if (L < 2 * skipEnds + 1) return;
      const tx = dx / L, tz = dz / L, nx = -tz, nz = tx;
      const n = Math.max(1, Math.floor((L - 2 * skipEnds) / step));
      for (let i = 0; i <= n; i++) {
        const d = skipEnds + ((L - 2 * skipEnds) * i) / n, k = side || (i % 2 ? 1 : -1);
        const site: MarkSite & { chain: string } = { chain, x: a[0] + tx * d + nx * off * k, z: a[1] + tz * d + nz * off * k, beacon: false };
        if (deck) site.deck = true;
        out.push(site);
      }
    };
    const beacon = (a: [number, number], b: [number, number]) => {
      // at the very end, pulled back a stride so it stands on the stones
      const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1, k = Math.min(1.1, L / 3);
      const x = a[0] + (dx / L) * k, z = a[1] + (dz / L) * k;
      if (!atWater || atWater(x, z)) out.push({ chain, x, z, beacon: true });
    };
    // v3 finger wharves (a = the landward root, b = the seaward tip): staggered deck bollards, a pierhead post at the tip.
    // Every finger, the grand Ethereum pier's ordinary fingers included: each carries a floating pierhead light.
    const fingers = p.segments.filter((s) => s.kind === "finger");
    for (const f of fingers) {
      row(f.a, f.b, f.width / 2 - 0.3, 0, FINGER_BOLLARD_STEP, 3, true);
      const dx = f.b[0] - f.a[0], dz = f.b[1] - f.a[1], L = Math.hypot(dx, dz) || 1, k = Math.min(0.3, L / 4);
      out.push({ chain, x: f.b[0] - (dx / L) * k, z: f.b[1] - (dz / L) * k, beacon: true, deck: true, pierhead: true });
    }
    // the grand Ethereum moles carry their own harbour lights and a town quay; leave the rest of them be
    if (p.kind === "grand") continue;
    const heads = p.segments.filter((s) => s.kind === "thead");
    const arms = p.segments.filter((s) => s.kind === "arm");
    for (const h of heads) {
      // the pier head already stands between chain-banded dolphins and lamps: bollards on its seaward edge only
      const mx = (h.a[0] + h.b[0]) / 2, mz = (h.a[1] + h.b[1]) / 2;
      const land = arms.flatMap((s) => [s.a, s.b]).sort((p1, p2) => Math.hypot(p2[0] - mx, p2[1] - mz) - Math.hypot(p1[0] - mx, p1[1] - mz))[0];
      const dx = h.b[0] - h.a[0], dz = h.b[1] - h.a[1];
      // the normal (-dz, dx) points to side +1: seaward is the side away from the arm's landward end
      const side = land ? (((land[0] - mx) * -dz + (land[1] - mz) * dx) > 0 ? -1 : 1) : 1;
      row(h.a, h.b, h.width / 2 - 0.45, side, 6.8, 2.6);
    }
    for (const s of arms) row(s.a, s.b, s.width / 2 - 0.3, 0, 6.5, 3);
    if (!heads.length) {
      // a quay-only harbour: bollards along the quay edge and beacons at its seaward ends
      const quays = p.segments.filter((s) => s.kind === "quay");
      for (const s of quays) row(s.a, s.b, 0, 1, 8, 2);
      // (a finger wharf carries its own pierhead post: quay-end beacons only for a harbour without fingers)
      if (quays.length && !fingers.length) { const first = quays[0], last = quays[quays.length - 1]; beacon(first.a, first.b); beacon(last.b, last.a); }
    }
  }
  return out;
}

/** One cedar piling (or a tip dolphin's): its foot under the water, its head a hand above the deck. */
export interface PilingSite { x: number; z: number; r: number; top: number }

/**
 * The cedar wharves' pilings (pure): down both sides of every finger every PILING_STEP m, just outside the deck edge,
 * and a twin dolphin pair off each tip. `deckY` is the layout's finger deck height.
 */
export function wharfPilings(piers: readonly MarkPier[], deckY: number): PilingSite[] {
  const out: PilingSite[] = [];
  for (const p of piers) {
    // every v3 finger, the grand Ethereum pier's ordinary fingers included (its legacy moles and quay stay unpiled)
    for (const f of p.segments) {
      if (f.kind !== "finger") continue;
      const dx = f.b[0] - f.a[0], dz = f.b[1] - f.a[1], L = Math.hypot(dx, dz);
      if (L < 2) continue;
      const tx = dx / L, tz = dz / L, nx = -tz, nz = tx, off = f.width / 2 + 0.1;
      const n = Math.max(1, Math.round(L / PILING_STEP));
      for (let i = 0; i <= n; i++) {
        const d = (L * i) / n;
        for (const k of [-1, 1]) out.push({ x: f.a[0] + tx * d + nx * off * k, z: f.a[1] + tz * d + nz * off * k, r: 0.17, top: deckY + 0.12 });
      }
      // the tip's twin dolphins: two stout piles standing off the pierhead, a fender's width out
      for (const k of [-1, 1]) out.push({ x: f.b[0] + tx * 0.9 + nx * (off + 0.7) * k, z: f.b[1] + tz * 0.9 + nz * (off + 0.7) * k, r: 0.27, top: deckY + 0.75 });
    }
  }
  return out;
}

/** Weathered cedar above the tide band, wet-dark below it, pale end grain on the head (One Warm-Hue: S <= 0.44). */
export const PILING_PIGMENTS = { wet: "#3b322a", cedar: "#8a6a4c", grain: "#a8896a" } as const;
/** Share of a piling's height (from its foot, under the water) printed wet-dark. */
const PILING_WET = 0.42;

/** An octagonal piling, unit height and radius; aTint 0 (the pigments are its own). */
function pilingGeometry(): THREE.BufferGeometry {
  const SEG = 8, pos: number[] = [], col: number[] = [];
  const wet = new THREE.Color(PILING_PIGMENTS.wet), cedar = new THREE.Color(PILING_PIGMENTS.cedar), grain = new THREE.Color(PILING_PIGMENTS.grain);
  const at = (s: number, y: number): [number, number, number] => { const a = ((s + 0.5) / SEG) * Math.PI * 2; return [Math.cos(a), y, Math.sin(a)]; };
  const push = (v: [number, number, number], c: THREE.Color) => { pos.push(...v); col.push(c.r, c.g, c.b); };
  for (let s = 0; s < SEG; s++) {
    for (const [y0, y1, c] of [[0, PILING_WET, wet], [PILING_WET, 1, cedar]] as const) {
      const a = at(s, y0), b = at(s + 1, y0), cc = at(s + 1, y1), d = at(s, y1);
      for (const v of [a, cc, b, a, d, cc]) push(v, c);
    }
    push([0, 1, 0], grain); push(at(s + 1, 1), grain); push(at(s, 1), grain);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("aTint", new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3), 1));
  g.computeVertexNormals();
  return g;
}

/** The turned post, unit height and radius ~1; aTint 1 = takes the chain colour, 0 = keeps its own. */
function postGeometry(): THREE.BufferGeometry {
  // (radius, height, colour, tint)
  const IRON = 0x2a2724, IVORY = 0xf1eadb, WHITE = 0xffffff;
  const prof: Array<[number, number, number, number]> = [
    [0, 0, IRON, 0], [1.3, 0, IRON, 0], [1.3, 0.07, IRON, 0], [1.0, 0.1, WHITE, 1],
    [1.0, 0.56, WHITE, 1], [1.02, 0.56, IVORY, 0], [1.02, 0.7, IVORY, 0], [1.0, 0.7, WHITE, 1],
    [0.96, 0.82, WHITE, 1], [1.24, 0.84, IRON, 0], [1.24, 0.9, IRON, 0], [0.7, 0.98, IRON, 0], [0, 1.0, IRON, 0],
  ];
  const SEG = 8, pos: number[] = [], col: number[] = [], tint: number[] = [], idx: number[] = [];
  const c = new THREE.Color();
  // flat-shaded bands: each profile step is its own ring pair (low-poly look, crisp colour edges)
  for (let i = 0; i < prof.length - 1; i++) {
    const [r0, y0, c0, t0] = prof[i], [r1, y1] = prof[i + 1];
    const base = pos.length / 3;
    c.setHex(c0); // already linear: colour management converts the hex
    for (let s = 0; s <= SEG; s++) {
      const a = (s / SEG) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      pos.push(r0 * ca, y0, r0 * sa, r1 * ca, y1, r1 * sa);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      tint.push(t0, t0);
    }
    for (let s = 0; s < SEG; s++) {
      const a = base + s * 2;
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("aTint", new THREE.Float32BufferAttribute(tint, 1));
  g.setIndex(idx);
  const ni = g.toNonIndexed();
  ni.computeVertexNormals();
  g.dispose();
  return ni;
}

export class PierMarks {
  readonly mesh: THREE.InstancedMesh;
  /** The cedar wharves' pilings: a child of `mesh` on the same material (one more draw, no new program). */
  readonly pilings: THREE.InstancedMesh | null = null;

  /**
   * @param wharves the piers whose finger wharves stand on cedar pilings (wharfPilings), their deck height and the sea level
   */
  constructor(sites: ReadonlyArray<MarkSite & { chain: string; y: number }>, chains: CrestAtlas["chains"], wharves?: { piers: readonly MarkPier[]; deckY: number; seaY: number }) {
    const pilings = wharves ? wharfPilings(wharves.piers, wharves.deckY) : [], seaY = wharves?.seaY ?? 0;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.08 });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aTint;")
        .replace("#include <color_vertex>", "vColor = vec4(1.0);\nvColor.rgb *= color;\n#ifdef USE_INSTANCING_COLOR\nvColor.rgb *= mix(vec3(1.0), instanceColor.rgb, aTint);\n#endif");
    };
    mat.name = "identity_pier_marks";
    // Decision #5: the posts are solids: MRT on the v3 press (ink, keylines, Pass-A shadow casters)
    woodblockSolid(mat, "identity_pier_marks");
    const list = sites.filter((s) => chains[s.chain]);
    this.mesh = new THREE.InstancedMesh(postGeometry(), mat, Math.max(1, list.length));
    this.mesh.count = list.length;
    this.mesh.name = "identity-pier-marks";
    this.mesh.castShadow = true;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color();
    list.forEach((site, i) => {
      // pierhead: a stout post up under the pierhead light; beacon: a slim 2.6 m post; bollard: a squat 0.65 m post
      if (site.pierhead) s.set(0.3, Math.max(1.6, PIERHEAD_LAMP_Y - 0.22 - site.y), 0.3);
      else if (site.beacon) s.set(0.28, 2.6, 0.28); else s.set(0.2, 0.65, 0.2);
      m.compose(p.set(site.x, site.y, site.z), q.identity(), s);
      this.mesh.setMatrixAt(i, m);
      this.mesh.setColorAt(i, c.set(chains[site.chain].color));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.computeBoundingSphere();
    if (pilings.length) {
      // the same material and the same attribute set (instance colour included): the same program as the posts
      const pm = new THREE.InstancedMesh(pilingGeometry(), mat, pilings.length);
      pm.name = "identity-pier-pilings";
      pm.castShadow = false;
      pilings.forEach((pl, i) => {
        const foot = seaY - 0.9;
        pm.setMatrixAt(i, m.compose(p.set(pl.x, foot, pl.z), q.identity(), s.set(pl.r, Math.max(0.5, pl.top - foot), pl.r)));
        pm.setColorAt(i, c.setRGB(1, 1, 1));
      });
      pm.instanceMatrix.needsUpdate = true;
      if (pm.instanceColor) pm.instanceColor.needsUpdate = true;
      pm.computeBoundingSphere();
      this.mesh.add(pm);
      this.pilings = pm;
    }
  }

  dispose(): void {
    // the geometry and material do not cover them: only the mesh's own dispose frees the instance buffers
    if (this.pilings) { this.mesh.remove(this.pilings); this.pilings.geometry.dispose(); this.pilings.dispose(); }
    this.mesh.dispose();
    this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose();
  }
}
