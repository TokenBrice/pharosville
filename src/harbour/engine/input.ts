import { orbitKey, releaseKeyOrbit } from "../ui/camera-moves";
import type { CameraRig } from "./camera-rig";
import type { MotionService } from "../ui/services";

export const TOUCH_COMMIT_PX = 10;
export const primaryPointer = (e: Pick<PointerEvent, "pointerType" | "button">): boolean => e.pointerType === "touch" || e.button === 0;
/**
 * Until the reveal (`data-pv-live`) the arrival plaque owns the window and the harbour waits behind it; a page without
 * the plaque (the QA overlay, a test harness) is live.
 */
export const isAwaitingReveal = (): boolean =>
  typeof document !== "undefined"
  && !document.documentElement.hasAttribute("data-pv-live")
  && !!document.querySelector(".pv-arrival");

/** Release speed (px/s) below which a fling is a plain stop. */
const FLING_MIN = 60;
/** Inertia decay rate (1/s): the glide loses ~63% of its speed every 1/DECAY s. */
const DECAY = 3.5;
/** Fastest glide we start (px/s): a wild flick must not throw the camera across the chart. */
const FLING_MAX = 4200;

/** A wheel gesture keeps its class while its events keep coming (ms since the last one). */
export const WHEEL_STICKY_MS = 300;
/** Mouse-wheel zoom gain per pixel of deltaY (a 100 px notch ≈ ×1.13). */
export const WHEEL_GAIN = 0.0012;
/** Trackpad pinch (ctrlKey wheel) zoom gain per delta unit: Chrome/Firefox pinch deltas are small and many. */
export const PINCH_GAIN = 0.01;
/** Largest zoom factor one wheel event may ask for, either way. */
const WHEEL_STEP = 1.25;
/** Tilt per pixel of vertical orbit drag or Alt-scroll (radians; the rig caps each input at 3°). */
const TILT_PER_PX = Math.PI / 2;
/** One PgUp / PgDn press (radians). */
const TILT_KEY = Math.PI / 60;

export type WheelGesture = "pinch" | "wheel" | "pan";

/**
 * Device-correct wheel classification. `ctrlKey` is a trackpad pinch (browsers synthesise it); a line/page delta, or a
 * whole |Δy| ≥ 50 with no Δx, is a mouse wheel notch; anything else is a two-finger trackpad scroll, which pans. A
 * gesture keeps its class while its events keep coming (`sticky`, the class of an event < 300 ms ago), so a trackpad
 * scroll whose peak deltas happen to look like a notch is never read as zoom half-way through.
 */
export function classifyWheel(e: Pick<WheelEvent, "ctrlKey" | "deltaMode" | "deltaY"> & { deltaX?: number }, sticky: WheelGesture | null = null): WheelGesture {
  if (e.ctrlKey) return "pinch";
  if (sticky && sticky !== "pinch") return sticky;
  const dx = e.deltaX || 0, dy = e.deltaY || 0;
  if (e.deltaMode === 1 || e.deltaMode === 2) return "wheel";
  if (Number.isInteger(dy) && Math.abs(dy) >= 50 && dx === 0) return "wheel";
  return "pan";
}

const stepFactor = (f: number): number => Math.min(WHEEL_STEP, Math.max(1 / WHEEL_STEP, f));

/** Safari's (untyped) GestureEvent: cumulative scale and rotation (degrees, clockwise) since gesturestart. */
interface GestureLike { scale: number; rotation: number; clientX: number; clientY: number; preventDefault(): void }

const textTarget = (t: EventTarget | null): boolean =>
  typeof Element !== "undefined" && t instanceof Element
  && t.closest("input,textarea,select,[contenteditable],[role=dialog],dialog[open]") !== null;
/** A modal owns the keyboard wherever focus is (the body, once a focused control inside it is removed). */
const isModalOpen = (): boolean => typeof document !== "undefined" && !!document.querySelector?.("dialog[open]");

/**
 * Camera input on the canvas. Mouse: drag pans (glued: the ground under the cursor stays under it, with a fling on
 * release), right- or Shift-drag orbits about the point pressed and tilts vertically, the wheel zooms about the
 * cursor. Trackpad: two-finger scroll pans, pinch (ctrlKey) zooms, Alt + scroll orbits and tilts, Safari's rotate
 * gesture orbits. Touch: one finger pans (with a glide on release), two fingers pinch-zoom toward their midpoint, pan
 * together and twist to orbit. PgUp / PgDn tilt. On the Waterline rail a drag looks about the eye. Taps,
 * long-presses and double-taps (selection, the hover tag, home) belong to the UI store, which listens to the same
 * pointer events. The canvas takes `touch-action: none`, so the browser neither scrolls nor page-zooms under the
 * world; the DOM UI above it keeps its own scrolling.
 */
