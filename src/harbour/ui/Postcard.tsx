import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "./hooks";
import { composePostcard, postcardCaption } from "./postcard";

type View = "current" | "low";
type Card = { url: string; file: string; caption: string };

/** Native modality owns focus containment; the generation guards late capture/encoding results. */
export function Postcard() {
  const store = useStore();
  const [phase, setPhase] = useState<"closed" | "creating" | "ready" | "failed">("closed");
  const [view, setView] = useState<View>("current");
  const [cards, setCards] = useState<Partial<Record<View, Card>>>({});
  const card = cards[view];
  const [lowFailed, setLowFailed] = useState(false);
  const [copy, setCopy] = useState<"idle" | "copied" | "fallback">("idle");
  const dialog = useRef<HTMLDialogElement>(null), save = useRef<HTMLAnchorElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const urls = useRef<string[]>([]);
  const pending = useRef<AbortController | null>(null);
  const generation = useRef(0), open = useRef(false);
  const take = useRef<(view?: View) => void>(() => {});

  useEffect(() => {
    const activeUrls = urls.current;
    let alive = true;
    const capture = async (next: View = "current") => {
      if (pending.current) return;
      const controller = pending.current = new AbortController();
      setLowFailed(false);
      const id = ++generation.current;
      setPhase("creating");
      setCopy("idle");
      try {
        const { frame, receipt } = await store.captureFrame(next === "low", controller.signal);
        if (!alive || id !== generation.current) return;
        const cap = postcardCaption(receipt);
        const print = await composePostcard(frame, cap);
        if (!alive || id !== generation.current) return;
        const blob = await new Promise<Blob | null>((resolve) => print.toBlob(resolve, "image/png"));
        if (!alive || id !== generation.current) return;
        if (!blob) throw new Error("postcard encoding failed");
        const url = URL.createObjectURL(blob);
        activeUrls.push(url);
        setCards((prev) => ({ ...prev, [next]: { url, file: cap.file, caption: cap.text } }));
        setView(next);
        setPhase("ready");
      } catch {
        if (!alive || id !== generation.current) return;
        if (next === "low") { setLowFailed(true); setPhase("ready"); }
        else setPhase("failed");
      } finally { if (pending.current === controller) pending.current = null; }
    };
    take.current = (next) => { void capture(next); };
    const unsubscribe = store.onPostcard(() => {
      if (open.current || pending.current || document.querySelector("dialog[open]")) return;
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body
        ? active : document.querySelector<HTMLElement>(".hb-mark-btn");
      open.current = true;
      for (const direction of ["up", "down", "left", "right"] as const) store.keyPan(direction, false);
      store.stopAutomation();
      void capture();
    });
    return () => {
      alive = false; open.current = false; unsubscribe();
      pending.current?.abort(); pending.current = null;
      activeUrls.splice(0).forEach((url) => URL.revokeObjectURL(url));
    };
  }, [store]);

  // Move focus with the DOM commit. A late Save effect must never steal it back on a quick close.
  useLayoutEffect(() => {
    if (phase === "closed") {
      const origin = opener.current;
      opener.current = null;
      if (!origin) return;
      const target = origin.isConnected && !origin.closest("[inert]") ? origin : document.querySelector<HTMLElement>(".hb-mark-btn");
      target?.focus({ preventScroll: true });
      return;
    }
    if (!dialog.current?.open) dialog.current?.showModal();
    if (phase === "ready") save.current?.focus({ preventScroll: true });
  }, [phase]);

  const close = () => {
    generation.current++; open.current = false;
    pending.current?.abort(); pending.current = null;
    dialog.current?.close(); setPhase("closed"); setCards({}); setView("current");
    urls.current.splice(0).forEach((url) => URL.revokeObjectURL(url));
  };

  const choose = (next: View) => {
    if (cards[next]) {
      generation.current++; setCopy("idle"); setView(next);
    } else take.current(next);
  };

  const copyCaption = async () => {
    if (!card) return;
    const id = generation.current;
    try {
      await navigator.clipboard.writeText(card.caption);
      if (open.current && id === generation.current) setCopy("copied");
    } catch {
      if (open.current && id === generation.current) setCopy("fallback");
    }
  };

  if (phase === "closed") return null;
  // "Pull a Print": the museum woodblock plate (postcard.ts). The dialog keeps its accessible name, Postcard (P).
  return <dialog ref={dialog} className="hb-postcard hb-paper hb-neat" aria-label="Postcard"
    onCancel={(e) => { e.preventDefault(); close(); }} onClose={() => { if (open.current) close(); }}>
    <h2 className="hb-postcard-title">Pull a Print</h2>
    {phase === "creating" && !card && <p role="status">Pulling a print…</p>}
    {phase === "failed" && <><p role="alert">The postcard could not be created.</p><button type="button" className="hb-control" onClick={() => take.current()}>Try again</button></>}
    {card && <>
      <img src={card.url} alt={view === "low" ? "Woodblock print of the low view across the harbour" : "Woodblock print of the harbour"} />
      <p className="hb-caption" tabIndex={0} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>{card.caption}</p>
      <div role="status" aria-live="polite">{phase === "creating" ? "Pulling the low harbour view…" : copy === "copied" && "Caption copied."}</div>
      {copy === "fallback" && <label>Copy this caption:
        <textarea aria-label="Copy this caption:" readOnly value={card.caption} rows={8}
          ref={(el) => { if (el) { el.focus({ preventScroll: true }); el.select(); } }}
          onFocus={(e) => e.currentTarget.select()} style={{ width: "100%" }} />
      </label>}
    </>}
    {lowFailed && <p role="alert">The low view could not be created. Your original postcard is still available.</p>}
    <div className="hb-postcard-actions" style={{ flexWrap: "wrap" }}>
      {card && <select className="hb-control" aria-label="Postcard view" value={view} disabled={phase === "creating"}
        onChange={(e) => choose(e.currentTarget.value as View)}>
        <option value="current">Current view</option>
        <option value="low">Low harbour view</option>
      </select>}
      {phase === "ready" && card && <button type="button" className="hb-control" onClick={() => void copyCaption()}>Copy caption</button>}
      {phase === "ready" && card && <a ref={save} className="hb-control" href={card.url} download={card.file}>Save</a>}
      <button type="button" className="hb-control" onClick={close}>Close</button>
    </div>
  </dialog>;
}
