/**
 * P2-C the Reader's Loupe: a lens at the pointer (or the canvas' centre) inside which the press prints at close detail
 * and the overlay letters the nearest subjects. HarbourUIStore owns the toggle and the published state; this module
 * owns the Alt hold, the lens geometry and the notes. It never imports the store.
 */
import type { Engine } from "../engine/engine";
import { isCoreBoat, type HarbourModel } from "../model/types";
import { money } from "./format";
import type { UIPicking } from "./picking";
import { PLACE_NAME } from "./places";
import type { PickHit } from "./services";

/** P2-C one subject inside the Reader's Loupe: its name and the reading it carries (empty when none is current). */
export interface LoupeNote { key: string; hit: PickHit; label: string; detail: string }
export interface LoupeGeometry { x: number; y: number; r: number }
/** P2-C the loupe's radius (CSS px) and how many subjects it letters at most; notes refresh at this period (ms). */
export const LOUPE_RADIUS_PX = 110;
const LOUPE_NOTES_MAX = 4;
const LOUPE_NOTES_MS = 250;

/** What the loupe reads from its store. */
interface LoupeHost {
  engine: Engine;
  picker: UIPicking;
  state(): { model: HarbourModel | null; capturing: boolean; loupe?: boolean; loupeNotes?: LoupeNote[] };
  set(patch: { loupeNotes: LoupeNote[] }): void;
  /** The pointer (client px) while a desktop pointer is over the canvas, else null. */
  pointer(): { x: number; y: number } | null;
}

export class ReadersLoupe {
  /** Alt held with the pointer over the canvas (a desktop pointer only). */
  private held = false;
  private on = false;
  private notesAt = 0;
  private geom: LoupeGeometry | null = null;

  constructor(private readonly host: LoupeHost) {}

  /** Alt over the canvas holds the loupe (keyboard and touch use the brass button). Returns the detach. */
  attachKeys(): () => void {
    const typing = (t: EventTarget | null) => t instanceof Element && !!t.closest("input,textarea,select,[contenteditable]");
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Alt" || e.repeat || typing(e.target) || !this.host.pointer()) return;
      if (typeof document !== "undefined" && document.querySelector("dialog[open]")) return;
      e.preventDefault();
      this.held = true;
    };
    const up = (e: KeyboardEvent) => { if (e.key !== "Alt" || !this.held) return; e.preventDefault(); this.held = false; };
    const release = () => { this.held = false; };
    const onVis = () => { if (typeof document !== "undefined" && document.hidden) this.held = false; };
    addEventListener("keydown", down, true);
    addEventListener("keyup", up, true);
    addEventListener("blur", release);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);
    return () => {
      removeEventListener("keydown", down, true);
      removeEventListener("keyup", up, true);
      removeEventListener("blur", release);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis);
    };
  }

  /** The loupe's centre (client px) and radius: the pointer over the canvas, else the canvas' centre; null when off. */
  geometry(cached = false): LoupeGeometry | null {
    if (cached) return this.geom;
    const state = this.host.state();
    if (!((state.loupe || this.held) && !state.capturing)) return null;
    const rect = this.host.picker.canvasRect(), pointer = this.host.pointer();
    return { x: pointer ? pointer.x : rect.left + rect.width / 2, y: pointer ? pointer.y : rect.top + rect.height / 2, r: LOUPE_RADIUS_PX };
  }

  /** One frame: move the printed lens and, every LOUPE_NOTES_MS, publish the subjects inside it when they changed. */
  frame(nowMs: number): void {
    const { engine, picker } = this.host;
    const g = this.geom = this.geometry();
    const wb = engine.ctx.services.get("post")?.woodblock ?? (engine as { post?: { woodblock?: { setLoupe?: (x: number, y: number, r: number, k: number) => void } | null } }).post?.woodblock;
    if (!g) {
      if (this.on) { this.on = false; wb?.setLoupe?.(0, 0, 0, 0); if (this.host.state().loupeNotes?.length) this.host.set({ loupeNotes: [] }); }
      return;
    }
    const rect = picker.canvasRect();
    wb?.setLoupe?.(g.x - rect.left, g.y - rect.top, g.r, 1);
    this.on = true;
    if (nowMs - this.notesAt < LOUPE_NOTES_MS) return;
    this.notesAt = nowMs;
    const notes = this.subjects(g);
    const prev = this.host.state().loupeNotes ?? [];
    if (notes.length !== prev.length || notes.some((n, i) => n.key !== prev[i]!.key || n.detail !== prev[i]!.detail)) this.host.set({ loupeNotes: notes });
  }

  /**
   * The subjects inside the loupe, nearest its centre first (at most LOUPE_NOTES_MAX): ships (symbol and supply, from
   * current fleet readings only), harbours and districts (hoverInfo: vessels inside now and the chain's reported share)
   * and named landmarks. A reading that is not current is said to be so, never filled in.
   */
  private subjects(g: LoupeGeometry): LoupeNote[] {
    const { model } = this.host.state();
    if (!model) return [];
    const picker = this.host.picker;
    const fleetCurrent = model.truth.stablecoins.state === "current";
    const found: Array<LoupeNote & { d: number }> = [];
    const pt = { x: 0, y: 0, visible: false };
    const consider = (hit: PickHit, label: string, detail: () => string) => {
      const p = picker.screenPosition(hit, pt);
      if (!p?.visible) return;
      const d = Math.hypot(p.x - g.x, p.y - g.y);
      if (d <= g.r) found.push({ key: `${hit.kind}:${hit.id}`, hit, label, detail: detail(), d });
    };
    for (const b of model.boats) {
      if (b.state === "wrecked" || !isCoreBoat(b)) continue;
      consider({ kind: "boat", id: b.id }, b.symbol, () => (!fleetCurrent ? "fleet readings not current"
        : typeof b.supply === "number" ? `${money(b.supply)} supply` : ""));
    }
    for (const h of model.harbours) {
      const hit: PickHit = { kind: "harbour", id: h.chain };
      consider(hit, `${h.chain} Harbour`, () => {
        const info = (picker as Partial<UIPicking>).hoverInfo?.(hit);
        const parts = [info?.vessels != null ? `${info.vessels} ${info.vessels === 1 ? "vessel" : "vessels"} here` : "",
          !fleetCurrent ? "supply readings not current"
            : info?.supplyShare != null ? `${(info.supplyShare * 100).toFixed(1)} % of attributed supply` : ""];
        return parts.filter(Boolean).join(" · ");
      });
    }
    for (const id of Object.keys(PLACE_NAME)) {
      const hit: PickHit = { kind: "landmark", id };
      consider(hit, PLACE_NAME[id]!, () => {
        const info = (picker as Partial<UIPicking>).hoverInfo?.(hit);
        return info?.vessels != null ? `${info.vessels} ${info.vessels === 1 ? "vessel" : "vessels"} here` : "";
      });
    }
    found.sort((a, b) => a.d - b.d);
    return found.slice(0, LOUPE_NOTES_MAX).map(({ key, hit, label, detail }) => ({ key, hit, label, detail }));
  }
}
