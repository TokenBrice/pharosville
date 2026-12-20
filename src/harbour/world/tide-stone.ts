/**
 * P3-B THE TIDE-STONE (Kaigan-ishi): the last 30 days of the Pharos Stability Index, carved into the dressed limestone
 * tablet on the seaward front bastion face of the Pharos (scripts/harbour/blender/pharos/pharos_v3.py build_tide_stone,
 * node `tide_stone`, hb_opaque, TEXCOORD_0: u 0..1 left -> right = the 30 days oldest -> newest, v 0..1 foot -> head =
 * PSI 0..100).
 *
 * - {@link encodeTideStoneHistory} packs the record into a 32×1 RGBA8 texture (texel i = day column i, 30/31 spare):
 *   R the score (0..255 for 0..100; 0 when unrecorded), G the column state (0 no observation · 128 an observation ·
 *   255 an observation that opens a new methodology version), B the gilt bit of a day this browser watched before
 *   (pharosville.reading.v2 visit marks), A the live highlight of the rightmost column (a current live score sits there).
 * - {@link patchWoodblockArch} turns one hb_wb_arch woodblock program into a carved one (MRT: the albedo the ramp prints
 *   in RT0 and an RT1 ink-id flip along the grooves, so the composite strokes them as keyblock lines; HB_LITE keeps the
 *   RT0 ink only). The Tide-Stone program is `hb_wb_tidestone` ({@link TIDE_STONE_GLSL}); the Nilometers reuse the patch.
 * - Visual grammar: a carved sumi waterline profile (a step per day, risers joining the days), day notches at the
 *   foot, a cool wet slate-limestone wash below each day's recorded tide, antique-gold hair-lines (H ≥ 36°: albedo, never
 *   light, so the night ceilings hold them under Law 4) at methodology breaks (full height) and watched days (short, at
 *   the head). Honest absence: a stale / unavailable / empty stability record carves nothing at all (uTideOn 0, the dry
 *   blank dressed stone), never a calm or a high water.
 * - {@link tideStoneSummary} is the DOM twin: the exact carved range, the methodology breaks and the watched days.
 */
import * as THREE from "three";
import { linearOf } from "./shaders/woodblock";
import type { WoodblockSurfaceOptions } from "./woodblock-materials";

export const TIDE_STONE_NODE = "tide_stone";
export const TIDE_STONE_PROGRAM = "hb_wb_tidestone";
/** Carved day columns, oldest (left, u = 0) to newest (right, u = 1). */
export const TIDE_STONE_DAYS = 30;
/** Texture width: 30 day columns + 2 spare texels (zero). */
export const TIDE_STONE_TEXELS = 32;
/** The visit ring the browser keeps (ui/harbour-report/digest.ts READING_KEY): read-only here, never written. */
export const TIDE_STONE_READING_KEY = "pharosville.reading.v2";
/** G channel column states. */
export const TIDE_STONE_STATE = { none: 0, valid: 128, methodBreak: 255 } as const;
/**
 * The stone's pigments (sRGB): the wet wash (a cool slate-limestone the wet day sinks toward), the sumi ink of the carved
 * lines and the antique gold of the hair-lines. None is alarm scarlet; the gold sits at H ≈ 39° (the warm-hue guard).
 */
export const TIDE_STONE_INKS = { wet: "#5F7680", ink: "#2B2A2E", gilt: "#B8944F" } as const;
const DAY_S = 86_400;

export interface TideStoneObservation { date: number; score: number; methodologyVersion?: string | null | undefined }
/** The live stability truth the stone answers to. */
export interface TideStoneCurrent {
  /** The stability endpoint's truth is "current". Anything else (stale, unknown, unavailable) carves nothing. */
  fresh: boolean;
  /** The live score's computation time, UTC epoch seconds (null: unknown, so the live score is not placed). */
  atSec?: number | null | undefined;
  /** The live score's methodology version. */
  methodologyVersion?: string | null | undefined;
}
export interface TideStoneColumn {
  /** UTC day number (epoch day). */
  day: number;
  score: number | null;
  method: string | null;
  /** This observation opens a new methodology version (it differs from the previous observed column's). */
  methodBreak: boolean;
  /** This browser watched the harbour on this UTC day, before this visit. */
  watched: boolean;
  /** The live current score is carved here (the rightmost column). */
  live: boolean;
}

