import { useEffect, useRef, useState } from "react";
import { useStore } from "../hooks";
import type { RitePerformance, RiteStart } from "./AudioRite";

/**
 * The rite's player (lazy): a live caption for every sound, the transcript so far, and a Stop button (Escape stops
 * too). It stops on unmount, on replay and when the harbour sound is switched off. It plays first on the context the
 * launching click created; a replay click creates its own.
 */
export default function AudioRitePlayer({ label, start, first, onClaim }: { label: string; start: RiteStart; first: AudioContext | null; onClaim?: () => void; onFail?: () => void }) {
  const store = useStore();
  const [phase, setPhase] = useState<"idle" | "loading" | "playing" | "failed">("idle");
  const [lines, setLines] = useState<string[]>([]);
  const live = useRef<{ ctx: AudioContext; perf: RitePerformance | null } | null>(null);
  const teardown = useRef<Promise<void>>(Promise.resolve());
  const epoch = useRef(0), startRef = useRef(start), usedFirst = useRef(false);
  useEffect(() => { startRef.current = start; }, [start]);
  const halt = (): Promise<void> => {
    const cur = live.current;
    live.current = null; epoch.current++;
    if (!cur) return teardown.current;
    cur.perf?.stop();
    const done = (cur.perf?.done ?? Promise.resolve()).catch(() => {}).then(() => cur.ctx.close().catch(() => {}));
    teardown.current = teardown.current.then(() => done, () => done);
    return teardown.current;
  };
  const play = async (given?: AudioContext | null) => {
    const prevDone = halt();
    const id = epoch.current;
    const make = () => typeof AudioContext === "function" ? new AudioContext() : null;
    const ctx = given === undefined ? make() : given && given.state !== "closed" ? given : given === null ? null : make();
    if (!ctx) { setLines(["Web Audio is not available in this browser; nothing was played."]); setPhase("failed"); return; }
    live.current = { ctx, perf: null };
    setLines([]); setPhase("loading");
    try {
      await prevDone;
      if (epoch.current !== id) { if (ctx.state !== "closed") void ctx.close().catch(() => {}); return; }
      await ctx.resume();
      if (epoch.current !== id) { if (ctx.state !== "closed") void ctx.close().catch(() => {}); return; }
      const perf = await startRef.current(ctx, (text) => { if (epoch.current === id) setLines((old) => [...old, text]); });
      if (epoch.current !== id) { perf.stop(); void perf.done.catch(() => {}).then(() => ctx.close().catch(() => {})); return; }
      live.current = { ctx, perf }; setPhase("playing");
      await perf.done;
      if (epoch.current === id) { live.current = null; void ctx.close().catch(() => {}); setPhase("idle"); }
    } catch {
      if (epoch.current === id) { void halt(); setLines(["The sound could not start; nothing was played."]); setPhase("failed"); }
      else if (ctx.state !== "closed") void ctx.close().catch(() => {});
    }
  };
  useEffect(() => {
    onClaim?.();
    // the launching click's context plays once; a remount (StrictMode replays effects) makes its own
    void play(usedFirst.current ? undefined : first);
    usedFirst.current = true;
    const sound = store.ctx?.services?.get("sound");
    const off = sound?.subscribe(() => { if (sound.mode === "off" && live.current) { void halt(); setPhase("idle"); } });
    return () => { off?.(); void halt(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one first performance per launch
  }, [store]);
  const busy = phase === "loading" || phase === "playing";
  return <div onKeyDown={(e) => { if (e.key === "Escape" && busy) { e.stopPropagation(); e.nativeEvent.stopPropagation(); halt(); setPhase("idle"); } }}>
    <button type="button" className="hb-textbtn" onClick={() => void play()}>{busy ? `${label} again` : label}</button>
    {busy && <button type="button" className="hb-textbtn" style={{ marginLeft: 12 }} onClick={() => { halt(); setPhase("idle"); }}>Stop</button>}
    <p className="hb-caption" aria-live="polite">{phase === "loading" ? "Tuning…" : lines.at(-1) ?? ""}</p>
    {lines.length > 1 && <details><summary className="hb-caption">Transcript</summary><ol className="hb-caption">{lines.map((l, i) => <li key={i}>{l}</li>)}</ol></details>}
  </div>;
}
