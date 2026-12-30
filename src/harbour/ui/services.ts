/**
 * UI-facing service contracts. The UI reads engine services lazily (they are replaced on rebuild,
 * e.g. 'model'), so nothing here caches a service object for longer than a frame.
 */
import type { EngineContext } from "../engine/types";
import { TITANS, TITAN_NAMES } from "../fleet/titans";
import { isTokenizedFund, type Boat } from "../model/types";

export type PickKind = "boat" | "landmark" | "harbour" | "yard" | "wreck";

/**
 * What the pointer is over. boat → coin id; landmark → layout landmark / civic panel / sea-zone id;
 * harbour → chain name; yard → a pre-launch coin id (a hull on the Shipyard's slips); wreck → a dead coin id (its
 * wreck or memorial post in Wreck Cove).
 * `at`: the world point the pointer found it at (a pier is long; its tag hangs where you pointed).
 * Identity (sameHit) ignores `at`.
 */
export interface PickHit { kind: PickKind; id: string; at?: [number, number, number] }

/** CSS pixels relative to the viewport. `visible` is false when behind the camera or off screen. */
export interface ScreenPoint { x: number; y: number; visible: boolean }

/**
 * The UI's picker (ui/picking.ts). It composes the fleet's 'picking' service (exact rendered hulls,
 * see WorldPicking) with an analytic picker for landmarks, piers and sea areas, and adds world
 * positions for camera flights. It is internal to the UI, never registered as a service.
 */
export interface PickingService {
  beginFrame(): void;
  endFrame(): void;
  dispose(): void;
  pick(clientX: number, clientY: number, coarse?: boolean): PickHit | null;
  choices?(clientX: number, clientY: number): PickHit[];
  /** The object's tag anchor (above the mast / roof) in viewport CSS px. */
  screenPosition(hit: PickHit, out?: ScreenPoint): ScreenPoint | null;
  /** The object's ground position (x, y, z), for camera flights. */
  worldPosition(hit: PickHit): [number, number, number] | null;
  /** A boat's waterline in viewport CSS px (chart-label leaders). */
  waterline(id: string, out?: ScreenPoint): ScreenPoint | null;
  /** True when the static island (terrain, buildings) hides the boat's hull and lower sail from the camera. */
  hidden(id: string): boolean;
  setHover(hit: PickHit | null): void;
  setSelected(hit: PickHit | null): void;
}

/** The fleet's 'picking' service shape (src/harbour/fleet/fleet-system.ts), read structurally. */
export interface WorldPicking {
  hullVariant(id: string): string | undefined;
  pick(clientX: number, clientY: number): { kind: "boat" | "landmark"; id: string } | null;
  screenPosition(kind: "boat" | "landmark", id: string): { x: number; y: number; visible: boolean };
  setHover(id: string | null): void;
  setSelected(id: string | null): void;
}

export const getModel = (ctx: EngineContext) => ctx.services.get("model") ?? null;
export const getSim = (ctx: EngineContext) => ctx.services.get("sim") ?? null;
export const getLayout = (ctx: EngineContext) => ctx.services.get("layout") ?? null;
/** v3 archipelago (continuous altitude camera, free orbit); tolerant of partial test stores. */
export const isArchipelago = (ctx: EngineContext | undefined): boolean => ctx?.services?.get("layout")?.version === 3;
export const getFeed = (ctx: EngineContext) => ctx.services.get("feed") ?? null;
export const getWorldPicking = (ctx: EngineContext) => ctx.services.get("picking") ?? null;
/** Use the installed hull when available. Before fleet installation the named roster is all we have. */
export function titanName(ctx: EngineContext, boat: Boat): string | undefined {
  if (isTokenizedFund(boat)) return;
  const variant = getWorldPicking(ctx)?.hullVariant(boat.id) ?? TITANS[boat.id];
  return TITAN_NAMES[variant];
}
export const getGround = (ctx: EngineContext) => ctx.services.get("ground") ?? null;

/** The fleet's 'cove' service (src/harbour/fleet/wreck-cove.ts CoveService), read structurally. */
export interface CoveMarkLike { id: string; x: number; y: number; z: number; top: number; len: number; memorial: boolean; lamp: [number, number, number] | null }
export interface CoveLike {
  readonly marks: readonly CoveMarkLike[];
  mark(id: string): CoveMarkLike | null;
  focus(hover: string | null, selected: string | null): void;
}
export const getCove = (ctx: EngineContext) => ctx.services.get("cove") ?? null;

export interface LighthouseLike { readonly period: number; readonly lit: boolean }
export const getLighthouse = (ctx: EngineContext) => ctx.services.get("lighthouse") ?? null;

export const sameHit = (a: PickHit | null | undefined, b: PickHit | null | undefined) =>
  a === b || (!!a && !!b && a.kind === b.kind && a.id === b.id);