/** The stability endpoint's daily history (StabilityPayload.history). */
export type TideStoneHistory = readonly { date: number; score?: unknown; methodologyVersion?: string | null | undefined }[] | null | undefined;
/** The model slice the stone reads (HarbourModel satisfies it). */
export interface TideStoneModel {
  truth?: { stability?: { state?: string } } | undefined;
  readings?: {
    psi?: { score?: number | null; computedAt?: number | null | undefined; methodologyVersion?: string | null | undefined } | undefined;
    psiArchive?: TideStoneHistory;
  } | undefined;
}
/** The stability payload slice the stone reads (StabilityPayload satisfies it). */
export interface TideStonePayload {
  history?: TideStoneHistory;
  current?: { methodologyVersion?: string | null | undefined } | null | undefined;
  methodology?: { version?: string | null | undefined } | null | undefined;
}

const validDate = (s: unknown): s is number => typeof s === "number" && Number.isFinite(s) && s > 0 && s < 8.64e12;
const validScore = (s: unknown): s is number => typeof s === "number" && Number.isFinite(s);
const norm = (m: string | null | undefined): string | null => (typeof m === "string" && m.trim() ? m.trim() : null);

/** UTC day number of epoch seconds. */
export function utcDay(sec: number): number { return Math.floor(sec / DAY_S); }

/**
 * The 30 carved day columns ending on the newest observed day (the live score's day when it is newer), or null when the
 * record cannot be carved: the stability truth is not current, or there is no valid observation at all. Several
 * observations on one UTC day keep the latest; the live current score overrides its own day.
 */
export function tideStoneColumns(
  history: TideStoneHistory,
  currentScore: number | null | undefined,
  watchedDays: ReadonlySet<number> | null | undefined,
  current: TideStoneCurrent,
): TideStoneColumn[] | null {
  if (!current?.fresh) return null;
  const byDay = new Map<number, { at: number; score: number; method: string | null; live: boolean }>();
  for (const r of Array.isArray(history) ? history : []) {
    if (!r || !validDate(r.date) || !validScore(r.score)) continue;
    const day = utcDay(r.date), prev = byDay.get(day);
    if (!prev || r.date >= prev.at) byDay.set(day, { at: r.date, score: r.score, method: norm(r.methodologyVersion), live: false });
  }
  if (validScore(currentScore) && validDate(current.atSec)) {
    const day = utcDay(current.atSec);
    byDay.set(day, { at: current.atSec, score: currentScore, method: norm(current.methodologyVersion), live: true });
  }
  if (byDay.size === 0) return null;
  const end = Math.max(...byDay.keys());
  const out: TideStoneColumn[] = [];
  let lastMethod: string | null | undefined;
  for (let i = 0; i < TIDE_STONE_DAYS; i++) {
    const day = end - (TIDE_STONE_DAYS - 1) + i;
    const o = byDay.get(day);
    const methodBreak = !!o && lastMethod !== undefined && o.method !== lastMethod;
    if (o) lastMethod = o.method;
    out.push({
      day, score: o ? Math.min(100, Math.max(0, o.score)) : null, method: o?.method ?? null, methodBreak,
      watched: !!watchedDays?.has(day), live: !!o?.live && i === TIDE_STONE_DAYS - 1,
    });
  }
  return out;
}

/**
 * Packs the record (see {@link tideStoneColumns}) into `out` (32 × 4 bytes, allocated when absent): texel i = column i.
 * A record that cannot be carved leaves every byte 0: the dry blank stone. Returns `out`.
 */
