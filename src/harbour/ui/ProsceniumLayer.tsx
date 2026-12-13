import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { Proscenium, type ProsceniumCorner, type ProsceniumFrame } from "../engine/proscenium";
import { PROSCENIUM_BOUGH_SVG, PROSCENIUM_CRAG_SVG, PROSCENIUM_CRAG_VIEWBOX, PROSCENIUM_VIEWBOX, prosceniumSeason } from "../engine/proscenium-art";
import { woodblockAtlasMix, woodblockGlobals } from "../world/shaders/woodblock";
import type { ScreenRect } from "./camera-moves";
import { useStore } from "./hooks";
import { getLayout, isArchipelago, type PickHit, type ScreenPoint } from "./services";
import type { HarbourUIStore } from "./store";

const CORNERS: readonly ProsceniumCorner[] = ["tl", "tr", "bl", "br"];
/**
 * The parallax slides every corner together; the Atlas parts them outward toward their own corner. The right corners
 * mirror the left art about the piece's centre (the default origin), so their off-frame root lands past the right edge.
 */
const TRANSFORM: Record<ProsceniumCorner, string> = {
  tl: "translate(calc(var(--hb-pros-shift, 0px) - var(--hb-pros-part, 0) * 30%), calc(var(--hb-pros-part, 0) * -80%))",
  tr: "translate(calc(var(--hb-pros-shift, 0px) + var(--hb-pros-part, 0) * 30%), calc(var(--hb-pros-part, 0) * -80%)) scaleX(-1)",
  bl: "translate(calc(var(--hb-pros-shift, 0px) - var(--hb-pros-part, 0) * 30%), calc(var(--hb-pros-part, 0) * 80%))",
  br: "translate(calc(var(--hb-pros-shift, 0px) + var(--hb-pros-part, 0) * 30%), calc(var(--hb-pros-part, 0) * 80%)) scaleX(-1)",
};

/**
 * The v3 camera proscenium (MASTER_PLAN §5.3): woodblock pine boughs and crag lips in the frame corners, above the
 * canvas and beneath every piece of HUD chrome (first child of the overlay root). Decorative only: inert,
 * aria-hidden, no pointer events. v1/v2 harbours never mount it.
 */
export function ProsceniumLayer() {
  const store = useStore();
  return isArchipelago(store.ctx) ? <ProsceniumV3 store={store} /> : null;
}

function ProsceniumV3({ store }: { store: HarbourUIStore }) {
  const ref = useRef<HTMLDivElement>(null);
  const [season] = useState(() => prosceniumSeason(new Date()));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const layer = new Proscenium(el);
    const reader = new ProsceniumReader(store);
    const offRead = store.onFrame((f) => reader.read(f.nowMs));
    const offWrite = store.onFrameWrite((f) => layer.update(reader.frame, f.delta));
    return () => { offRead(); offWrite(); };
  }, [store]);
  return <div ref={ref} className="hb-proscenium" data-season={season} aria-hidden="true"
    style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none", contain: "strict", willChange: "opacity" }}>
    {CORNERS.map((corner) => <div key={corner} data-corner={corner}
      style={{ position: "absolute", display: "none", transform: TRANSFORM[corner] }}>
      <svg viewBox={corner[0] === "t" ? PROSCENIUM_VIEWBOX : PROSCENIUM_CRAG_VIEWBOX} width="100%" height="100%" overflow="visible" focusable="false"
        preserveAspectRatio={corner[0] === "t" ? "xMinYMin meet" : "xMinYMax meet"}
        dangerouslySetInnerHTML={{ __html: corner[0] === "t" ? PROSCENIUM_BOUGH_SVG : PROSCENIUM_CRAG_SVG }} />
    </div>)}
  </div>;
}

const rect = (): ScreenRect => ({ left: 0, top: 0, right: 0, bottom: 0 });
/**
 * The persistent HUD chrome a corner must not run under: the colophon (top left), the Portolan Strip (bottom left)
 * and the instruments (bottom right).
 */
export const PROSCENIUM_CHROME = [".hb-mark", ".hb-portolan", ".hb-instruments"] as const;
/** A piece of chrome opened over the proscenium (a hover, a focus, an unrolled drawer) keeps its resting measure. */
const OPENED = ':hover, :focus-within, [data-open="true"]';

/** Gathers the frame (projections and layout reads) in the store's read phase; no per-frame allocation. */
export class ProsceniumReader {
  readonly frame: ProsceniumFrame & { signals: ScreenRect[]; chrome: ScreenRect[] };
  private readonly lamp = rect();
  private readonly shoals = rect();
  private readonly hoverRect = rect();
  private readonly selectRect = rect();
  private readonly held: ScreenRect[] = PROSCENIUM_CHROME.map(rect);
  private readonly live: boolean[] = PROSCENIUM_CHROME.map(() => false);
  private readonly top: ScreenPoint = { x: 0, y: 0, visible: false };
  private readonly foot: ScreenPoint = { x: 0, y: 0, visible: false };
  private readonly v = new THREE.Vector3();
  private markAt = -1e9;

