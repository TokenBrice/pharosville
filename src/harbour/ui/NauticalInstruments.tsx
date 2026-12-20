import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Binoculars } from "lucide-react";
import { SoundToggle } from "../audio/SoundToggle";
import { LIGHT_PREVIEW_HOURS, LIGHT_PREVIEW_LABEL, type LightPreset } from "../engine/time-of-day";
import { useFrameWrite, useStore, useUISlice } from "./hooks";
import { ACTIONS, useHarbourAction } from "./KeyList";
import { getLayout, isArchipelago } from "./services";
import type { HarbourUIStore, LoupeNote } from "./store";
import { CHART_LENSES, worldChartLens } from "./picking";
import { lensLegend } from "../fleet/chart-lens";
import type { ProofLens } from "../engine/woodblock-post";

/** The three named altitudes, top of the vernier first. */
const STOPS = [
  { id: "atlas", preset: "atlas", fallback: "overview" },
  { id: "passage", preset: "passage", fallback: "heart" },
  { id: "waterline", preset: "waterline", fallback: null },
] as const;
type Stop = (typeof STOPS)[number]["id"];

/**
 * The Sun–Moon Astrolabe's stops: decorative light only (the clock the sky, sea and lamps read; never a reading). The
 * hours are the engine's own LIGHT_PREVIEW_HOURS, so the label the popover prints is the light the sky holds.
 */
export const LIGHT_STOPS: ReadonlyArray<{ id: LightPreset; label: string; time: string; hour: number | null }> = [
  { id: "live", label: "Live clock", time: "", hour: null },
  { id: "dawn", label: "Dawn", time: "06:20", hour: LIGHT_PREVIEW_HOURS.dawn },
  { id: "noon", label: "High Sun", time: "12:00", hour: LIGHT_PREVIEW_HOURS.noon },
  { id: "dusk", label: "Red Passage Dusk", time: "18:48", hour: LIGHT_PREVIEW_HOURS.dusk },
  { id: "night", label: "Lantern Night", time: "22:00", hour: LIGHT_PREVIEW_HOURS.night },
];
export const LIGHT_PREVIEW_CAPTION = LIGHT_PREVIEW_LABEL;

/** A pinned `?t=` hour (gate frames) the Live clock returns to, captured before the first preview. */
let pinnedBefore: number | null | undefined;
/** The preview in force across remounts (the size gate can unmount the overlay; the clock keeps its pin). */
let previewPreset: LightPreset = "live";

/** Hand the chosen preset/hour to the wiring (the App's callback, or the engine clock) and remember it for a remount. */
function previewLight(store: HarbourUIStore, stop: (typeof LIGHT_STOPS)[number], onLightPreview?: ((hour: number | null) => void) | undefined): void {
  previewPreset = stop.id;
  if (onLightPreview) onLightPreview(stop.hour); else applyLightPreview(store, stop.hour, stop.id);
}

/** Default light wiring: use engine/time-of-day.ts setLightPreview when available, falling back to setHour. */
export function applyLightPreview(store: HarbourUIStore, hour: number | null, preset?: LightPreset): void {
  const tod = store.ctx?.timeOfDay as { pinned?: number | null; setHour?: (h: number | null) => void; setLightPreview?: (p: LightPreset) => void } | undefined;
  if (typeof tod?.setLightPreview === "function") {
    const resolved = preset ?? (LIGHT_STOPS.find((s) => s.hour === hour)?.id ?? (hour == null ? "live" : null));
    if (resolved) { tod.setLightPreview(resolved); return; }
  }
  if (typeof tod?.setHour !== "function") return;
  if (pinnedBefore === undefined) pinnedBefore = tod.pinned ?? null;
  tod.setHour(hour ?? pinnedBefore);
}