export class CameraInput {
  private readonly pts = new Map<number, { x: number; y: number; startX: number; startY: number; orbit: boolean; touch: boolean }>();
  /** last two-finger midpoint and spread */
  private mid: { x: number; y: number; d: number; angle: number } | null = null;
  /** glide velocity (px/s), measured on the last moves */
  private vx = 0;
  private vy = 0;
  private lastMoveAt = 0;
  private gliding = false;
  private twisting = false;
  private twist = 0;
  private rightMouse = false;
  /** A long press must not open the context menu. */
  private touchSeen = false;
  private committed = false;
  /** The drag looked about the rail eye (no fling on release). */
  private looked = false;
  private stopEpoch = 0;
  private directorEpoch = 0;
  private wheelKind: WheelGesture | null = null;
  private wheelAt = -Infinity;
  private pinchAt = -Infinity;
  private gesture: { scale: number; rotation: number } | null = null;
  private readonly off: Array<() => void> = [];

  constructor(private readonly el: HTMLElement, private readonly rig: CameraRig, private readonly motion?: MotionService) {
    el.style.touchAction = "none";
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    on("pointerdown", (e) => { if (!isAwaitingReveal()) this.down(e); });
    on("pointermove", (e) => { if (!isAwaitingReveal()) this.move(e); });
    on("pointerup", (e) => { if (!isAwaitingReveal()) this.up(e); });
    on("pointercancel", () => { if (!isAwaitingReveal()) this.cancel(); });
    on("lostpointercapture", (e) => { if (this.pts.has(e.pointerId) && !isAwaitingReveal()) this.cancel(); });
    const keyboard = (e: KeyboardEvent) => {
      if (isAwaitingReveal() || !this.rig.hasAltitudeCurve || isModalOpen()) return;
      orbitKey(this.rig, e);
      this.tiltKey(e);
    };
    window.addEventListener("keydown", keyboard);
    this.off.push(() => window.removeEventListener("keydown", keyboard));
    const blur = () => this.cancel();
    window.addEventListener("blur", blur);
    this.off.push(() => window.removeEventListener("blur", blur));
    if (motion) {
      rig.reducedMotion = motion.reduced;
      this.off.push(motion.subscribe((reduced) => { rig.reducedMotion = reduced; if (reduced) this.cancel(); }));
    }
    on("wheel", (e) => { if (!isAwaitingReveal()) this.wheel(e); }, { passive: false });
    // Safari (macOS/iPadOS) trackpad: rotate orbits, scale zooms (unless the ctrl-wheel pinch already does)
    const gesture = (type: string, fn: (e: GestureLike) => void) => {
      const h = (e: Event) => fn(e as unknown as GestureLike);
      el.addEventListener(type, h, { passive: false });
      this.off.push(() => el.removeEventListener(type, h));
    };
    gesture("gesturestart", (e) => { if (isAwaitingReveal()) return; e.preventDefault(); this.gesture = { scale: 1, rotation: 0 }; });
    gesture("gesturechange", (e) => { if (!isAwaitingReveal()) this.gestureChange(e); });
    gesture("gestureend", (e) => { if (isAwaitingReveal()) return; e.preventDefault(); this.gesture = null; });
    // a long press is the hover tag, not the browser's context menu / iOS callout
    on("contextmenu", (e) => { if (this.touchSeen || this.rightMouse) e.preventDefault(); this.rightMouse = false; });
  }

  private get height(): number { return this.el.clientHeight || innerHeight; }
  private get width(): number { return this.el.clientWidth || innerWidth; }

