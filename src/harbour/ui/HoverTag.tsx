import type { LabelBox } from "./cull";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { boatFact, harbourFact, landmarkFact, LAUNCH_HOVER, wreckFact } from "./facts";
import { deadSummaries, FAMILIES } from "../model/obituary";
import { placeName } from "./places";
import { expectedLabel, PHASE_NAME, yardCoins } from "./yard";
import { useFrame, useFrameWrite, usePresence, useStore, useSticky, useUISlice } from "./hooks";
import { getLayout, sameHit, titanName, type PickHit, type ScreenPoint } from "./services";
import { devicePx, setStyle, tagPlacement, useMeasurements } from "./measurements";
import { LANDMARK_ENDPOINT } from "../readings/bind";
import { isTokenizedFund, type EndpointKey, type HarbourModel } from "../model/types";
import type { HarbourUIStore } from "./store";
import { supplyFigure } from "./format";
import { Freshness } from "./bits";
import { isCompactCurrent, observedEmpty, installedData, qualificationCopy } from "./source-state";
import { scarletSafe } from "../fleet/livery";
import { crestInk, SET_PIECES, shortPort } from "./PortolanStrip";
import { money } from "./format";

/** What each civic set-piece's folio opens on. */
const SET_PIECE_HOVER: Record<keyof typeof SET_PIECES, string> = {
  "stroll-garden": "the garden island · open its folio", "pharos-crag": "the beacon's rock · open its folio",
  "civic-acropolis": "the civic terraces · open its folio", "heptastadion-arch": "the arch over the Red Passage · open its folio",
};

/** A coin's crest pigment: its brand through the One Scarlet firewall (a red brand prints as red ochre, never alarm). */
const crestOf = (hex: string | null | undefined): string | null => !hex ? null : /^#[0-9a-f]{6}$/i.test(hex) ? scarletSafe(hex) : hex;

export function hoverSources(hit: PickHit): EndpointKey[] {
  const extraSources: Record<string, EndpointKey> = { "civic-acropolis": "stablecoins", chartroom: "stability", mint: "mintBurn", burn: "mintBurn", "tide-board": "mintBurn", harbourmaster: "chains", "far-ports": "stablecoins", warehouse: "stablecoins", "reserve-anchorage": "stablecoins" };
  const primary = hit.kind === "landmark" ? LANDMARK_ENDPOINT[hit.id as keyof typeof LANDMARK_ENDPOINT] ?? extraSources[hit.id] : undefined;
  return hit.kind === "boat" ? ["stablecoins"] : hit.kind === "harbour" ? ["stablecoins", "chains"]
    : primary === "pegSummary" || primary === "stress" ? [primary, "stablecoins"] : primary ? [primary] : [];
}

/** The tag's name, one fact, badge and crest for a hit: the words the hover tag prints and keyboard stepping announces. */
export function tagText(store: HarbourUIStore, model: HarbourModel | null, hit: PickHit): { name: string; fact: string; badge: string; decorative: boolean; swatch: string | null } {
  let name = "", fact = "", badge = "", decorative = false, swatch: string | null = null;
  if (hit.kind === "boat") {
    const b = store.boat(hit.id);
    if (b) {
      name = b.symbol;
      const w = store.whereaboutsOf(b.id);
      if (isTokenizedFund(b)) {
        badge = "Tokenized fund · not a stablecoin";
        fact = `${supplyFigure(b)} · in Reserve Anchorage`;
      } else {
        badge = titanName(store.ctx, b) ?? "";
        fact = boatFact(b, w).slice(b.symbol.length + 3);
        // a coin launched during this visit sails dressed overall for her first circuit (fleet/bunting.ts)
        if (!b.maiden && store.ctx.services.get("bunting")?.isDressed?.(b.id)) fact += ` · ${LAUNCH_HOVER}`;
        decorative = w.kind === "outing";
      }
      swatch = crestOf(b.brandColor);
    }
  } else if (hit.kind === "wreck") {
    const r = deadSummaries().get(hit.id);
    if (r) {
      name = r.symbol;
      fact = wreckFact(r.id);
      swatch = FAMILIES[r.family].ink;
    }
  } else if (hit.kind === "yard") {
    const c = yardCoins(store.ctx).find((y) => y.id === hit.id);
    if (c) {
      name = c.symbol;
      fact = `on the slips · ${c.phase ? PHASE_NAME[c.phase].toLowerCase() : "phase not stated"}${c.expected ? ` · ${expectedLabel(c.expected)}` : ""}`;
    }
  } else if (hit.kind === "landmark" && SET_PIECES[hit.id]) {
    // a civic set-piece: its chart name and what its folio opens on (decorative: the stage, not a reading)
    name = SET_PIECES[hit.id].name;
    fact = SET_PIECE_HOVER[hit.id] ?? "";
    decorative = true;
  } else if (hit.kind === "landmark") {
    name = placeName(getLayout(store.ctx), hit.id);
    const f = landmarkFact(hit.id, model, store.underWay(), {
      yard: hit.id === "slipway" ? yardCoins(store.ctx).length : undefined,
      roads: hit.id === "the-roads" ? store.boatsInZone("the-roads")?.length : undefined,
    });
    fact = f.fact; decorative = !!f.decorative;
  } else {
    // an island's cartouche: `Solana Harbour · $X.XB · N vessels`, then the office's month (T6: readings.offices; the
    // 30-day figure from the same /api/chains row the panel prints) and the chain's crest pigment
    const h = model?.harbours.find((x) => x.chain === hit.id);
    name = `${h?.piered ? shortPort(hit.id) : hit.id} Harbour`;
    const office = store.ctx.services.get("readings")?.offices?.[hit.id];
    const row = (installedData(store, model, "chains")?.chains ?? []).find((c) => c.name === hit.id);
    const rest = harbourFact(hit.id, model, office, row?.change30dPct).split(" · ").slice(2).join(" · ");
    fact = h ? [`${money(h.supplyUsd)} · ${h.visitors} ${h.visitors === 1 ? "vessel" : "vessels"}`, rest].filter(Boolean).join(" · ") : "harbour";
    if (h?.piered) swatch = crestInk(hit.id);
  }
  return { name, fact, badge, decorative, swatch };
}