/** Log-distance span of the vernier: from the closest stop (or the rig's floor) to the farthest (or its ceiling). */
function useScale(store: HarbourUIStore) {
  const L = getLayout(store.ctx), rig = store.ctx.rig, presets = L?.camera.presets ?? {};
  const at: Partial<Record<Stop, number>> = {};
  for (const s of STOPS) { const p = presets[s.preset] ?? (s.fallback ? presets[s.fallback] : undefined); if (p) at[s.id] = p.distance; }
  const ds = Object.values(at).filter((d): d is number => Number.isFinite(d) && d > 0);
  const lo = Math.log(Math.min(rig.minDistance, ...ds)), hi = Math.log(Math.max(rig.maxDistance, ...ds));
  const t = (d: number) => hi > lo ? Math.min(1, Math.max(0, (Math.log(Math.max(d, 1)) - lo) / (hi - lo))) : 0.5;
  return { at, t, lo, hi };
}

/** Engraved radial ticks from `r1` in to `r0` (or `r30` every `major`th step) every `step`°, skipping `skip`° multiples (0: none). */
const engrave = (step: number, r1: number, r0: number, major: number, r30: number, skip = 0) => Array.from({ length: 360 / step }, (_, i) => i * step)
  .filter((deg) => !skip || deg % skip).map((deg) => {
    const a = deg * Math.PI / 180, s = Math.sin(a), c = -Math.cos(a), r = deg % (step * major) ? r0 : r30;
    return `M${(r1 * s).toFixed(2)} ${(r1 * c).toFixed(2)}L${(r * s).toFixed(2)} ${(r * c).toFixed(2)}`;
  }).join("");
/** The rose's degree steps: a hairline every 10°, longer every 30° (the cardinals and intercardinals keep their own). */
const ROSE_DEGREES = engrave(10, 16.5, 15.4, 3, 14.6, 90);
/** The astrolabe's hours: a hairline each hour, the four quarter-days (00, 06, 12, 18) cut deeper. */
const ASTRO_HOURS = engrave(15, 12.5, 11.7, 6, 10.6);
/** Engraving hairlines: thinner than the rule, on the instruments' own existing classes (no stylesheet change). */
const HAIRLINE = { strokeWidth: 0.35, strokeLinecap: "butt" } as const;

/** The stop nearest the camera's present height (in log distance). */
function nearestStop(at: Partial<Record<Stop, number>>, d: number): Stop | null {
  let best: Stop | null = null, gap = Infinity;
  for (const s of STOPS) { const v = at[s.id]; if (v == null) continue; const g = Math.abs(Math.log(v) - Math.log(Math.max(d, 1))); if (g < gap) { gap = g; best = s.id; } }
  return best;
}

/**
 * The Brass Altitude Vernier, the Compass Rose and their tactile row (bottom-right): a jewel of an instrument rather
 * than a strip of words.
 *  - Vernier (stacked above the rose, both inside one card): three engraved notches (Atlas 3 · Passage 2 · Waterline 1)
 *    across a brass rule, a sliding needle that rides the camera's continuous distance every frame, and the nearest
 *    stop lit (aria-pressed). A notch glides to its altitude; dragging the rule scrubs the height smoothly; as a
 *    slider, ↑/↓ climb and descend. At rest nothing leaves the card; the stops' names hang as tags to its left only
 *    while the dial is hovered or keyboard-focused.
 *  - Compass Rose (36 px): turns with the camera's bearing every frame; dragging it orbits, a press (or N) brings
 *    North back, ←/→ step the orbit.
 *    Vernier and rose both end an Eight Views tour but keep an active Follow: steering round her is not leaving her.
 *  - Names (C), Eight Views (W), Home, Pull a print (P: the museum woodblock plate, an icon-only stamp so the compact
 *    720 × 600 pill never grows), Sound and the 28 px Sun–Moon Astrolabe, whose popover previews the decorative
 *    light only, and says so.
 * Reduced motion: every move is the store's own (a cut), and nothing here animates.
 */
