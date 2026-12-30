export interface RitePerformance { stop(): void; readonly done: Promise<void> }
/** Loads its audio module with a dynamic import (never at first paint) and starts on the context the click created. */
export type RiteStart = (ctx: AudioContext, onCaption: (text: string) => void) => Promise<RitePerformance>;

export function createRiteContext(): AudioContext | null {
  try { return typeof AudioContext === "function" ? new AudioContext() : null; }
  catch { return null; }
}