/**
 * The chart-paper tag: a printed cartouche (washi slip, double hairline, kento corner ticks) with the name, one fact
 * and, for a ship or a wreck, its mon-crest swatch (the subject's pigment in a double sumi ring), hung from a sumi
 * leader at the object's anchor. Follows the object every engine frame (no lag). The selected subject has its own
 * record, so only tag other hits.
 */
export function HoverTag({ overlayRef }: { overlayRef?: RefObject<LabelBox> | undefined }) {
  const hover = useUISlice((s) => s.hover);
  const selected = useUISlice((s) => s.selected);
  useUISlice((s) => s.tick); // re-render each second: a boat's whereabouts change as it sails
  const shownHit = sameHit(hover, selected) ? null : hover;
  const [mounted, shown] = usePresence(shownHit != null, 160);
  const hit = useSticky(shownHit);
  if (!mounted || !hit || sameHit(hit, selected)) return null;
  return <Tag overlayRef={overlayRef} hit={hit} shown={shown} />;
}

function Tag({ hit, shown, overlayRef }: { overlayRef?: RefObject<LabelBox> | undefined; hit: PickHit; shown: boolean }) {
  const store = useStore();
  const model = useUISlice((s) => s.model);
  const ref = useRef<HTMLDivElement>(null);
  const pt = useRef<ScreenPoint>({ x: 0, y: 0, visible: false });
  const measurements = useMeasurements();
  const placement = useRef({ visible: false, below: false, anchor: "", tag: "" });

  useFrame(() => {
    const el = ref.current;
    if (!el) return;
    const p = store.picking.screenPosition(hit, pt.current);
    const next = placement.current;
    next.visible = !!p?.visible;
    if (overlayRef) overlayRef.current.visible = next.visible && shown;
    if (!p?.visible) return;

    // Read the cached tag dimensions before ANY overlayRef writes in this engine frame.
    const tag = el.firstElementChild as HTMLElement | null;
    const { w, h } = measurements.get(tag);
    const box = tagPlacement(p.x, p.y, w, h, { w: innerWidth, h: innerHeight }, store.tagSpace ?? undefined);
    next.below = box.below;
    if (overlayRef) Object.assign(overlayRef.current, { x: box.left, y: box.top, w, h });
    // both the anchor and the box land on device pixels (the box's offset is snapped from the snapped anchor)
    const ax = devicePx(p.x), ay = devicePx(p.y);
    next.tag = `translate(${devicePx(box.left - ax)}px, ${devicePx(box.top - ay)}px)`;
    next.anchor = `translate3d(${ax}px, ${ay}px, 0)`;
  });

  useFrameWrite(() => {
    const el = ref.current, next = placement.current;
    if (!el) return;
    setStyle(el, "visibility", next.visible ? "" : "hidden");
    if (!next.visible) return;
    const below = String(next.below);
    if (el.dataset.below !== below) el.dataset.below = below;
    const tag = el.firstElementChild as HTMLElement | null;
    if (tag) setStyle(tag, "transform", next.tag);
    setStyle(el, "transform", next.anchor);
  });

  const { name, fact, badge, decorative, swatch } = tagText(store, model, hit);
  useLayoutEffect(() => () => { store.holdHover(false); if (overlayRef) overlayRef.current.visible = false; }, [store, overlayRef]);
  useLayoutEffect(() => {
    measurements.invalidate(ref.current?.firstElementChild as HTMLElement | null);
  }, [measurements, name, fact, badge, swatch]);
  if (!name) return null;
  const sources = hoverSources(hit);
  // a fully covered, current, dated reading folds quietly (in DOM for AT); stale, partial or unavailable always prints
  const loud = sources.filter((source) => !isCompactCurrent(model, source));
  const qualification = hit.kind === "landmark" && hit.id === "pharos" ? qualificationCopy(model) : "";

  return (
    <div ref={ref} onPointerEnter={() => store.holdHover(true)} onPointerLeave={() => store.holdHover(false)} className="hb-tag-anchor hb-fade" data-shown={shown} aria-hidden="true">
      <div className="hb-tag hb-paper hb-cartouche">
        {swatch && <span className="hb-tag-swatch" style={{ "--crest": swatch } as React.CSSProperties} />}
        <span className="hb-tag-name">{name}</span>
        {badge && <span className="hb-pill hb-sc">{badge}</span>}
        {fact && <span className={`hb-tag-fact hb-num${decorative ? " decorative" : ""}`}>{fact}</span>}
        {sources.length > 0 && <div style={{ flexBasis: "100%" }}>{sources.map((source) => <div key={source} className={loud.includes(source) ? undefined : "hb-sr"}><Freshness model={model} source={source} /></div>)}</div>}
        {hit.kind === "landmark" && hit.id === "storm-mast" && model?.readings.stormCones?.count === 0 && <span>{observedEmpty(model, "alerts")}</span>}
        {qualification && <span>{qualification}</span>}
      </div>
      <span className="hb-tag-leader" />
      <span className="hb-tag-pin" />
    </div>
  );
}