export function NauticalInstruments({ onLightPreview }: { onLightPreview?: ((hour: number | null) => void) | undefined }) {
  const store = useStore();
  const action = useHarbourAction();
  const chartMode = useUISlice((s) => s.chartMode);
  const watching = useUISlice((s) => s.watch != null);
  const loupe = useUISlice((s) => !!s.loupe);
  const archipelago = isArchipelago(store.ctx);
  if (!store.ctx) return null; // a store double without an engine has no camera to steer (nor a sound to toggle)
  return (
    <div className="hb-instruments" role="group" aria-label="Chart instruments">
      {archipelago && <div className="hb-instruments-dial hb-paper">
        <Vernier store={store} />
        <CompassRose store={store} />
        <RailVernier store={store} />
      </div>}
      <div className="hb-instruments-row hb-paper">
        <button type="button" className="hb-instr-btn" aria-label={ACTIONS.names.label} aria-pressed={chartMode} title="Names (C)" onClick={() => action("names")}>
          <svg viewBox="0 0 18 16" width="18" height="16" aria-hidden="true"><path d="M2.5 4.5h13v7h-13z" /><path d="M5 8h8" /><path d="M1 3l1.5 1.5M17 3l-1.5 1.5M1 13l1.5-1.5M17 13l-1.5-1.5" /></svg>
          <span className="hb-instr-word">Names</span><kbd aria-hidden="true">{ACTIONS.names.cap}</kbd>
        </button>
        <button type="button" className="hb-instr-btn" aria-label="Eight Views" aria-pressed={watching} title="Eight Views (W)" onClick={() => action("watch")}>
          <Binoculars aria-hidden="true" strokeWidth={1.25} /><span className="hb-instr-word">Eight Views</span><kbd aria-hidden="true">{ACTIONS.watch.cap}</kbd>
        </button>
        <button type="button" className="hb-instr-btn" aria-label="Reader’s loupe" aria-pressed={loupe} title="Reader’s loupe (or hold Alt over the chart)" onClick={() => store.toggleLoupe()}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="6.5" cy="6.5" r="4.6" /><path d="M10 10l4.2 4.2M4.3 5.2a2.6 2.6 0 0 1 2-1.6" /></svg>
        </button>
        <button type="button" className="hb-instr-btn" aria-label={ACTIONS.home.label} title="Home (H)" onClick={() => action("home")}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2.5 8L8 3l5.5 5M4.5 6.5v6.5h7V6.5" /></svg>
        </button>
        <button type="button" className="hb-instr-btn hb-instr-print" aria-label="Pull a print" title="Pull a print (P)" onClick={() => store.requestPostcard()}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 2.5h10a.5.5 0 0 1 .5.5v10a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z" /><path d="M7 11.5l.45-5h1.1l.45 5M6.6 6.5h2.8M8 4.2v2.3M5 11.5h6" /></svg>
        </button>
        <SoundToggle />
        <PressLenses store={store} />
        <Astrolabe store={store} onLightPreview={onLightPreview} />
      </div>
      <LoupeReadout store={store} />
    </div>
  );
}

/**
 * P2-C the rig's railProgress while riding the Waterline: a delicate engraved vernier under the dial (hidden off the
 * rail), its brass index sliding along ten hairline divisions.
 */
function RailVernier({ store }: { store: HarbourUIStore }) {
  const rig = store.ctx.rig;
  const root = useRef<HTMLDivElement>(null), index = useRef<HTMLSpanElement>(null);
  useFrameWrite(() => {
    const s = (rig as { railProgress?: number | null }).railProgress ?? null, el = root.current;
    if (!el) return;
    if (el.hidden !== (s == null)) el.hidden = s == null;
    if (s == null) return;
    if (index.current) index.current.style.left = `${(s * 100).toFixed(2)}%`;
    const now = String(Math.round(s * 100));
    if (el.getAttribute("aria-valuenow") !== now) el.setAttribute("aria-valuenow", now);
  });
  return (
    <div ref={root} hidden role="progressbar" aria-label="Waterline passage" aria-valuemin={0} aria-valuemax={100}
      style={{ position: "relative", height: 5, margin: "4px 8px 2px", background: "repeating-linear-gradient(90deg, var(--rule) 0 0.5px, transparent 0.5px 10%)", borderTop: "0.5px solid var(--rule)" }}>
      <span ref={index} style={{ position: "absolute", top: -2, width: 1, height: 7, marginLeft: -0.5, background: "var(--brass-ink)" }} />
    </div>
  );
}

