import type { CameraRig } from "./camera-rig";

export const SHORTCUTS_KEY = "harbour.character-shortcuts.v1";
let unsaved: { storage: Storage | undefined; enabled: boolean } | null = null;
export function readShortcuts(): boolean {
  let storage: Storage | undefined;
  try {
    storage = localStorage;
    if (unsaved && storage === unsaved.storage) return unsaved.enabled;
    return storage.getItem(SHORTCUTS_KEY) !== "false";
  } catch { return unsaved?.enabled ?? true; }
}
export function saveShortcuts(enabled: boolean): void {
  let storage: Storage | undefined;
  try {
    storage = localStorage;
    storage.setItem(SHORTCUTS_KEY, String(enabled));
    unsaved = null;
  } catch { unsaved = { storage, enabled }; }
}

/** Held Q / E orbit: angular speed (rad/s) and the eased response (1/s), like the arrow-key pan's. */
export const KEY_ORBIT_RAD_S = Math.PI / 3;
export const KEY_ORBIT_RESPONSE = 8;
/** The first press answers at once with this small turn (rad), so a tap still moves. */
export const KEY_ORBIT_NUDGE = Math.PI / 180 * 1.5;

interface OrbitDrive { held: Set<string>; vel: number; release: (() => void) | null }
const drives = new WeakMap<CameraRig, OrbitDrive>();
function drive(rig: CameraRig): OrbitDrive {
  let d = drives.get(rig);
  if (!d) { d = { held: new Set(), vel: 0, release: null }; drives.set(rig, d); }
  return d;
}

/**
 * Q / E (and Shift+←/→) keydown: orbit while held. The first press nudges at once; the held key then turns at a
 * steady speed eased in and out each frame (stepKeyOrbit), instead of 5° steps at the key-repeat rate. Q / E are
 * character shortcuts and honour the visitor's shortcut setting (WCAG 2.1.4); Shift+arrows always work.
 */
export function orbitKey(rig: CameraRig, e: KeyboardEvent): void {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing ||
      (typeof Element !== "undefined" && e.target instanceof Element && e.target.closest("input,textarea,select,[contenteditable],[role=dialog],dialog[open],.hb-compare"))) return;
  const key = e.key.toLowerCase();
  const char = key === "q" || key === "e";
  const dir = key === "q" || (e.shiftKey && e.key === "ArrowLeft")
    ? -1
    : key === "e" || (e.shiftKey && e.key === "ArrowRight")
      ? 1
      : 0;
  if (!dir || (char && !readShortcuts())) return;
  e.preventDefault();
  const d = drive(rig), id = char ? key : e.key;
  // a fresh press (never an auto-repeat) answers at once; the held key's travel comes from the eased speed
  if (!e.repeat) rig.orbit(dir * KEY_ORBIT_NUDGE);
  d.held.add(`${id}:${dir}`);
  d.held.add(id);
  if (!d.release && typeof window !== "undefined") {
    const up = (ev: KeyboardEvent) => {
      const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
      for (const h of [...d.held]) if (h === k || h.startsWith(`${k}:`)) d.held.delete(h);
      // Shift lifted first: the arrow alone pans again (the arrow's own keyup clears it as well)
      if (k === "Shift") for (const h of [...d.held]) if (h.startsWith("Arrow")) d.held.delete(h);
    };
    const blur = () => d.held.clear();
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    d.release = () => { window.removeEventListener("keyup", up); window.removeEventListener("blur", blur); d.release = null; };
  }
}

/** The held orbit direction (−1, 0, 1). */
export function keyOrbitDirection(rig: CameraRig): number {
  const d = drives.get(rig);
  if (!d) return 0;
  let dir = 0;
  for (const h of d.held) { const m = /:(-?1)$/.exec(h); if (m) dir += Number(m[1]); }
  return Math.sign(dir);
}

/**
 * Per frame: ease the orbit speed toward the held direction (exact exponential ease, frame-rate independent) and
 * turn by it. Under reduced motion the speed is direct (no ease), as the arrow-key pan's. Returns the turn (rad).
 */
export function stepKeyOrbit(rig: CameraRig, dt: number, reduced = false): number {
  const d = drives.get(rig);
  if (!d || dt <= 0) return 0;
  const goal = keyOrbitDirection(rig) * KEY_ORBIT_RAD_S;
  if (!goal && Math.abs(d.vel) < 1e-3) { d.vel = 0; if (!d.held.size) d.release?.(); return 0; }
  const k = reduced ? 1 : 1 - Math.exp(-dt * KEY_ORBIT_RESPONSE);
  // the exact integral of the eased speed over the frame (as keyPanFrame's)
  const turn = reduced ? goal * dt : goal * dt + (d.vel - goal) * k / KEY_ORBIT_RESPONSE;
  d.vel += (goal - d.vel) * k;
  if (turn) rig.orbit(turn);
  return turn;
}

/** Let go of any held orbit (blur, Stop). */
export function releaseKeyOrbit(rig: CameraRig): void {
  const d = drives.get(rig);
  if (!d) return;
  d.held.clear(); d.vel = 0; d.release?.();
}
