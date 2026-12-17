import { useMemo, useRef, type RefObject } from "react";
import { isCoreBoat } from "../model/types";
import { cullLabels, type LabelBox } from "./cull";
import { useFrame, useFrameWrite, usePresence, useStore, useUISlice } from "./hooks";
import { getLayout, isArchipelago, sameHit, type PickHit, type ScreenPoint } from "./services";
import { devicePx, overlaps, setStyle, useMeasurements } from "./measurements";
import { archipelagoIslands, chainIslands, ZONE_PANEL } from "./places";
import { money } from "./format";
import { crestInk, portLabel, selectPlace, setPieceCenter, SET_PIECES, shortPort } from "./PortolanStrip";
import type { HarbourUIStore } from "./store";
import type { HarbourLayout, IslandV3 } from "../layout/types";

type Kind = "island" | "zone" | "landmark" | "boat";
interface ChartLabel {
  key: string; text: string; figure?: string | undefined; kind: Kind; hit: PickHit; label: string;
  /** World anchor (x, y, z) for places picking does not tag; else the hit's own tag anchor. */
  at?: [number, number, number];
  /** The sea lettering's zone id: while the water carries the name, the slip stands down (one name per object). */
  zone?: string;
  /**
   * An outer island's coast (its main land's outer ring, at the waterline): each frame the cartouche pins to whichever
   * of these stands highest on screen, wherever the rose points, so the slip hangs over open water beyond the rim.
   */
  rim?: Array<[number, number, number]> | undefined;
  /** The island's summit: the slip also clears it, should the hill stand above the rim on screen. */
  peak?: [number, number, number] | undefined;
  /** An island's crest pigment (crestInk: scarlet-safe, mineral), engraved as a lozenge before its name. */
  crest?: string | undefined;
}

/**
 * The engraved crest lozenge an island cartouche wears before its name: a 7 px diamond in the chain's mineral crest
 * ink, rimmed by a hairline of the slip's own ink (decorative: the name and the aria-label carry the meaning).
 */
export function CrestLozenge({ ink }: { ink: string }) {
  return (
    <svg className="hb-label-crest" width="7" height="7" viewBox="0 0 8 8" aria-hidden="true" focusable="false" style={{ alignSelf: "center", flex: "none" }}>
      <path d="M4 .6 7.4 4 4 7.4.6 4Z" fill={ink} stroke="currentColor" strokeWidth=".9" strokeLinejoin="miter" />
    </svg>
  );
}

/**
 * The outer-island leader's pinhead: a 4 px crest-ink diamond set inside the leader's paper ring, where it meets the
 * coast (the leader's own transform turns it with the line). Above the ring (z 1), centred on the leader's bottom end.
 */
export function PinDiamond({ ink }: { ink: string }) {
  return (
    <svg width="4" height="4" viewBox="0 0 4 4" aria-hidden="true" focusable="false" style={{ position: "absolute", left: "-1.5px", bottom: "-2px", zIndex: 1 }}>
      <path d="M2 .25 3.75 2 2 3.75.25 2Z" fill={ink} />
    </svg>
  );
}

/** Atlas: the islands letter themselves once the chart is past this share of its Atlas tilt (camera-rig atlasMix). */
const ATLAS_MIX = 0.45;
/** An island cartouche hangs this far over its shore pin, on a fine sumi leader (22–34 px) to the pin. */
export const ISLAND_LIFT = 28;
/** An outer island's slip also stands this far clear above its summit on screen, its leader never past MAX_LIFT. */
const PEAK_CLEAR = 8, MAX_LIFT = 34;
/** The waterline height (m) the rim pins stand at, and the quay height the Ethereum pin stands at. */
const RIM_Y = 1, QUAY_Y = 6;

/** The polygon's (x, z) shoelace area, unsigned. */
const area = (ring: ReadonlyArray<readonly [number, number] | readonly number[]>) => {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a) / 2;
};