const PROOFS: ReadonlyArray<{ id: ProofLens; label: string }> = [
  { id: "full", label: "Full colour" }, { id: "sumi", label: "Sumi-zuri" }, { id: "aizuri", label: "Aizuri-e" },
];

/**
 * P2-C the press and lenses popover: the Chart Lens (Off · Safety Grade · 7d Tide · 24h Flow · Chain Focus), the press
 * proof (Full colour · Sumi-zuri · Aizuri-e) and the opt-in 30 Hz vigil cadence. Every choice is a pressed button and
 * is said once on the polite line.
 */
function PressLenses({ store }: { store: HarbourUIStore }) {
  const [open, setOpen] = useState(false);
  const lens = useUISlice((s) => s.chartLens ?? "off"), proof = useUISlice((s) => s.proofLens ?? "full"), vigil = useUISlice((s) => !!s.vigil);
  const root = useRef<HTMLSpanElement>(null), btn = useRef<HTMLButtonElement>(null);
  const popId = useId(), legendId = useId();
  const worldLens = worldChartLens(lens);
  const legendRows = worldLens ? lensLegend(worldLens) : null;
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  return (
    <span ref={root} className="hb-astrolabe-wrap"
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); btn.current?.focus({ preventScroll: true }); } }}>
      <button ref={btn} type="button" className="hb-instr-btn" aria-label="Lenses and press" aria-expanded={open} aria-controls={open ? popId : undefined}
        title="Chart lens, press proof and vigil" onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2.5 4.5h11v7h-11z" /><path d="M5 4.5V2.5h6v2M5.5 8h5" /></svg>
      </button>
      {open && (
        <div id={popId} className="hb-astrolabe-pop hb-paper hb-neat" role="group" aria-label="Lenses and press">
          <p className="hb-sc">Chart lens</p>
          {CHART_LENSES.map((l) => <button key={l.id} type="button" aria-pressed={lens === l.id} aria-describedby={legendRows && lens === l.id ? legendId : undefined} onClick={() => store.setChartLens(l.id)}><span>{l.label}</span></button>)}
          {legendRows && (
            <ul id={legendId} aria-label="Active chart lens key" style={{ listStyle: "none", margin: "4px 0 6px", padding: "4px 6px", borderTop: "0.5px solid var(--rule)", fontSize: "0.78em" }}>
              {legendRows.map((r) => (
                <li key={r.key} style={{ display: "flex", alignItems: "center", gap: 6, margin: "2px 0" }}>
                  <span aria-hidden="true" style={{ width: 10, height: 10, flex: "0 0 10px", background: r.cloth, border: "0.5px solid var(--ink)" }} />
                  <span>{r.label} ({r.motif})</span>
                </li>
              ))}
            </ul>
          )}
          <p className="hb-sc">Press proof</p>
          {PROOFS.map((p) => <button key={p.id} type="button" aria-pressed={proof === p.id} onClick={() => store.setProofLens(p.id)}><span>{p.label}</span></button>)}
          <p className="hb-sc">Cadence</p>
          <button type="button" aria-pressed={vigil} onClick={() => store.setVigil(!vigil)}><span>30 Hz vigil while idle</span></button>
        </div>
      )}
    </span>
  );
}

const NO_NOTES: readonly LoupeNote[] = [];
const noteText = (n: LoupeNote) => (n.detail ? `${n.label}, ${n.detail}` : n.label);

/**
 * P2-C the Reader's Loupe readout: a crisp small-caps leader note for each subject inside the lens, set just outside
 * its brass ring on the subject's own bearing, and the same notes on a polite live line (keyboard and screen-reader
 * parity: the brass button opens the loupe at the chart's centre).
 */
