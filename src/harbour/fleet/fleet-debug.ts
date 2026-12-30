import * as THREE from "three";
import type { EngineContext, FrameState } from "../engine/types";
import type { HarbourSim } from "../sim/sim";
import { sampledKeelDistance } from "./wreck-cove";

/**
 * The fleet's dev overlay (?fleet=debug): counts, timings and a hull/land intersection audit. FleetSystem loads it by a
 * dynamic import behind import.meta.env.DEV, so no production chunk holds it.
 */

/** What the audit reads of a hull. */
export interface AuditHull { id: string; inst: number; wrecked: boolean; cx: number; cz: number; loa: number; beam: number }

/** One frame's readings for the overlay. */
export interface FleetDebugView {
  boats: readonly AuditHull[];
  mesh: THREE.BatchedMesh;
  sim: HarbourSim | undefined;
  stats: { full: number; lod: number; visible: number; moving: number; wakes: number };
  wrecks: number;
  covePieces: number;
  buoys: number;
  lines: number;
  ridingLights: number;
  cpuMs: number;
}

export class FleetDebugOverlay {
  private readonly el = document.createElement("div");
  private timer = 0;
  private auditTimer = 0;
  private audit = { land: 0, hull: 0, worst: "" };
  private readonly m4 = new THREE.Matrix4();

  constructor() {
    Object.assign(this.el.style, { position: "fixed", left: "10px", top: "10px", zIndex: "50", font: "12px/1.45 ui-monospace, monospace", color: "#F4ECD8", background: "rgba(16,24,30,0.78)", padding: "8px 10px", borderRadius: "4px", whiteSpace: "pre", pointerEvents: "none" });
    document.body.appendChild(this.el);
  }

  update(frame: FrameState, ctx: EngineContext, view: FleetDebugView): void {
    this.auditTimer -= frame.delta;
    if (this.auditTimer <= 0) { this.auditTimer = 0.5; this.runAudit(ctx, view); }
    this.timer -= frame.delta;
    if (this.timer > 0) return;
    this.timer = 0.25;
    const s = view.stats, st = view.sim?.stats;
    this.el.textContent = [
      `fleet  boats ${view.boats.length} · wrecks ${view.wrecks} (cove ${view.covePieces}) · buoys ${view.buoys}`,
      `view   visible ${s.visible} (full ${s.full} · lod ${s.lod}) · cast shadows ${view.mesh.castShadow ? "on" : "off"}`,
      `sim    under way ${st?.underWay ?? 0} · docked ${st?.docked ?? 0} · moored ${st?.moored ?? 0} · anchored ${st?.anchored ?? 0} · voyages ${st?.voyages ?? 0}`,
      `fx     wakes ${s.wakes} (moving ${s.moving}) · lines ${view.lines} · riding lights ${view.ridingLights}`,
      `cpu    ${view.cpuMs.toFixed(2)} ms/frame · draws (scene) ${window.__harbourStats?.drawCalls ?? "?"}`,
      `audit  hull overlaps ${this.audit.hull} · on land/piers ${this.audit.land}${this.audit.worst ? ` · ${this.audit.worst}` : ""}`,
    ].join("\n");
  }

  remove(): void { this.el.remove(); }

  /** Hull capsules vs each other and vs the static island (ground height field). */
  private runAudit(ctx: EngineContext, view: FleetDebugView): void {
    const ground = ctx.services.get("ground");
    const cell = 24, grid = new Map<number, AuditHull[]>();
    const key = (x: number, z: number) => (Math.floor(x / cell) + 512) * 4096 + (Math.floor(z / cell) + 512);
    let hull = 0, land = 0, worst = "", worstD = 0;
    for (const b of view.boats) {
      if (b.wrecked) continue;
      const k = key(b.cx, b.cz);
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(b);
    }
    const seg = (b: AuditHull): [number, number, number, number, number] => {
      view.mesh.getMatrixAt(b.inst, this.m4);
      const e = this.m4.elements; // column 0 = scaled bow axis
      const l = Math.hypot(e[0], e[2]) || 1, fx = e[0] / l, fz = e[2] / l;
      const hl = Math.max(0, b.loa * 0.5 - b.beam * 0.5);
      return [b.cx - fx * hl, b.cz - fz * hl, b.cx + fx * hl, b.cz + fz * hl, b.beam * 0.45];
    };
    for (const b of view.boats) {
      if (b.wrecked) continue;
      const keel = seg(b), [ax, az, bx, bz, r] = keel;
      const gb = ground?.bounds;
      if (ground && gb && b.cx > gb[0] && b.cx < gb[2] && b.cz > gb[1] && b.cz < gb[3]) {
        for (const t of [0.0, 0.5, 1.0]) {
          const px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
          const gh = ground.heightAt(px, pz);
          if (gh > 0.35) { land++; if (gh > worstD) { worstD = gh; worst = `${b.id} on land/pier (+${gh.toFixed(1)} m)`; } break; }
        }
      }
      const gx = Math.floor(b.cx / cell), gz = Math.floor(b.cz / cell);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        for (const o of grid.get((gx + i + 512) * 4096 + (gz + j + 512)) ?? []) {
          if (o.inst <= b.inst) continue;
          const other = seg(o);
          const pen = r + other[4] - sampledKeelDistance(keel, other);
          if (pen > 0.3) { hull++; if (pen > worstD) { worstD = pen; worst = `${b.id} × ${o.id} (${pen.toFixed(1)} m)`; } }
        }
      }
    }
    this.audit = { hull, land, worst };
  }
}