export function encodeTideStoneHistory(
  history: TideStoneHistory,
  currentScore: number | null | undefined,
  watchedDays: ReadonlySet<number> | null | undefined,
  current: TideStoneCurrent,
  out: Uint8Array = new Uint8Array(TIDE_STONE_TEXELS * 4),
): Uint8Array {
  out.fill(0);
  const cols = tideStoneColumns(history, currentScore, watchedDays, current);
  if (!cols) return out;
  cols.forEach((c, i) => {
    const o = i * 4;
    out[o] = c.score == null ? 0 : Math.round((c.score / 100) * 255);
    out[o + 1] = c.score == null ? TIDE_STONE_STATE.none : c.methodBreak ? TIDE_STONE_STATE.methodBreak : TIDE_STONE_STATE.valid;
    out[o + 2] = c.watched ? 255 : 0;
    out[o + 3] = c.live ? 255 : 0;
  });
  return out;
}

/** True when an encoded record carves anything (at least one observed column). */
export function tideStoneCarved(data: Uint8Array): boolean {
  for (let i = 0; i < TIDE_STONE_DAYS; i++) if (data[i * 4 + 1] >= TIDE_STONE_STATE.valid) return true;
  return false;
}

/**
 * The UTC days this browser watched the harbour BEFORE `beforeMs` (this visit's own mark never gilds its day), read from
 * the pharosville.reading.v2 visit ring. Never throws: private browsing, SSR, a blocked or corrupt store all read as none.
 */
export function readWatchedDays(
  storage: (() => Pick<Storage, "getItem"> | null | undefined) | null | undefined = () => (typeof localStorage === "undefined" ? null : localStorage),
  beforeMs: number = Date.now(),
): Set<number> {
  const days = new Set<number>();
  try {
    const wire = JSON.parse(storage?.()?.getItem(TIDE_STONE_READING_KEY) ?? "0") as { v?: unknown; marks?: unknown } | null;
    if (wire?.v === 2 && Array.isArray(wire.marks)) for (const m of wire.marks) {
      const at: unknown = Array.isArray(m) ? m[0] : 0;
      if (typeof at === "number" && at > 0 && at < beforeMs) days.add(utcDay(at / 1000));
    }
  } catch {
    days.clear();
  }
  return days;
}

const isoDay = (day: number): string => new Date(day * DAY_S * 1000).toISOString().slice(0, 10);

/**
 * The Tide-Stone's DOM twin (Pharos panel, screen readers): what the stone carves, exactly (the PSI range over the carved
 * days, each methodology break, the watched days, the live column). Stale / unavailable / empty records say so instead
 * of describing water.
 */
export function tideStoneSummary(
  history: TideStoneHistory,
  current: TideStoneCurrent & { score?: number | null | undefined },
  watchedDays?: ReadonlySet<number> | null,
): string {
  const cols = tideStoneColumns(history, current?.score ?? null, watchedDays ?? null, current ?? { fresh: false });
  if (!cols) return `Tide-Stone uncarved: ${current?.fresh ? "no dated PSI observations" : "the PSI record is stale or unavailable"}, so no tide is drawn.`;
  const seen = cols.filter((c) => c.score != null), sc = seen.map((c) => c.score!);
  const out = [`Tide-Stone: PSI ${Math.min(...sc).toFixed(1)} to ${Math.max(...sc).toFixed(1)} on ${seen.length} of ${TIDE_STONE_DAYS} days, ${isoDay(cols[0].day)} to ${isoDay(cols[TIDE_STONE_DAYS - 1].day)} UTC.`];
  let prev: string | null = null;
  for (const c of seen) {
    if (c.methodBreak) out.push(`Gold line: methodology ${prev ?? "unknown"} to ${c.method ?? "unknown"} on ${isoDay(c.day)}, not comparable across it.`);
    prev = c.method;
  }
  const w = cols.filter((c) => c.watched).length;
  if (w) out.push(`${w} watched ${w === 1 ? "day" : "days"} gilded at the head.`);
  const live = cols[TIDE_STONE_DAYS - 1];
  if (live.live) out.push(`Live reading ${live.score!.toFixed(1)} is the rightmost column.`);
  return out.join(" ");
}