function LoupeReadout({ store }: { store: HarbourUIStore }) {
  const notes = useUISlice((s) => s.loupeNotes ?? NO_NOTES);
  const labels = useRef<Array<HTMLLIElement | null>>([]), lines = useRef<Array<SVGLineElement | null>>([]);
  useFrameWrite(() => {
    const g = typeof store.loupeGeometry === "function" ? store.loupeGeometry() : null;
    notes.forEach((n, i) => {
      const li = labels.current[i], ln = lines.current[i];
      const p = g ? store.picking.screenPosition(n.hit) : null;
      if (!li || !ln) return;
      if (!g || !p?.visible) { li.style.visibility = "hidden"; ln.style.visibility = "hidden"; return; }
      let dx = p.x - g.x, dy = p.y - g.y, d = Math.hypot(dx, dy);
      if (d < 1) { const a = -Math.PI / 4 + i * (Math.PI / 2); dx = Math.cos(a); dy = Math.sin(a); d = 1; }
      const ux = dx / d, uy = dy / d, lx = g.x + ux * (g.r + 14), ly = g.y + uy * (g.r + 14);
      ln.setAttribute("x1", p.x.toFixed(1)); ln.setAttribute("y1", p.y.toFixed(1));
      ln.setAttribute("x2", (g.x + ux * (g.r + 10)).toFixed(1)); ln.setAttribute("y2", (g.y + uy * (g.r + 10)).toFixed(1));
      li.style.transform = `translate(${lx.toFixed(1)}px, ${ly.toFixed(1)}px) translate(${ux < 0 ? "-100%" : "0"}, -50%)`;
      li.style.visibility = ln.style.visibility = "visible";
    });
  });
  return (
    <>
      <p className="hb-sr" aria-live="polite">{notes.length ? `Loupe: ${notes.map(noteText).join("; ")}.` : ""}</p>
      {notes.length > 0 && <div aria-hidden="true" style={{ position: "fixed", inset: 0, pointerEvents: "none" }}>
        <svg width="100%" height="100%" style={{ position: "absolute", inset: 0, overflow: "visible" }}>
          {notes.map((n, i) => <line key={n.key} ref={(el) => { lines.current[i] = el; }} stroke="var(--ink-3)" strokeWidth={0.75} style={{ visibility: "hidden" }} />)}
        </svg>
        <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
          {notes.map((n, i) => (
            <li key={n.key} ref={(el) => { labels.current[i] = el; }} className="hb-paper"
              style={{ position: "absolute", left: 0, top: 0, visibility: "hidden", padding: "1px 6px", whiteSpace: "nowrap", fontSize: "var(--fs-note)", color: "var(--ink)" }}>
              <span className="hb-sc">{n.label}</span>{n.detail && <span> · {n.detail}</span>}
            </li>
          ))}
        </ul>
      </div>}
    </>
  );
}