  constructor(private readonly store: HarbourUIStore) {
    this.frame = { width: 0, height: 0, yaw: 0, atlasMix: 0, signals: [], chrome: [], hovered: null, selected: null, night: 0, storm: 0, waterline: false };
  }

  read(nowMs: number): void {
    const { ctx } = this.store, f = this.frame, rig = ctx.rig;
    f.width = innerWidth; f.height = innerHeight;
    f.yaw = rig.yawOffset;
    f.homeYawMix = rig.homeYawMix ?? 1;
    f.atlasMix = woodblockAtlasMix(rig);
    // Waterline pitch/distance: the Heptastadion Arch itself frames the view, so corner cutouts step aside completely.
    f.waterline = rig.distance < 240 || rig.pitch < 0.07;
    f.night = ctx.uniforms.uNight.value;
    const weather = ctx.services.get("weather");
    const weatherStorm = weather ? Math.min(1, Math.max(weather.gloom, weather.state.precip * 0.8)) : 0;
    const aizuriStorm = Math.min(1, Math.max(0, (1 - woodblockGlobals.uAizuriSat.value) / 0.65));
    f.storm = Math.max(weatherStorm, aizuriStorm);
    // the persistent chrome (the mark, the Portolan Strip, the instruments), each measured at rest twice a second and
    // at every altitude (no corner wakes under it on the way down from the Atlas); one opened over the proscenium on
    // hover, focus or a press keeps its resting box, so no corner pops in and out
    if (nowMs - this.markAt > 500) {
      this.markAt = nowMs;
      f.chrome.length = 0;
      for (let i = 0; i < PROSCENIUM_CHROME.length; i++) {
        const el = document.querySelector(PROSCENIUM_CHROME[i]);
        if (!el) this.live[i] = false;
        else if (!el.matches(OPENED)) {
          const m = el.getBoundingClientRect();
          this.live[i] = m.width > 0 && m.height > 0;
          if (this.live[i]) this.box(this.held[i], m.left, m.top, m.right, m.bottom);
        }
        if (this.live[i]) f.chrome.push(this.held[i]);
      }
    }
    if (f.atlasMix > 0.5 || f.waterline || f.width <= 720) { f.signals.length = 0; f.hovered = f.selected = null; return; }
    f.signals.length = 0;
    const lantern = ctx.services.get("lighthouse")?.lanternPosition;
    if (lantern && this.project(lantern.x, lantern.y, lantern.z)) {
      this.box(this.lamp, this.v.x - 22, this.v.y - 30, this.v.x + 22, this.v.y + 22);
      f.signals.push(this.lamp);
    }
    const poly = getLayout(ctx)?.zones.shoals?.polygon;
    if (poly?.length) {
      let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
      for (const [x, z] of poly) {
        if (!this.project(x, rig.seaLevel, z)) continue;
        l = Math.min(l, this.v.x); r = Math.max(r, this.v.x); t = Math.min(t, this.v.y); b = Math.max(b, this.v.y);
      }
      if (l < r) { this.box(this.shoals, l, t, r, b); f.signals.push(this.shoals); }
    }
    const s = this.store.getSnapshot();
    f.hovered = this.subject(s.hover, this.hoverRect);
    f.selected = this.subject(s.selected, this.selectRect);
  }

  /** World → viewport CSS px in this.v; false behind the camera. */
  private project(x: number, y: number, z: number): boolean {
    const v = this.v.set(x, y, z).project(this.store.ctx.camera);
    if (!(v.z < 1) || !Number.isFinite(v.x)) return false;
    v.set((v.x + 1) * 0.5 * this.frame.width, (1 - v.y) * 0.5 * this.frame.height, v.z);
    return true;
  }

  /** A ship: masthead to waterline, at least as wide as it is tall's 60 %; a landmark: its tag anchor. */
  private subject(hit: PickHit | null, out: ScreenRect): ScreenRect | null {
    if (!hit || (hit.kind !== "boat" && hit.kind !== "landmark")) return null;
    const picking = this.store.picking;
    const top = picking.screenPosition(hit, this.top);
    if (!top?.visible) return null;
    const foot = hit.kind === "boat" ? picking.waterline(hit.id, this.foot) : null;
    const bottom = foot?.visible ? Math.max(foot.y, top.y + 24) : top.y + 72;
    const half = Math.max(28, (bottom - top.y) * 0.6);
    return this.box(out, top.x - half, top.y - 8, top.x + half, bottom + 8);
  }

  private box(out: ScreenRect, left: number, top: number, right: number, bottom: number): ScreenRect {
    out.left = left; out.top = top; out.right = right; out.bottom = bottom;
    return out;
  }
}
