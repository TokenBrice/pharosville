import type { ScreenRect } from "../ui/camera-moves";

export interface ProsceniumFrame {
  width: number;
  height: number;
  yaw: number;
  atlasMix: number;
  /** Lamp and Shoals bounds in viewport CSS pixels. */
  signals: readonly ScreenRect[];
  hovered?: ScreenRect | null;
  selected?: ScreenRect | null;
}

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

export function cornerMasks(frame: ProsceniumFrame): ScreenRect[] {
  const { width: w, height: h, yaw, atlasMix, signals } = frame;
  if (atlasMix > 0.5 || w <= 0 || h <= 0) return [];
  const portrait = w < h;
  const budget = 0.06 + 0.06 * Math.min(1, Math.max(0, (w - 720) / 880));
  const span = w * budget / (portrait ? 0.24 : 0.48);
  const shift = 0.2 * yaw * w;
  let masks: ScreenRect[] = [];
  for (const top of portrait ? [0] : [0, h * 0.88]) {
    for (const left of [shift, w - span + shift]) {
      masks.push({ left: Math.max(0, left), right: Math.min(w, left + span), top, bottom: Math.min(h, top + h * 0.12) });
    }
  }
  masks = masks.filter(r => r.left < r.right);
  for (const r of signals) {
    const hole = { left: r.left - 24, top: r.top - 24, right: r.right + 24, bottom: r.bottom + 24 };
    masks = masks.flatMap(m => subtract(m, hole));
  }
  return masks;
}

/** Attach to a dedicated decorative element containing the foreground artwork. */
export class Proscenium {
  private opacity = 1;
  constructor(readonly element: HTMLElement) {
    element.inert = true;
    element.style.pointerEvents = "none";
    element.setAttribute("aria-hidden", "true");
  }

  update(frame: ProsceniumFrame, dt: number): void {
    const masks = cornerMasks(frame);
    const hit = masks.some(m => (frame.hovered && overlaps(m, frame.hovered)) ||
      (frame.selected && overlaps(m, frame.selected)));
    const target = hit ? 0.3 : 1;
    this.opacity += (target - this.opacity) * -Math.expm1(-dt * 10);
    const style = this.element.style;
    style.visibility = masks.length ? "visible" : "hidden";
    style.opacity = String(this.opacity);
    style.backgroundPositionX = `calc(50% + ${frame.yaw * frame.width * 0.2}px)`;
    const path = masks.map(r => `M${r.left} ${r.top}H${r.right}V${r.bottom}H${r.left}Z`).join("");
    style.clipPath = path ? `path("${path}")` : "none";
  }
}