// ------------------------------------------------------------------ the woodblock patch

/** A GLSL vec3 literal of a linear colour. */
export const glslVec3 = (c: readonly number[]): string => `vec3(${c.map((v) => v.toFixed(4)).join(",")})`;
const v3 = glslVec3;

/** The three hb_wb_arch anchors every carved program patches (WOODBLOCK_FRAG). */
export const WB_ARCH_ANCHORS = {
  decl: "uniform float uWbObjectId, uWbInk, uWbThin, uWbGold;",
  albedo: "vec3 albedo = base.rgb;",
  ink: "float oid = vWbObject >= 0.0 ? vWbObject : uWbObjectId;",
} as const;

/**
 * Patches one hb_wb_arch program in place (idempotent by name): `decl` joins the uniform block, `albedo` runs right
 * after the pigment is read (in main's uniform control flow, so its fwidth()s are defined) and must declare `float
 * <groove>`; on full tiers RT1 flips the ink object id where `groove` > 0.5, so the composite strokes the carved lines
 * as keyblock ink. Throws when an anchor is missing (a stale patch must never ship silently).
 */
export function patchWoodblockArch(mat: THREE.ShaderMaterial, p: { name: string; decl: string; albedo: string; groove: string }): THREE.ShaderMaterial {
  if (mat.userData.wbCarved === p.name) return mat;
  const src = mat.fragmentShader;
  const a = WB_ARCH_ANCHORS;
  if ([a.decl, a.albedo, a.ink].some((anchor) => src.split(anchor).length !== 2)) throw new Error(`${p.name}: woodblock arch anchors missing`);
  mat.fragmentShader = src
    .replace(a.decl, `${a.decl}\n${p.decl}`)
    .replace(a.albedo, `${a.albedo}\n${p.albedo}`)
    .replace(a.ink, `${a.ink}\n  oid = mix(oid, oid > 127.5 && oid < 253.5 ? oid - 1.0 : oid + 1.0, step(0.5, ${p.groove}));`);
  mat.name = p.name;
  mat.userData.wbCarved = p.name;
  mat.needsUpdate = true;
  return mat;
}

const wet = linearOf(TIDE_STONE_INKS.wet), ink = linearOf(TIDE_STONE_INKS.ink), gilt = linearOf(TIDE_STONE_INKS.gilt);

/**
 * The Tide-Stone's GLSL: uniforms + hbTideStone() (declarations) and the call (albedo stage). Per day column c (x = u·30):
 * the wet wash under the recorded tide (one pixel soft, a cool slate-limestone), the carved sumi waterline (thicker on
 * the live column) and its riser to the previous day's level, the day notches at the foot, then the antique-gold
 * hair-lines of a methodology break (full height, the column's left edge) and of a watched day (at the head). `near`
 * drops the per-column strokes once a column is narrower than ~3 px, `lk` the lines once the stone is shorter than
 * ~20 px; every fwidth is taken before any data-driven mix (uniform control flow). Shipped compact (no comments, the
 * constants inlined: 30 days = TIDE_STONE_DAYS, 32 texels = TIDE_STONE_TEXELS, the wash darkens the stone to 0.66 and
 * pulls it 0.62 toward TIDE_STONE_INKS.wet at 0.9 cover) for the bundle budget.
 */
