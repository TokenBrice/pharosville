import { optionalLazy } from "../OptionalLazy";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";

export interface RitePerformance { stop(): void; readonly done: Promise<void> }
/** Loads its audio module with a dynamic import (never at first paint) and starts on the context the click created. */
export type RiteStart = (ctx: AudioContext, onCaption: (text: string) => void) => Promise<RitePerformance>;

export function createRiteContext(): AudioContext | null {
  try { return typeof AudioContext === "function" ? new AudioContext() : null; }
  catch { return null; }
}

const Player = optionalLazy(() => import("./AudioRitePlayer"));

/**
 * An audible rite, started only by an explicit click. The click itself creates the AudioContext (so every browser
 * counts it as gestured); this launcher owns that context and closes it on unmount or import failure until claimed.
 */
export function AudioRite({ label, start }: { label: string; start: RiteStart }) {
  const [first, setFirst] = useState<AudioContext | null | undefined>(undefined);
  const owned = useRef<AudioContext | null>(null);
  const claim = useCallback(() => { owned.current = null; }, []);
  const releaseOwned = useCallback(() => {
    const ctx = owned.current;
    owned.current = null;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
  }, []);
  useEffect(() => releaseOwned, [releaseOwned]);
  if (first === undefined) {
    return <button type="button" className="hb-textbtn" onClick={() => {
      const ctx = createRiteContext();
      owned.current = ctx;
      setFirst(ctx);
    }}>{label}</button>;
  }
  return <Suspense fallback={<p className="hb-caption">Tuning…</p>}><Player label={label} start={start} first={first} onClaim={claim} onFail={releaseOwned} /></Suspense>;
}