function Vernier({ store }: { store: HarbourUIStore }) {
  const action = useHarbourAction();
  const { at, t, lo, hi } = useScale(store);
  const rig = store.ctx.rig;
  const needle = useRef<HTMLSpanElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [lit, setLit] = useState<Stop | null>(() => nearestStop(at, rig.distance));
  const litRef = useRef(lit);
  const drag = useRef<{ id: number; top: number; height: number } | null>(null);

  useFrameWrite(() => {
    const v = t(rig.distance);
    if (needle.current) needle.current.style.setProperty("--v", v.toFixed(4));
    if (track.current) {
      const now = String(Math.round(v * 100));
      if (track.current.getAttribute("aria-valuenow") !== now) track.current.setAttribute("aria-valuenow", now);
    }
    const near = nearestStop(at, rig.distance);
    // the lit stop changes only on crossing between notches: one deferred render, never inside the frame
    if (near !== litRef.current) { litRef.current = near; queueMicrotask(() => setLit(near)); }
  });

  const scrub = (clientY: number) => {
    const d = drag.current;
    if (!d || d.height <= 0) return;
    const v = 1 - Math.min(1, Math.max(0, (clientY - d.top) / d.height));
    const goal = Math.exp(lo + v * (hi - lo));
    rig.zoom(goal / Math.max(1, rig.pendingDistance), 9, store.getSnapshot().reducedMotion);
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    drag.current = { id: e.pointerId, top: r.top, height: r.height };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    store.stopWatch(false); store.noteInput(); // the passive tour yields; an active Follow keeps her
    scrub(e.clientY);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => { if (drag.current?.id === e.pointerId) scrub(e.clientY); };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => { if (drag.current?.id === e.pointerId) drag.current = null; };
  const key = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const dir = e.key === "ArrowUp" || e.key === "ArrowRight" || e.key === "PageUp" ? -1 : e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "PageDown" ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    store.keyZoom(dir as 1 | -1);
  };
  const word = (s: Stop) => ACTIONS[s].label;
  const v0 = t(rig.distance);
  return (
    <div className="hb-vernier">
      <div ref={track} className="hb-vernier-track" role="slider" tabIndex={0} aria-label="Altitude" aria-orientation="vertical"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v0 * 100)} aria-valuetext={lit ? `${word(lit)} altitude` : "Between altitudes"}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
        <span className="hb-vernier-rule" aria-hidden="true" />
        <span ref={needle} className="hb-vernier-needle" aria-hidden="true" />
      </div>
      {STOPS.map((s) => at[s.id] != null && (
        <button key={s.id} type="button" className="hb-vernier-stop" aria-label={`${word(s.id)} view`} aria-pressed={lit === s.id}
          style={{ "--v": t(at[s.id]!).toFixed(4) } as CSSProperties} onClick={() => action(s.id)}>
          <i aria-hidden="true" /><span className="hb-vernier-tag"><span className="hb-vernier-word">{word(s.id)}</span><kbd aria-hidden="true">{ACTIONS[s.id].cap}</kbd></span>
        </button>
      ))}
    </div>
  );
}

function CompassRose({ store }: { store: HarbourUIStore }) {
  const rig = store.ctx.rig;
  const rose = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: number; x: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  useFrameWrite(() => {
    // the card turns against the view: North stays North on the chart
    const deg = -(rig.yawOffset ?? 0) * 180 / Math.PI;
    if (rose.current) rose.current.style.setProperty("--yaw", `${deg.toFixed(2)}deg`);
  });
  const north = () => {
    if (!rig.hasAltitudeCurve) return;
    if (typeof store.faceNorth === "function") { store.faceNorth(); return; }
    store.stopWatch(false);
    rig.orbit(-(rig.yawOffset + (rig.pendingYaw - rig.yaw)));
  };
  return (
    <button type="button" className="hb-compass" aria-label="Compass: return to North" title="Drag to orbit · press for North (Q / E orbit)"
      onPointerDown={(e) => { if (e.button !== 0) return; drag.current = { id: e.pointerId, x: e.clientX, moved: false }; e.currentTarget.setPointerCapture?.(e.pointerId); }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId || !rig.hasAltitudeCurve) return;
        const dx = e.clientX - d.x;
        if (!d.moved && Math.abs(dx) < 3) return;
        if (!d.moved) store.stopWatch(false); // orbiting ends the Watch tour, never the Follow
        d.moved = true; d.x = e.clientX;
        rig.orbit(dx * 0.012);
      }}
      onPointerUp={(e) => { const d = drag.current; drag.current = null; dragged.current = !!d && d.id === e.pointerId && d.moved; }}
      onPointerCancel={() => { drag.current = null; }}
      onClick={() => { if (dragged.current) { dragged.current = false; return; } north(); }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        store.orbitStep(e.key === "ArrowRight" ? 1 : -1);
      }}>
      <svg ref={rose} viewBox="-18 -18 36 36" width="36" height="36" aria-hidden="true">
        <circle className="hb-compass-ring" r="16.5" />
        <circle className="hb-compass-ring" r="13" />
        <g className="hb-compass-card">
          <path className="hb-compass-ticks" d={ROSE_DEGREES} style={HAIRLINE} />
          <path className="hb-compass-ticks" d="M0-16.5v2.6M16.5 0h-2.6M0 16.5v-2.6M-16.5 0h2.6M11.7-11.7l-1.6 1.6M11.7 11.7l-1.6-1.6M-11.7 11.7l1.6-1.6M-11.7-11.7l1.6 1.6" />
          <path className="hb-compass-star" d="M0-11L2.2-2.2 11 0 2.2 2.2 0 11-2.2 2.2-11 0-2.2-2.2z" />
          <path className="hb-compass-north" d="M0-11L2.2-2.2H-2.2z" />
        </g>
      </svg>
    </button>
  );
}