/** The island's main coast (its largest land's outer ring) as waterline points: the candidates for its shore pin. */
export function islandRim(isl: IslandV3): Array<[number, number, number]> {
  let best: IslandV3["land"][number]["outer"] | null = null, most = -1;
  for (const p of isl.land) {
    if (!p || !Array.isArray(p.outer) || p.outer.length < 3) continue;
    const a = area(p.outer);
    if (a > most) { most = a; best = p.outer; }
  }
  return (best ?? []).map((v) => [v[0], RIM_Y, v[1]]);
}

/**
 * A chain's marina shoreline: the middle of its pier's quays (where the fingers leave the land), else the fingers'
 * roots. Null when the layout names no pier for the chain.
 */
export function marinaShore(L: HarbourLayout, chain: string): [number, number, number] | null {
  const pier = L.piers.find((p) => p.chain === chain);
  if (!pier) return null;
  const quays = pier.segments.filter((g) => g.kind === "quay");
  const pts = quays.length ? quays.map((g) => [(g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2]) : pier.segments.filter((g) => g.kind === "finger").map((g) => g.a);
  if (!pts.length) return null;
  const x = pts.reduce((t, q) => t + q[0], 0) / pts.length, z = pts.reduce((t, q) => t + q[1], 0) / pts.length;
  return [x, QUAY_Y, z];
}

/** Of the projected points, the visible one standing highest on screen (least y), written to `out`; else null. */
export function highestOnScreen(points: ReadonlyArray<ScreenPoint | null>, out: ScreenPoint): ScreenPoint | null {
  let found = false;
  for (const q of points) {
    if (!q?.visible || (found && q.y >= out.y)) continue;
    out.x = q.x; out.y = q.y; out.visible = true; found = true;
  }
  return found ? out : null;
}

/** Where an outer island's cartouche stands this frame: its box's top-left, the shore pin it hangs from, and the side. */
export interface CartoucheSpot { x: number; y: number; pinX: number; pinY: number; /** Hung below the coast, its leader running up. */ below: boolean }

/** The cartouche stays this far (px) inside the viewport (as the cull does) and this far from occupied overlays. */
const EDGE = 4, CLEAR = 6;

/**
 * An outer island's cartouche spot (box w × h) against its projected rim. By default it hangs `lift` px over the coast
 * point standing highest on screen (clear of the summit). Where that box meets an occupied overlay (the corner mark,
 * an open sheet, the hover tag) or the viewport's edge, it is never simply culled: it slides aside along the same pin
 * on an angled leader; else it hangs over the highest rim point that does clear; else it flips below the coast's lowest
 * point on screen, its leader running up. Only when every spot is blocked does it keep the default (and the cull drops
 * it). Null when no rim point is on screen.
 */
export function placeCartouche(rim: ReadonlyArray<ScreenPoint | null>, w: number, h: number, vp: { w: number; h: number },
  occupied: readonly LabelBox[], out: CartoucheSpot, peakY: number | null = null, lift = ISLAND_LIFT): CartoucheSpot | null {
  const liftAt = (y: number) => (peakY == null ? lift : Math.min(MAX_LIFT, Math.max(lift, y - peakY + PEAK_CLEAR)));
  const fits = (x: number, y: number) => x >= EDGE && y >= EDGE && x + w <= vp.w - EDGE && y + h <= vp.h - EDGE
    && !occupied.some((o) => o.visible && x < o.x + o.w + CLEAR && x + w + CLEAR > o.x && y < o.y + o.h + CLEAR && y + h + CLEAR > o.y);
  const set = (x: number, y: number, pin: ScreenPoint, below: boolean) => { out.x = x; out.y = y; out.pinX = pin.x; out.pinY = pin.y; out.below = below; return out; };
  let top: ScreenPoint | null = null, low: ScreenPoint | null = null;
  for (const q of rim) {
    if (!q?.visible) continue;
    if (!top || q.y < top.y) top = q;
    if (!low || q.y > low.y) low = q;
  }
  if (!top || !low) return null;
  // 1. over the highest coast point, then slid aside on the same pin (an angled leader)
  const y0 = top.y - h - liftAt(top.y);
  for (const dx of [0, w / 2 + 12, -(w / 2 + 12), w, -w]) {
    const x = top.x - w / 2 + dx;
    if (fits(x, y0)) return set(x, y0, top, false);
  }
  // 2. over the highest coast point whose own spot clears
  let best: ScreenPoint | null = null;
  for (const q of rim) {
    if (!q?.visible || (best && q.y >= best.y)) continue;
    if (fits(q.x - w / 2, q.y - h - liftAt(q.y))) best = q;
  }
  if (best) return set(best.x - w / 2, best.y - h - liftAt(best.y), best, false);
  // 3. flipped below the coast's lowest point on screen, the leader running up to it
  const yb = low.y + lift;
  for (const dx of [0, w / 2 + 12, -(w / 2 + 12)]) {
    const x = low.x - w / 2 + dx;
    if (fits(x, yb)) return set(x, yb, low, true);
  }
  return set(top.x - w / 2, y0, top, false);
}

/**
 * The leader's CSS transform and length from the slip to its pin: it leaves the slip's bottom centre (CSS: top 100%,
 * 1 px down), or its top centre when the slip hangs below, and runs straight to the pin, rotated about that end.
 */
export function leaderGeometry(box: Pick<LabelBox, "x" | "y" | "w" | "h">, pinX: number, pinY: number, below: boolean): { length: number; transform: string } {
  const ox = box.x + box.w / 2, oy = below ? box.y : box.y + box.h + 1;
  const dx = pinX - ox, dy = pinY - oy, length = Math.max(0, Math.hypot(dx, dy) - 1);
  if (!below && Math.abs(dx) < 0.5) return { length: Math.max(0, dy - 1), transform: "none" };
  // rotated about its own centre (the CSS default), then moved so its top end sits on the slip's edge
  const th = Math.atan2(-dx, dy), half = length / 2;
  const tx = -half * Math.sin(th), ty = (below ? -(box.h + 1) : 0) - half + half * Math.cos(th);
  return { length, transform: `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) rotate(${th.toFixed(4)}rad)` };
}

/** The tier the camera stands in: the Atlas letters its islands, the Passage keeps its ma, the Waterline is cinema. */
function tierOf(store: HarbourUIStore, waterlineCut: number): "atlas" | "passage" | "waterline" {
  const rig = store.ctx.rig;
  if (!rig?.hasAltitudeCurve) return "passage";
  if (rig.atlasMix > ATLAS_MIX) return "atlas";
  return rig.distance < waterlineCut ? "waterline" : "passage";
}

/** Project a world point through picking's own projection (a PickHit `at` anchor; picking lifts it by 3 m). */
const project = (store: HarbourUIStore, at: [number, number, number], out: ScreenPoint) =>
  store.picking.screenPosition({ kind: "harbour", id: "", at: [at[0], at[1] - 3, at[2]] }, out);

/**
 * The chart's names, altitude-intelligent (Phase W1):
 *  - Atlas (atlasMix > 0.45): the eight chain islands wear whisper-quiet engraved cartouches by default (italic serif
 *    name and a hairline supply figure, `Ethereum · $128B`, on a fine sumi leader to the shore); Names (C) adds the
 *    sea zones, the civic set-pieces and the largest ships.
 *  - Passage: silence by default (the central ma); Names letters the visible landmarks, harbours and top ships.
 *  - Waterline: pure cinema; the hover tag names what the pointer rests on.
 * Read from the v3 layout (`islands`, `labels`, `bridges`), never from label text: an island's hit is its chain, a sea
 * zone's its panel id. Each name is a real button (it selects the place and flies there), collision-culled in priority
 * order (Pharos, islands, sea zones, set-pieces, ships) and kept clear of open sheets and the hover tag. Older layouts
 * keep their landmark and pier names under Names.
 */
export function ChartLabels({ overlays, tagBox }: { overlays?: RefObject<LabelBox[]>; tagBox?: RefObject<LabelBox> }) {
  const chartMode = useUISlice((s) => s.chartMode);
  const model = useUISlice((s) => s.model);
  const store = useStore();
  const archipelago = isArchipelago(store.ctx);
  const [mounted, shown] = usePresence(chartMode || archipelago, 220);
  const { labels, waterlineCut } = useMemo(() => buildLabels(store, model), [store, model]);

  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const leaders = useRef<Array<HTMLElement | null>>([]);
  const pts = useRef<ScreenPoint[]>([]);
  const rimPts = useRef<ScreenPoint[]>([]);
  const spots = useRef<CartoucheSpot[]>([]);
  const peakPt = useRef<ScreenPoint>({ x: 0, y: 0, visible: false });
  const feet = useRef<ScreenPoint[]>([]);
  const boxes = useRef<LabelBox[]>([]);
  const measurements = useMeasurements();
  const kept = useRef<boolean[]>([]);

  useFrame(() => {
    if (!mounted) return;
    const vp = { w: innerWidth, h: innerHeight };
    const { hover, selected, chartMode: names } = store.getSnapshot();
    const tier = tierOf(store, waterlineCut);
    const lettered = store.ctx.services.get("identity")?.labels, distance = store.ctx.rig.distance;
    const occupied = [...(overlays?.current ?? []), ...(tagBox ? [tagBox.current] : [])];
    for (let i = 0; i < labels.length; i++) {
      const l = labels[i], el = refs.current[i];
      const pt = (pts.current[i] ??= { x: 0, y: 0, visible: false });
      const box = (boxes.current[i] ??= { x: 0, y: 0, w: 0, h: 0, visible: false });
      const wanted = tier === "waterline" ? false : tier === "atlas" ? l.kind === "island" || names : names;
      if (!wanted) { box.visible = false; continue; }
      let p = l.at ? project(store, l.at, pt) : store.picking.screenPosition(l.hit, pt);
      const lift = l.kind === "boat" ? 10 : l.kind === "island" ? ISLAND_LIFT : 0;
      const { w, h } = measurements.get(el);
      const spot = (spots.current[i] ??= { x: 0, y: 0, pinX: 0, pinY: 0, below: false });
      let placed: CartoucheSpot | null = null;
      if (l.rim?.length) {
        // pin to the coast's highest point on screen, the slip hanging over the water beyond it (clear of the summit),
        // else to a spot clear of the chrome and the viewport's edge (placeCartouche), never simply culled
        const shots = l.rim.map((v, k) => project(store, v, (rimPts.current[k] ??= { x: 0, y: 0, visible: false })));
        const top = l.peak ? project(store, l.peak, peakPt.current) : null;
        placed = placeCartouche(shots, w, h, vp, occupied, spot, top?.visible ? top.y : null);
        if (placed) { pt.x = placed.pinX; pt.y = placed.pinY; pt.visible = true; p = pt; }
      }
      // the hover tag already names this target: one name per object
      let visible = !!p?.visible && w > 0 && !sameHit(l.hit, hover) && !sameHit(l.hit, selected);
      // so does the sea's own lettering (D18), the chart's convention for its zones: while the print is past half ink
      // at this zoom (its fade band), the zone's chart name stands down
      const fade = l.zone ? lettered?.find((s) => s.id === l.zone)?.fade : undefined;
      if (fade && distance > (fade[0] + fade[1]) / 2 && distance < (fade[2] + fade[3]) / 2) visible = false;
      if (visible && l.kind === "boat") {
        // a boat label must point at a hull you can see: off-screen or behind the town, it stands down
        const foot = store.picking.waterline(l.hit.id, (feet.current[i] ??= { x: 0, y: 0, visible: false }));
        visible = !!foot?.visible && !store.picking.hidden(l.hit.id);
      }
      box.w = w; box.h = h; box.visible = visible;
      if (placed) { box.x = placed.x; box.y = placed.y; }
      else { box.x = (p?.x ?? 0) - w / 2; box.y = (p?.y ?? 0) - h - lift; spot.below = false; }
      if (l.kind === "island") { const foot = (feet.current[i] ??= { x: 0, y: 0, visible: false }); foot.x = p?.x ?? 0; foot.y = p?.y ?? 0; foot.visible = visible; }
    }
    for (const box of boxes.current.slice(0, labels.length)) {
      if (box.visible && occupied.some((overlay) => overlay.visible && overlaps(box, overlay, 6))) box.visible = false;
    }
    kept.current = cullLabels(boxes.current.slice(0, labels.length), 6, vp);
  });

  useFrameWrite(() => {
    if (!mounted) return;
    const keep = kept.current;
    for (let i = 0; i < labels.length; i++) {
      const el = refs.current[i], b = boxes.current[i];
      if (!el || !b) continue;
      const on = keep[i] ? "true" : "false";
      if (el.dataset.on !== on) el.dataset.on = on;
      if (!keep[i]) continue;
      setStyle(el, "transform", `translate3d(${devicePx(b.x)}px, ${devicePx(b.y)}px, 0)`);
      const lead = leaders.current[i], foot = feet.current[i];
      if (lead && foot && labels[i].kind === "boat") setStyle(lead, "height", `${Math.max(0, foot.y - (b.y + b.h) - 1).toFixed(1)}px`);
      else if (lead && foot && labels[i].kind === "island") {
        // straight to the pin: plumb under the slip by default, angled when it slid aside, running up when it hangs below
        const g = leaderGeometry(b, foot.x, foot.y, spots.current[i]?.below ?? false);
        setStyle(lead, "height", `${g.length.toFixed(1)}px`);
        setStyle(lead, "transform", g.transform);
      }
    }
  });

  if (!mounted) return null;
  return (
    <div className="hb-labels hb-fade" data-shown={shown} role="group" aria-label="Chart names">
      {labels.map((l, i) => (
        <button type="button" key={l.key} ref={(el) => {
          if (refs.current[i] !== el) measurements.forget(refs.current[i]);
          refs.current[i] = el;
        }} className="hb-label" data-kind={l.kind} data-on="false" aria-label={l.label}
          onClick={() => (l.kind === "boat" ? store.select(l.hit) : selectPlace(store, l.hit))}>
          {l.crest && <CrestLozenge ink={l.crest} />}
          <span className="hb-label-name">{l.text}</span>
          {l.figure && <span className="hb-label-fig hb-num">{l.figure}</span>}
          {(l.kind === "boat" || l.kind === "island") && (
            <i className="hb-label-leader" aria-hidden="true" ref={(el) => { leaders.current[i] = el; }}>
              {l.crest && l.rim?.length ? <PinDiamond ink={l.crest} /> : null}
            </i>
          )}
        </button>
      ))}
    </div>
  );
}

/** The chart's names in priority order, from the installed layout and the model (exported for the cartouche gate). */
export function buildLabels(store: HarbourUIStore, model: ReturnType<HarbourUIStore["getSnapshot"]>["model"]): { labels: ChartLabel[]; waterlineCut: number } {
  const L = store.ctx ? getLayout(store.ctx) : null;
  const out: ChartLabel[] = [];
  const presets = L?.camera?.presets ?? {};
  const wl = presets.waterline?.distance, ps = (presets.passage ?? presets.heart)?.distance;
  const waterlineCut = wl && ps ? Math.sqrt(wl * ps) : 0;
  const raw = L?.labels ?? [];

  // priority: the Pharos, then the chain islands, then the sea zones, the set-pieces, the top ships, other landmarks
  const pharos = L?.landmarks.find((l) => l.id === "pharos");
  if (pharos) out.push({ key: "pharos", text: "The Pharos", kind: "landmark", hit: { kind: "landmark", id: "pharos" }, label: "The Pharos" });

  if (L?.version === 3) {
    const harbourAnchor = new Map(raw.filter((l) => l.kind === "harbour").map((l) => [l.id, l.anchor]));
    const slug = (c: string) => c.toLowerCase().replace(/\s+/g, "-");
    // the islands' supply is the stablecoin register's: its freshness is spoken in every cartouche's name (never read
    // as current when it is not), as the Portolan Strip's ports say it
    const supply = model?.truth.stablecoins?.state ?? "unavailable";
    for (const isl of chainIslands(L)) {
      const chain = isl.chain!, h = model?.harbours.find((x) => x.chain === chain);
      const centre: [number, number, number] = [isl.center[0], isl.maxElevation + 4, isl.center[1]];
      let at = centre, rim: ChartLabel["rim"], peak: ChartLabel["peak"];
      if (isl.id === "civic-acropolis") {
        // the civic island is Ethereum's: its name pins to the marina's quay (where the piers leave the shore), leaving
        // the acropolis its own and never floating in the open water beyond the pierheads
        const water = harbourAnchor.get(`harbour-${slug(chain)}`);
        at = marinaShore(L, chain) ?? (water ? [water[0], 10, water[2]] : centre);
      } else {
        // an outer island's name hangs beyond its coast, pinned to the rim, never on its piers or pines
        rim = islandRim(isl);
        peak = [isl.center[0], isl.maxElevation, isl.center[1]];
      }
      out.push({ key: `island:${chain}`, text: shortPort(chain), figure: h ? money(h.supplyUsd) : undefined, kind: "island", at, rim, peak, crest: crestInk(chain),
        hit: { kind: "harbour", id: chain }, label: h ? portLabel({ chain, supplyUsd: h.supplyUsd, share: h.share, visitors: h.visitors }, supply) : `${chain} harbour` });
    }
    for (const z of raw) {
      if (z.kind === "harbour" || z.kind === "landmark" || z.kind === "pier") continue;
      const id = ZONE_PANEL[z.kind] ?? z.id;
      out.push({ key: `zone:${z.id}`, text: z.text, kind: "zone", zone: z.id, at: [z.anchor[0], 2, z.anchor[2]], hit: { kind: "landmark", id }, label: z.text });
    }
    for (const [id, piece] of Object.entries(SET_PIECES)) {
      if (id === "pharos-crag") continue; // the crag carries the Pharos's own name
      const c = setPieceCenter(store, id);
      if (!c) continue;
      const isl = archipelagoIslands(L).find((i) => i.id === piece.island);
      out.push({ key: `set:${id}`, text: piece.name, kind: "landmark", at: [c[0], (isl?.maxElevation ?? 30) + 6, c[2]], hit: { kind: "landmark", id }, label: piece.name });
    }
  } else {
    // v1 / v2: piers name their chain by the layout's pier record, never by the label's text
    for (const p of raw.filter((l) => l.kind === "pier")) {
      const chain = L?.piers.find((x) => x.id === p.id)?.chain;
      if (chain) out.push({ key: p.id, text: p.text, kind: "island", at: [p.anchor[0], p.anchor[1] + 1, p.anchor[2]], hit: { kind: "harbour", id: chain }, label: `${chain} harbour` });
    }
  }
  for (const b of (model?.boats ?? []).filter((x) => isCoreBoat(x) && x.state !== "wrecked").slice(0, 10)) {
    out.push({ key: b.id, text: b.symbol, kind: "boat", hit: { kind: "boat", id: b.id }, label: `${b.symbol} · ${b.name}` });
  }
  for (const l of raw) {
    if (l.kind !== "landmark" || l.id === "pharos" || l.id.startsWith("hamlet-")) continue;
    out.push({ key: l.id, text: l.text, kind: "landmark", zone: l.id, hit: { kind: "landmark", id: l.id }, label: l.text });
  }
  return { labels: out, waterlineCut };
}
