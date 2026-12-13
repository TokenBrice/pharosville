import type { ScreenRect } from "../ui/camera-moves";

export interface ProsceniumFrame {
  width: number;
  height: number;
  /** Rendered yaw offset from the layout's base yaw (radians, ±0.7 at the ±40° orbit limits). */
  yaw: number;
  atlasMix: number;
  /** Lamp and Shoals bounds in viewport CSS pixels. */
  signals: readonly ScreenRect[];
  /** Persistent HUD chrome (the corner mark): a corner that would run under it is left bare. */
  chrome?: readonly ScreenRect[];
  hovered?: ScreenRect | null;
  selected?: ScreenRect | null;
  /** 0 day … 1 night: the boughs sink into Prussian-indigo ink. */
  night?: number;
  /** 0 calm … 1 storm: aizuri-e slate. */
  storm?: number;
  /** Waterline pitch / distance: the Heptastadion Arch IS the proscenium frame, so hide corner cutouts. */
  waterline?: boolean;
  /** 1 within ±40° of canonical North, 0 past 60° (from rig.homeYawMix): dissolves corner framing during free 360° orbit. */
  homeYawMix?: number;
}

export type ProsceniumCorner = "tl" | "tr" | "bl" | "br";
export interface CornerBox extends ScreenRect { corner: ProsceniumCorner }

/** Signal-safe clearance kept around the Pharos lamp and the Shoals (CSS px). */
export const SIGNAL_HALO = 24;
/** Foreground parallax: the boughs slide this share of a corner's width per radian of orbit. */
export const PARALLAX = 0.2;
/** Atlas mix where the boughs begin to part, and where they are gone. */
export const PART_FROM = 0.2;
export const PART_TO = 0.5;