/** The 28 px Sun–Moon Astrolabe and its popover of decorative light (never a reading). */
function Astrolabe({ store, onLightPreview }: { store: HarbourUIStore; onLightPreview?: ((hour: number | null) => void) | undefined }) {
  useUISlice((s) => s.tick); // the live sun walks round the ring once a second's tick
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<LightPreset>(() => {
    const tod = store.ctx?.timeOfDay as { getLightPreview?: () => LightPreset } | undefined;
    return tod?.getLightPreview?.() ?? previewPreset;
  });
  const active = LIGHT_STOPS.find((s) => s.id === preset) ?? LIGHT_STOPS[0];
  const hour = active.hour;
  const root = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const popId = useId(), capId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const choose = (stop: (typeof LIGHT_STOPS)[number]) => {
    setPreset(stop.id);
    previewLight(store, stop, onLightPreview);
    store.set({ announce: stop.hour == null ? "Light follows your clock." : `Light preview: ${stop.label}. ${LIGHT_PREVIEW_CAPTION}.` });
  };
  const tod = store.ctx?.timeOfDay as { clockHour?: number; hour?: number } | undefined;
  const shown = hour ?? tod?.clockHour ?? tod?.hour ?? 12;
  const a = (shown / 24) * Math.PI * 2; // midnight at the foot, noon at the crown
  const night = shown < 6 || shown >= 19.5;
  return (
    <span ref={root} className="hb-astrolabe-wrap"
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); btn.current?.focus({ preventScroll: true }); } }}>
      <button ref={btn} type="button" className="hb-astrolabe" aria-label="Light preview" aria-expanded={open} aria-controls={open ? popId : undefined}
        data-preview={hour != null} title={hour == null ? "Light: live clock" : `Light preview: ${active.label}`} onClick={() => setOpen((o) => !o)}>
        <svg viewBox="-14 -14 28 28" width="28" height="28" aria-hidden="true">
          <circle className="hb-astro-ring" r="12.5" />
          <path className="hb-astro-ring" d={ASTRO_HOURS} style={HAIRLINE} />
          <path className="hb-astro-horizon" d="M-12.5 0h25" />
          <g transform={`translate(${(-Math.sin(a) * 8.4).toFixed(2)} ${(Math.cos(a) * 8.4).toFixed(2)})`}>
            {night ? <path className="hb-astro-moon" d="M1.4-3.6a3.8 3.8 0 1 0 0 7.2 3 3 0 0 1 0-7.2z" /> : <circle className="hb-astro-sun" r="3.1" />}
          </g>
        </svg>
      </button>
      {open && (
        <div id={popId} className="hb-astrolabe-pop hb-paper hb-neat" role="group" aria-label="Light preview" aria-describedby={capId}>
          {LIGHT_STOPS.map((s) => (
            <button key={s.id} type="button" aria-pressed={s.id === active.id} onClick={() => choose(s)}>
              <span>{s.label}</span>{s.time && <span className="hb-num">{s.time}</span>}
            </button>
          ))}
          <p id={capId} className="hb-caption">{LIGHT_PREVIEW_CAPTION}.</p>
        </div>
      )}
    </span>
  );
}