  /** Viewport pixel → px from the canvas centre. */
  private local(clientX: number, clientY: number): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [clientX - r.left - this.width / 2, clientY - r.top - this.height / 2];
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    this.cancel();
    const now = performance.now();
    const kind = classifyWheel(e, now - this.wheelAt < WHEEL_STICKY_MS ? this.wheelKind : null);
    this.wheelKind = kind;
    this.wheelAt = now;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1;
    const dx = (e.deltaX || 0) * unit, dy = (e.deltaY || 0) * unit;
    const [x, y] = this.local(e.clientX, e.clientY);
    if (kind === "pinch") {
      this.pinchAt = now;
      this.rig.zoomAt(stepFactor(Math.exp(dy * PINCH_GAIN)), x, y, this.height);
      return;
    }
    if (e.altKey) {
      // Alt + scroll: orbit (sideways) and tilt (up/down)
      if (dx) this.rig.orbit(-dx * Math.PI / this.width);
      if (dy) this.rig.tilt(dy * TILT_PER_PX / this.height);
      return;
    }
    if (kind === "wheel") {
      this.rig.zoomAt(stepFactor(Math.exp(dy * WHEEL_GAIN)), x, y, this.height);
      return;
    }
    // two-finger trackpad scroll: the chart moves like a page, glued (the OS already supplies the inertia)
    if (this.rig.mode === "rail") { this.rig.look(-dx * Math.PI / this.width, 0); return; }
    this.panBy(-dx, -dy, e.clientX, e.clientY, true);
  }

  private gestureChange(e: GestureLike): void {
    e.preventDefault();
    const g = this.gesture;
    if (!g) return;
    const [x, y] = this.local(e.clientX, e.clientY);
    if (e.scale > 0 && performance.now() - this.pinchAt > WHEEL_STICKY_MS) this.rig.zoomAt(stepFactor(g.scale / e.scale), x, y, this.height);
    const turn = e.rotation - g.rotation;
    if (turn) this.rig.orbitAt(turn * Math.PI / 180, x, y, this.height);
    g.scale = e.scale > 0 ? e.scale : g.scale;
    g.rotation = e.rotation;
  }

  /** PgUp tilts toward the horizon, PgDn toward the chart (honouring text fields and modifier chords). */
  private tiltKey(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || textTarget(e.target)) return;
    const dir = e.key === "PageUp" ? -1 : e.key === "PageDown" ? 1 : 0;
    if (!dir) return;
    e.preventDefault();
    this.rig.tilt(dir * TILT_KEY);
  }

  private down(e: PointerEvent): void {
    const right = e.pointerType === "mouse" && e.button === 2;
    if (!primaryPointer(e) && !right) return;
    this.rightMouse = right;
    const orbit = right || (e.pointerType === "mouse" && e.shiftKey);
    if (!orbit && [...this.pts.values()].some(p => p.orbit)) this.cancel();
    this.twisting = false;
    this.twist = 0;
    if (e.pointerType !== "touch" && this.pts.size) return;
    if (e.pointerType === "touch" && [...this.pts.values()].some((p) => !p.touch)) this.cancel();
    if (!this.pts.size) {
      if (this.gliding) this.rig.stop();
      this.committed = e.pointerType !== "touch";
      this.looked = false;
    }
    if (e.pointerType === "touch") this.touchSeen = true;
    // a pointer that ended before this handler ran cannot be captured, and will never report its release
    try { this.el.setPointerCapture?.(e.pointerId); } catch { this.cancel(); return; }
    this.pts.set(e.pointerId, { orbit, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, touch: e.pointerType === "touch" });
    this.gliding = false;
    this.vx = this.vy = 0;
    this.lastMoveAt = performance.now();
    this.stopEpoch = this.rig.stopEpoch; this.directorEpoch = this.rig.directorEpoch;
    this.mid = this.pts.size === 2 ? this.spread() : null;
    // orbit about the stone or water pressed, not about a target that may be far off
    if (orbit && this.rig.hasAltitudeCurve) this.rig.setOrbitPivot(...this.local(e.clientX, e.clientY), this.height);
  }

  private move(e: PointerEvent): void {
    const p = this.pts.get(e.pointerId);
    if (!p) return;
    let dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (this.pts.size === 1) {
      if (!this.committed) {
        dx = p.x - p.startX; dy = p.y - p.startY;
        if (Math.hypot(dx, dy) <= TOUCH_COMMIT_PX) return;
        this.committed = true;
      }
      if (!dx && !dy) return;
      this.rig.setGrab(true);
      if (p.orbit) {
        if (dx) this.rig.orbit(-dx * Math.PI / this.width);
        if (dy) this.rig.tilt(dy * TILT_PER_PX / this.height);
        return;
      }
      if (this.rig.mode === "rail") {
        // the skiff's eye: a drag looks about it (content follows the cursor)
        this.looked = true;
        this.rig.look(dx * Math.PI / this.width, -dy * TILT_PER_PX / this.height);
        return;
      }
      this.panBy(dx, dy, p.x, p.y);
      this.track(dx, dy);
      return;
    }
    if (this.pts.size !== 2 || !this.mid) return;
    const m = this.spread();
    if (!this.committed) {
      if (![...this.pts.values()].some((p) => Math.hypot(p.x - p.startX, p.y - p.startY) > TOUCH_COMMIT_PX)) return;
      this.committed = true;
    }
    this.rig.setGrab(true);
    // pan with the midpoint, then zoom about it (the ground under the fingers stays under them)
    if (this.rig.mode !== "rail") this.panBy(m.x - this.mid.x, m.y - this.mid.y, m.x, m.y);
    if (this.mid.d > 0 && m.d > 0) {
      const [x, y] = this.local(m.x, m.y);
      this.rig.zoomAt(this.mid.d / m.d, x, y, this.height);
      const angle = m.angle - this.mid.angle;
      this.twist += Math.atan2(Math.sin(angle), Math.cos(angle));
      if (Math.abs(this.twist) > Math.PI / 36) this.twisting = true;
      if (this.twisting && this.twist) { this.rig.orbitAt(this.twist, x, y, this.height); this.twist = 0; }
    }
    this.track(m.x - this.mid.x, m.y - this.mid.y);
    this.mid = m;
  }

  private up(e: PointerEvent): void {
    const released = this.pts.get(e.pointerId);
    if (!this.pts.delete(e.pointerId)) return;
    if (this.pts.size === 1) {
      // a pinch became a one-finger pan: no jump, and the glide is measured afresh
      this.mid = null;
      for (const p of this.pts.values()) { p.startX = p.x; p.startY = p.y; }
      this.vx = this.vy = 0;
      return;
    }
    if (this.pts.size > 0) { this.mid = this.pts.size === 2 ? this.spread() : null; this.vx = this.vy = 0; return; }
    this.mid = null;
    // a pointer that rested before lifting does not fling; mouse and pen fling like a finger
    const speed = Math.hypot(this.vx, this.vy);
    if (this.committed && !released?.orbit && !this.looked && !this.motion?.reduced && !this.rig.reducedMotion
      && performance.now() - this.lastMoveAt < 80 && speed > FLING_MIN) {
      const k = Math.min(1, FLING_MAX / speed);
      this.vx *= k; this.vy *= k;
      this.gliding = true;
    } else this.rig.setGrab(false);
  }

  /** Cancellation never turns a partial gesture into a fling. */
  cancel(): void {
    // an interrupted orbit or zoom keeps the chase, as a finished one does
    if (this.gliding || (this.pts.size && this.rig.mode !== "chase")) this.rig.stop();
    this.rig.setGrab(false);
    this.stopEpoch = this.rig.stopEpoch;
    this.pts.clear(); this.mid = null; this.committed = false;
    this.gliding = false; this.vx = this.vy = 0;
  }

  /** Smoothed pointer velocity (px/s) over the last moves. */
  private track(dx: number, dy: number): void {
    const now = performance.now();
    const dt = Math.max(1, now - this.lastMoveAt) / 1000;
    this.lastMoveAt = now;
    const a = Math.min(1, dt / 0.05);   // ≈ 50 ms window
    this.vx += (dx / dt - this.vx) * a;
    this.vy += (dy / dt - this.vy) * a;
  }

  private spread(): { x: number; y: number; d: number; angle: number } {
    const [a, b] = [...this.pts.values()];
    return { angle: Math.atan2(b.y - a.y, b.x - a.x), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  private panBy(dx: number, dy: number, x?: number, y?: number, glued = false): void {
    if (!dx && !dy) return;
    let startX = 0, startY = 0;
    if (this.rig.hasAltitudeCurve && x !== undefined && y !== undefined) {
      [startX, startY] = this.local(x - dx, y - dy);
    }
    const [wx, wz] = this.rig.dragToWorld(dx, dy, this.height, startX, startY);
    if (glued) this.rig.pan(wx, wz, true);
    else this.rig.pan(wx, wz);
  }

  /** Per frame, before the rig: the glide after a fling. */
  update(delta: number): void {
    if (isAwaitingReveal()) return;
    if (this.stopEpoch !== this.rig.stopEpoch || this.directorEpoch !== this.rig.directorEpoch || this.motion?.reduced) {
      this.stopEpoch = this.rig.stopEpoch; this.directorEpoch = this.rig.directorEpoch;
      if (this.gliding && !this.pts.size) this.rig.setGrab(false);
      this.gliding = false; this.vx = this.vy = 0;
    }
    if (!this.gliding || delta <= 0) return;
    const speed = Math.hypot(this.vx, this.vy);
    // End at the exact speed threshold, including the last partial frame at any refresh rate.
    const k = Math.max(Math.exp(-DECAY * delta), 12 / speed);
    this.panBy(this.vx * (1 - k) / DECAY, this.vy * (1 - k) / DECAY);
    this.vx *= k; this.vy *= k;
    if (speed * k <= 12) { this.gliding = false; if (!this.pts.size) this.rig.setGrab(false); }
  }

  dispose(): void { releaseKeyOrbit(this.rig); for (const f of this.off) f(); this.off.length = 0; }
}