export const TIDE_STONE_GLSL = {
  decl: /* glsl */ `
uniform sampler2D uTideTex;
uniform float uTideOn;
vec4 hbTideDay(float c){return texture(uTideTex,vec2((clamp(c,0.0,29.0)+0.5)/32.0,0.5));}
vec3 hbTideStone(vec3 a,vec2 uv,out float g){
vec2 t=clamp(uv,0.0,1.0);
float x=t.x*30.0,px=max(fwidth(x),1e-4),py=max(fwidth(t.y),1e-4),c=min(floor(x),29.0),fx=x-c;
vec4 d=hbTideDay(c),p=hbTideDay(c-1.0);
float on=clamp(uTideOn,0.0,1.0),ok=step(0.25,d.g)*on,pok=step(0.25,p.g)*step(0.5,c)*on;
float near=1.0-smoothstep(0.25,0.5,px),lk=1.0-smoothstep(0.03,0.08,py),lv=d.r;
a=mix(a,mix(a*0.66,${v3(wet)},0.62),ok*(1.0-smoothstep(lv-py,lv+py,t.y))*0.9);
float lw=max(py*mix(1.1,1.9,d.a),0.006);
float ln=ok*lk*(1.0-smoothstep(lw,lw+py,abs(t.y-lv)));
float rs=ok*pok*lk*near*step(min(lv,p.r)-lw,t.y)*step(t.y,max(lv,p.r)+lw)*(1.0-smoothstep(1.1*px,2.1*px,fx));
float nt=on*near*(1.0-step(0.06,t.y))*(1.0-smoothstep(0.6*px,1.6*px,fx));
g=max(ln,rs);
a=mix(a,${v3(ink)},max(g,nt*0.8)*0.9);
float bk=step(0.75,d.g)*ok*(1.0-smoothstep(0.5*px,1.3*px,fx));
float sn=step(0.5,d.b)*on*near*step(0.84,t.y)*step(t.y,0.97)*(1.0-smoothstep(0.5*px,1.3*px,abs(fx-0.5)));
return mix(a,${v3(gilt)},max(bk,sn)*0.9);
}
`,
  albedo: /* glsl */ `  float tideGroove = 0.0;
  albedo = hbTideStone(albedo, vWbUv, tideGroove);`,
  groove: "tideGroove",
} as const;

/**
 * The live Tide-Stone binding: its 32×1 data texture and the patched program's uniforms. `update()` re-encodes only when
 * an input changed (no per-frame allocation); `uTideOn` eases in/out (snaps under reduced motion).
 */
export class TideStone {
  readonly data = new Uint8Array(TIDE_STONE_TEXELS * 4);
  readonly texture: THREE.DataTexture;
  readonly uniforms = { uTideTex: { value: null as unknown as THREE.Texture }, uTideOn: { value: 0 } };
  private target = 0;
  /** The inputs of the last encoding (compared field by field: no per-frame allocation). */
  private key: unknown[] = [];
  private material: THREE.ShaderMaterial | null = null;
  private owner: { release?(mat: THREE.ShaderMaterial | null | undefined): void } | null = null;
  /** The live inputs update() last read (the DOM twin reads the same). */
  private readonly cur: TideStoneCurrent = { fresh: false, atSec: null, methodologyVersion: null };
  private history: TideStoneHistory = null;
  private score: number | null = null;
  private watched: Set<number> | null = null;

  /**
   * Binds the Pharos's `tide_stone` mesh (already on its hb_wb_arch program): its own program (same pigment, object id
   * and pattern ids, WoodblockMaterials key "pharos-tide-stone") patched into hb_wb_tidestone; the flat plaque, 0.22 m
   * proud of the battered wall, casts no shadow of its own; the days this browser watched BEFORE `visitStartMs` (its own
   * mark, saved later in the visit, never gilds today) are read once. Null when the mesh is not on an hb_wb_arch program.
   */
  static attach(mats: { surface(kind: "arch", opts: WoodblockSurfaceOptions): THREE.ShaderMaterial; release?(mat: THREE.ShaderMaterial | null | undefined): void }, o: THREE.Object3D,
    visitStartMs: number = typeof performance !== "undefined" && performance.timeOrigin > 0 ? performance.timeOrigin : Date.now()): TideStone | null {
    const mesh = o as THREE.Mesh;
    const cur = mesh.isMesh && !Array.isArray(mesh.material) ? (mesh.material as THREE.ShaderMaterial) : null;
    if (!cur?.uniforms?.uWbBase || !cur.defines || !("WB_ARCH" in cur.defines)) return null;
    const ts = new TideStone();
    ts.owner = mats;
    mesh.material = ts.bind(mats.surface("arch", {
      key: "pharos-tide-stone", base: cur.uniforms.uWbBase.value as THREE.Color, objectId: cur.uniforms.uWbObjectId?.value as number | undefined,
      patternAttr: "WB_PATTERN_ATTR" in cur.defines, side: cur.side,
    }));
    mesh.castShadow = false;
    ts.watched = readWatchedDays(undefined, visitStartMs);
    return ts;
  }

