import { lazy, Suspense, useState } from "react";

export interface RitePerformance { stop(): void; readonly done: Promise<void> }
/** Loads its audio module with a dynamic import (never at first paint) and starts on the context the click created. */
export type RiteStart = (ctx: AudioContext, onCaption: (text: string) => void) => Promise<RitePerformance>;

const Player = lazy(() => import("./AudioRitePlayer").catch(() => ({ default: () => <p className="hb-caption">The sound could not load; nothing was played.</p> })));

/**
 * An audible rite, started only by an explicit click. The click itself creates the AudioContext (so every browser
 * counts it as gestured); the player, its captions and Stop load as their own chunk.
 */
export function AudioRite({ label, start }: { label: string; start: RiteStart }) {
  const [first, setFirst] = useState<AudioContext | null | undefined>(undefined);
  if (first === undefined) {
    return <button type="button" className="hb-textbtn" onClick={() => setFirst(typeof AudioContext === "function" ? new AudioContext() : null)}>{label}</button>;
  }
  return <Suspense fallback={<p className="hb-caption">Tuning…</p>}><Player label={label} start={start} first={first} /></Suspense>;
}
