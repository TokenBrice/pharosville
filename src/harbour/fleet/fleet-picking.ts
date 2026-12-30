import * as THREE from "three";
import type { EngineContext } from "../engine/types";
import { isPointOccluded, occlusionSources } from "../layout/geometry";
import type { HarbourLayout } from "../layout/types";
import type { ChartLens } from "./chart-lens";

export type PickHit = { kind: "boat"; id: string } | { kind: "landmark"; id: string };
export interface PickingService {
  /** Installed silhouette, including the kit fallback when a named hull is absent. */
  hullVariant(id: string): string | undefined;
  /** P2-A opt-in woodblock chart lens (chart-lens.ts): re-ink the fleet's cloth by one reading; null = her own colours. */
  setChartLens?(lens: ChartLens | null): void;
  /** The chart lens in force (null: none). */
  readonly chartLens?: ChartLens | null;
  pick(clientX: number, clientY: number): PickHit | null;
  /** Client-pixel position of a boat's masthead / a landmark's top; visible = in front and on screen. */
  screenPosition(kind: "boat" | "landmark", id: string): { x: number; y: number; visible: boolean };
  setHover(id: string | null): void;
  setSelected(id: string | null): void;
}

/** What the picker reads of a hull: her world picking sphere, masthead height and Atlas glyph swell. */
export interface PickHull {
  id: string;
  variant: { id: string };
  visible: boolean;
  cx: number; cy: number; cz: number; r: number;
  top: number;
  glyph?: number;
}

/** The fleet as the picker sees it, read live; hover, selection and the chart lens stay the fleet's own. */
export interface FleetPickingHost {
  ctx(): EngineContext | null;
  layout(): HarbourLayout | null;
  boats(): readonly PickHull[];
  boat(id: string): PickHull | undefined;
  chartLens(): ChartLens | null;
  setChartLens(lens: ChartLens | null): void;
  setHover(id: string | null): void;
  setSelected(id: string | null): void;
}

/** Ray picking against the drawn hulls and the landmarks, and their positions on screen (the 'picking' service). */
export class FleetPicking {
  constructor(private readonly host: FleetPickingHost) {}

  service(): PickingService {
    const ray = new THREE.Ray();
    const ndc = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    const sph = new THREE.Sphere();
    const segB = new THREE.Vector3(), pOnRay = new THREE.Vector3(), pOnSeg = new THREE.Vector3();
    const toNdc = (clientX: number, clientY: number): boolean => {
      const r = this.canvasRect();
      if (r.width <= 0 || r.height <= 0) return false;
      ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1, 0.5);
      return true;
    };
    const host = this.host;
    return {
      hullVariant: (id) => host.boat(id)?.variant.id,
      setChartLens: (lens) => host.setChartLens(lens),
      get chartLens() { return host.chartLens(); },
      pick: (cx, cy) => {
        const ctx = host.ctx();
        if (!ctx || !toNdc(cx, cy)) return null;
        const cam = ctx.camera;
        ray.origin.copy(cam.position);
        ray.direction.copy(ndc).unproject(cam).sub(cam.position).normalize();
        let best: PickHit | null = null, bestT = Infinity, bestProximity = Infinity;
        // The archipelago's exact BVH (arch piers, crags, roofs) when present, else the height field: a hull hidden
        // behind Heptastadion stone is never picked through it, and the height field can never overrule the BVH.
        const occluders = occlusionSources(ctx);
        for (const b of host.boats()) {
          if (!b.visible) continue;
          // a slim capsule-ish test: the hull sphere, shrunk toward the mast line for long hulls
          sph.center.set(b.cx, b.cy, b.cz); sph.radius = Math.max(b.r * 0.75, 3);
          const hit = ray.intersectSphere(sph, tmp);
          if (!hit || isPointOccluded(occluders, cam.position, tmp.x, tmp.y, tmp.z)) continue;
          const t = tmp.distanceTo(ray.origin);
          const proximity = Math.sqrt(ray.distanceSqToPoint(sph.center)) / Math.max(1, cam.position.distanceTo(sph.center));
          if (proximity < bestProximity || (proximity === bestProximity && (t < bestT || (t === bestT && b.id < (best?.id ?? ""))))) {
            bestProximity = proximity; bestT = t; best = { kind: "boat", id: b.id };
          }
        }
        if (best) return best;
        for (const lm of host.layout()?.landmarks ?? []) {
          const r = lm.footprint / 2;
          // vertical axis from the ground up: tall things are picked on their body, zones on their footprint
          const hgt = lm.footprint <= 30 ? Math.max(6, lm.footprint * 1.4) : 2;
          const segA = tmp.set(lm.position[0], lm.position[1], lm.position[2]);
          segB.set(lm.position[0], lm.position[1] + hgt, lm.position[2]);
          const d2 = ray.distanceSqToSegment(segA, segB, pOnRay, pOnSeg);
          if (d2 > r * r || isPointOccluded(occluders, cam.position, pOnRay.x, pOnRay.y, pOnRay.z)) continue;
          const t = pOnRay.distanceTo(ray.origin);
          if (t < bestT) { bestT = t; best = { kind: "landmark", id: lm.id }; }
        }
        return best;
      },
      screenPosition: (kind, id) => {
        const ctx = host.ctx();
        if (!ctx) return { x: 0, y: 0, visible: false };
        if (kind === "boat") {
          const b = host.boat(id);
          if (!b) return { x: 0, y: 0, visible: false };
          const g = b.glyph ?? 1;
          tmp.set(b.cx, b.cy - b.top * 0.4 * g + b.top * g, b.cz);
        } else {
          const lm = host.layout()?.landmarks.find((l) => l.id === id);
          if (!lm) return { x: 0, y: 0, visible: false };
          tmp.set(lm.position[0], lm.position[1] + (lm.footprint <= 30 ? lm.footprint * 1.2 : 4), lm.position[2]);
        }
        tmp.project(ctx.camera);
        const r = this.canvasRect();
        const x = r.left + (tmp.x * 0.5 + 0.5) * r.width, y = r.top + (-tmp.y * 0.5 + 0.5) * r.height;
        const visible = tmp.z > -1 && tmp.z < 1 && Math.abs(tmp.x) <= 1 && Math.abs(tmp.y) <= 1;
        return { x, y, visible };
      },
      setHover: (id) => host.setHover(id),
      setSelected: (id) => host.setSelected(id),
    };
  }

  /** The canvas' client rect, read once per resize (getBoundingClientRect allocates and forces layout). */
  private rect: { left: number; top: number; width: number; height: number } | null = null;
  private canvasRect(): { left: number; top: number; width: number; height: number } {
    if (!this.rect) {
      const r = this.host.ctx()!.renderer.domElement.getBoundingClientRect();
      this.rect = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    return this.rect;
  }

  resize(): void { this.rect = null; }
}