  /** Per frame: the stability record is carved only while its truth is current (anything else: the dry blank stone). */
  update(dt: number, model: TideStoneModel | null | undefined, stability?: TideStonePayload | null | undefined, reduced = false): void {
    const c = this.cur, psi = model?.readings?.psi, s = psi?.score;
    const hist = stability !== undefined ? (stability?.history ?? null) : (model?.readings?.psiArchive ?? null);
    const hasRecord = stability !== undefined ? !!stability : (Array.isArray(hist) && hist.length > 0) || (typeof s === "number" && Number.isFinite(s));
    c.fresh = model?.truth?.stability?.state === "current" && hasRecord;
    c.atSec = psi?.computedAt ?? null;
    c.methodologyVersion = stability !== undefined
      ? (stability?.current?.methodologyVersion ?? stability?.methodology?.version ?? null)
      : (psi?.methodologyVersion ?? null);
    this.score = typeof s === "number" && Number.isFinite(s) ? s : null;
    this.history = hist;
    this.set(this.history, c.fresh ? this.score : null, this.watched, c);
    this.step(dt, reduced);
  }

  /** The DOM twin of what the stone carves right now (tideStoneSummary). */
  text(): string { return tideStoneSummary(this.history, { ...this.cur, score: this.cur.fresh ? this.score : null }, this.watched); }

  constructor() {
    const tex = new THREE.DataTexture(this.data, TIDE_STONE_TEXELS, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.magFilter = tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.name = "hb_tidestone_record";
    tex.needsUpdate = true;
    this.texture = tex;
    this.uniforms.uTideTex.value = tex;
  }

  /** Turns `mat` (an hb_wb_arch program owned by WoodblockMaterials) into hb_wb_tidestone, bound to this record. */
  bind(mat: THREE.ShaderMaterial): THREE.ShaderMaterial {
    patchWoodblockArch(mat, { name: TIDE_STONE_PROGRAM, ...TIDE_STONE_GLSL });
    Object.assign(mat.uniforms, this.uniforms);
    this.material = mat;
    return mat;
  }

  /** Re-encodes when the record, the live score, the truth or the watched days changed. True when it re-encoded. */
  set(history: TideStoneHistory, currentScore: number | null | undefined, watched: ReadonlySet<number> | null,
    current: TideStoneCurrent): boolean {
    const k = this.key;
    if (k.length && Object.is(k[0], history) && Object.is(k[1], currentScore) && Object.is(k[2], watched) && k[3] === current.fresh
      && Object.is(k[4], current.atSec) && Object.is(k[5], current.methodologyVersion)) return false;
    this.key = [history, currentScore, watched, current.fresh, current.atSec, current.methodologyVersion];
    encodeTideStoneHistory(history, currentScore, watched, current, this.data);
    this.texture.needsUpdate = true;
    this.target = tideStoneCarved(this.data) ? 1 : 0;
    return true;
  }

  /** Eases the carving in / out (0.6 s), snapping under reduced motion. */
  step(dt: number, reduced: boolean): void {
    const u = this.uniforms.uTideOn;
    if (reduced || !(dt > 0)) { if (reduced) u.value = this.target; return; }
    const k = 1 - Math.exp(-Math.min(dt, 0.1) / 0.6);
    u.value += (this.target - u.value) * k;
    if (Math.abs(this.target - u.value) < 1e-3) u.value = this.target;
  }

  get carved(): boolean { return this.target > 0; }
  get program(): THREE.ShaderMaterial | null { return this.material; }

  dispose(): void {
    this.texture.dispose();
    if (this.owner?.release) this.owner.release(this.material);
    else this.material?.dispose();
    this.material = null;
    this.owner = null;
  }
}