const overlaps = (a: ScreenRect, b: ScreenRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Disjoint pieces let the same geometry drive the clip, area and hover tests. */
function subtract(r: ScreenRect, hole: ScreenRect): ScreenRect[] {
  if (!overlaps(r, hole)) return [r];
  const top = Math.max(hole.top, r.top), bottom = Math.min(hole.bottom, r.bottom);
  return [
    { ...r, bottom: top }, { ...r, top: bottom },
    { ...r, top, bottom, right: hole.left }, { ...r, top, bottom, left: hole.right },
  ].filter(b => b.left < b.right && b.top < b.bottom);
}

/**
 * The corner boxes before any signal clearance: pinned to the frame corners (the boughs grow from the frame, the
 * parallax slides the art inside them), within the area budget (12 % of 1600×1000, 6 % of 720×600) and top-only on
 * a portrait window. Corners that would run under HUD chrome are dropped whole rather than notched.
 */
export function cornerBoxes(frame: Pick<ProsceniumFrame, "width" | "height" | "chrome" | "waterline">): CornerBox[] {
  const { width: w, height: h } = frame;
  // Compact viewports (<= 720 px) and Waterline (where the Heptastadion Arch itself frames the view) stay unobstructed.
  if (w <= 720 || h <= 0 || frame.waterline) return [];
  const portrait = w < h;
  const budget = 0.06 + 0.06 * Math.min(1, Math.max(0, (w - 720) / 880));
  const span = Math.min(w / 2, w * budget / (portrait ? 0.24 : 0.42));
  const depth = h * 0.12;
  // Fukinsei asymmetry: top corners + single bottom-left crag (never mirrored twin triangles at the bottom).
  const boxes: CornerBox[] = [
    { corner: "tl", left: 0, right: span, top: 0, bottom: depth },
    { corner: "tr", left: w - span, right: w, top: 0, bottom: depth },
  ];
  if (!portrait) boxes.push(
    { corner: "bl", left: 0, right: span * 0.92, top: h - depth, bottom: h },
  );
  const chrome = frame.chrome ?? [];
  return boxes.filter(b => !chrome.some(c => overlaps(b, { left: c.left - 12, top: c.top - 12, right: c.right + 12, bottom: c.bottom + 12 })));
}

/** The visible proscenium: the corner boxes less the expanded lamp and Shoals boxes; none at Atlas or Waterline. */
export function cornerMasks(frame: ProsceniumFrame): ScreenRect[] {
  if (frame.atlasMix > PART_TO || frame.waterline) return [];
  let masks: ScreenRect[] = cornerBoxes(frame).map(({ left, right, top, bottom }) => ({ left, right, top, bottom }));
  for (const r of frame.signals) {
    const hole = { left: r.left - SIGNAL_HALO, top: r.top - SIGNAL_HALO, right: r.right + SIGNAL_HALO, bottom: r.bottom + SIGNAL_HALO };
    masks = masks.flatMap(m => subtract(m, hole));
  }
  return masks;
}

/** Horizontal parallax (CSS px) of the art inside its corner for a yaw offset. */
export function parallaxShift(yaw: number, span: number): number {
  return -Math.max(-0.75, Math.min(0.75, yaw)) * PARALLAX * span;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const q = (v: number, steps = 40) => Math.round(Math.min(1, Math.max(0, v)) * steps) / steps;

/**
 * Attach to a dedicated decorative element containing the foreground artwork: children marked
 * `data-corner="tl|tr|bl|br"` are laid into their corner boxes (with room to slide) and hidden when their corner is
 * dropped. Style writes happen only when a value changes, so a still camera costs one comparison per frame.
 */
export class Proscenium {
  private opacity = 1;
  private readonly last = { clip: "", vis: "", op: "", shift: "", part: "", filter: "", layout: "" };
  private readonly pieces = new Map<ProsceniumCorner, HTMLElement>();
  constructor(readonly element: HTMLElement) {
    element.inert = true;
    element.style.pointerEvents = "none";
    element.setAttribute("aria-hidden", "true");
    for (const el of element.querySelectorAll<HTMLElement>("[data-corner]")) {
      const corner = el.dataset.corner as ProsceniumCorner;
      if (corner === "tl" || corner === "tr" || corner === "bl" || corner === "br") this.pieces.set(corner, el);
    }
  }

  update(frame: ProsceniumFrame, dt: number): void {
    const masks = cornerMasks(frame);
    const hit = masks.some(m => (frame.hovered && overlaps(m, frame.hovered)) ||
      (frame.selected && overlaps(m, frame.selected)));
    const target = hit ? 0.3 : 1;
    this.opacity += (target - this.opacity) * -Math.expm1(-Math.max(0, dt) * 10);
    const part = smooth(PART_FROM, PART_TO, frame.atlasMix);
    const home = frame.homeYawMix ?? 1;
    const style = this.element.style;
    this.write("vis", masks.length && home > 0.01 ? "" : "hidden", v => { style.visibility = v; });
    this.write("op", String(Math.round(this.opacity * (1 - part) * home * 1000) / 1000), v => { style.opacity = v; });
    const path = masks.map(r => `M${r.left} ${r.top}H${r.right}V${r.bottom}H${r.left}Z`).join("");
    this.write("clip", path ? `path("${path}")` : "none", v => { style.clipPath = v; });
    const boxes = cornerBoxes(frame);
    const span = boxes[0] ? boxes[0].right - boxes[0].left : 0;
    this.write("shift", `${Math.round(parallaxShift(frame.yaw, span) * 10) / 10}px`, v => { style.setProperty("--hb-pros-shift", v); });
    this.write("part", String(q(part)), v => { style.setProperty("--hb-pros-part", v); });
    const night = q(frame.night ?? 0), storm = q(frame.storm ?? 0);
    // night: Prussian-indigo ink (darker, cooler, less chroma); storm: strong aizuri-e slate desaturation
    const filter = night || storm
      ? `brightness(${(1 - 0.5 * night - 0.24 * storm).toFixed(3)}) saturate(${(1 - 0.35 * night - 0.68 * storm).toFixed(3)}) hue-rotate(${Math.round(-10 * night + 10 * storm)}deg)`
      : "none";
    this.write("filter", filter, v => { style.filter = v; this.element.dataset.night = night > 0.5 ? "1" : "0"; this.element.dataset.storm = storm > 0.5 ? "1" : "0"; });
    if (this.pieces.size) {
      const key = boxes.map(b => `${b.corner}${b.left},${b.top},${b.right},${b.bottom}`).join(";");
      this.write("layout", key, () => this.layout(boxes));
    }
  }

  /**
   * Each piece is its corner box widened on the OUTER side by the parallax travel: the bough's root runs off-frame
   * there, so sliding never shows a cut limb, and the art (fitted inside, anchored at the corner) never reaches past
   * the box's inner edges.
   */
  private layout(boxes: readonly CornerBox[]): void {
    for (const [corner, el] of this.pieces) {
      const b = boxes.find(x => x.corner === corner);
      if (!b) { el.style.display = "none"; continue; }
      const w = b.right - b.left, pad = Math.ceil(0.75 * PARALLAX * w) + 2, left = corner === "tl" || corner === "bl";
      Object.assign(el.style, {
        display: "", position: "absolute",
        left: `${left ? b.left - pad : b.left}px`, top: `${b.top}px`, width: `${w + pad}px`, height: `${b.bottom - b.top}px`,
      });
    }
  }

  private write(key: keyof Proscenium["last"], value: string, apply: (v: string) => void): void {
    if (this.last[key] === value) return;
    this.last[key] = value;
    apply(value);
  }
}
