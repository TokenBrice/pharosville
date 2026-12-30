import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { parseSubjectUrl, PROOF_LENSES, restrikeUrl, type ProofLens, type RestrikePose } from "@shared/lib/selection-link";
import { useStore } from "./hooks";
import type { HarbourUIStore } from "./store";
import { composePostcard, emboss, OBAN_MAX_PX, postcardCaption, type EmbossSpot, type PostcardFrame, type PostcardReceipt } from "./postcard";

type View = "current" | "low" | "oban2" | "oban3";
type Print = HTMLCanvasElement & { emboss?: EmbossSpot };
type Card = { lens: ProofLens; url: string; file: string; caption: string; blob: Blob; print: Print; cap: ReturnType<typeof postcardCaption>; json: string; restrike: string | null; note: string };
/** The woodblock press's proof hooks (engine/woodblock-post.ts); each is optional and absent on legacy harbours. */
type Press = { setSuriProgress?: (t: number) => void; setProofLens?: (lens: ProofLens) => void; setPrintTile?: (ox: number, oy: number, scale: number) => void };
const pressOf = (store: HarbourUIStore): Press | null => (store.ctx?.services?.get("post")?.woodblock as Press | null | undefined) ?? null;

const LENS_NAME: Record<ProofLens, string> = { "nishiki-e": "Nishiki-e", "aizuri-e": "Aizuri-e", "sumi-zuri": "Sumi-zuri" };
const toPrintLens = (l: string | undefined): ProofLens => l === "sumi" || l === "sumi-zuri" ? "sumi-zuri" : l === "aizuri" || l === "aizuri-e" ? "aizuri-e" : "nishiki-e";
const SURI_STAGES = ["Keyblock: sumi", "Bokashi gradation", "Mineral colour", "Gilt", "Finished print"];
const SURI_MS = 6000;
/** The low harbour view's fixed lens (store.captureFrame's printFrom pose). */
const LOW_POSE: RestrikePose = { target: [-163, 33, -108], distance: 127, pitchDeg: 1.7, yawDeg: 40, fovDeg: 56 };
const deg = (rad: number) => rad * 180 / Math.PI;

function poseSnapshot(store: HarbourUIStore, low: boolean): RestrikePose | null {
  try {
    const rig = store.ctx.rig, cam = store.ctx.camera;
    return low ? LOW_POSE : { target: [rig.target.x, rig.target.y, rig.target.z], distance: rig.distance, pitchDeg: deg(rig.pitch), yawDeg: deg(rig.yaw), fovDeg: cam.fov };
  } catch { return null; }
}

function restrikeFor(receipt: PostcardReceipt, pose: RestrikePose | null, lens: ProofLens): string | null {
  if (!pose) return null;
  try { return restrikeUrl(parseSubjectUrl(new URL(receipt.sourceUrl)).subject, pose, lens); } catch { return null; }
}

/** The Raking Light: a light swept round the sheet, revealing the blind-embossed sun-wheel over the preview. */
function RakingLight({ card, low }: { card: Card; low: boolean }) {
  const { print, cap: { palette } } = card;
  const [angle, setAngle] = useState(225);
  const ref = useRef<HTMLCanvasElement>(null);
  const spot = print.emboss;
  useEffect(() => {
    const c = ref.current?.getContext("2d");
    if (!c || !spot) return;
    const k = c.canvas.width / print.width;
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    emboss(c, { x: spot.x * k, y: spot.y * k, r: spot.r * k }, angle * Math.PI / 180, 0.9, palette);
  }, [angle, spot, print, palette]);
  return <>
    <div style={{ position: "relative" }}>
      <img src={card.url} alt={low ? "Woodblock print of the low view across the harbour" : "Woodblock print of the harbour"} style={{ display: "block", width: "100%" }} />
      {spot &&     <canvas ref={ref} aria-hidden="true" width={Math.round(print.width / 4)} height={Math.round(print.height / 4)}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} />}
    </div>
    {spot && <label className="hb-caption" style={{ display: "block", position: "relative" }}>Raking light (reveals the blind-embossed sun-wheel)
      <input type="range" min={0} max={355} step={5} value={angle} onChange={(e) => setAngle(Number(e.currentTarget.value))} style={{ width: "100%" }} />
    </label>}
  </>;
}

/** Native modality owns focus containment; the generation guards late capture/encoding results. */
export function Postcard() {
  const store = useStore();
  const [phase, setPhase] = useState<"closed" | "creating" | "ready" | "failed">("closed");
  const [view, setView] = useState<View>("current");
  const [pending, setPendingView] = useState<View>("current");
  const [cards, setCards] = useState<Partial<Record<View, Card>>>({});
  const card = cards[view];
  const [lowFailed, setLowFailed] = useState(false);
  const [copy, setCopy] = useState<"idle" | "copied" | "fallback">("idle");
  const [notice, updateNotice] = useState("");
  const setNotice = (text: string) => { setCopy("idle"); updateNotice(text); };
  const [lens, setLens] = useState<ProofLens>("nishiki-e");
  const [suri, setSuri] = useState<number | null>(null);
  const [restrikeShown, setRestrikeShown] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), save = useRef<HTMLAnchorElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const urls = useRef(new Map<View, string>());
  const pendingCapture = useRef<AbortController | null>(null);
  const generation = useRef(0), open = useRef(false);
  const take = useRef<(view?: View) => void>(() => {});
  const lensRef = useRef<ProofLens>("nishiki-e");
  const openedLensRef = useRef<ProofLens>("nishiki-e");
  const tileResetRef = useRef<() => void>(() => {});
  const suriStop = useRef<() => void>(() => {});

  useEffect(() => {
    const activeUrls = urls.current;
    const replaceUrl = (view: View, url: string) => {
      const old = activeUrls.get(view);
      if (old) URL.revokeObjectURL(old);
      activeUrls.set(view, url);
    };
    let alive = true;
    const shoot = async (next: View, signal: AbortSignal): Promise<{ shot: PostcardFrame; maxPx?: number; note: string }> => {
      if (next !== "oban2" && next !== "oban3") return { shot: await store.captureFrame(next === "low", signal), note: "" };
      const tile = pressOf(store)?.setPrintTile;
      if (!tile) return { shot: await store.captureFrame(false, signal), note: "This harbour's press cannot tile: printed from a single frame." };
      const cam = store.ctx?.camera as { setViewOffset?: (fw: number, fh: number, x: number, y: number, w: number, h: number) => void; clearViewOffset?: () => void } | undefined;
      const renderer = store.ctx?.renderer;
      const resetTile = () => {
        cam?.clearViewOffset?.();
        tile.call(pressOf(store), 0, 0, 1);
      };
      try {
        const press = await import("./oban-press");
        signal.throwIfAborted();
        // WebGLRenderer reads only set(...).floor(). Keep Three out of this UI chunk.
        const buf = {
          x: 0, y: 0,
          set(x: number, y: number) { this.x = x; this.y = y; return this; },
          floor() { return this.set(Math.floor(this.x), Math.floor(this.y)); },
        };
        renderer?.getDrawingBufferSize?.(buf as Parameters<typeof renderer.getDrawingBufferSize>[0]);
        const cw = buf.x || renderer?.domElement?.width || 1600, ch = buf.y || renderer?.domElement?.height || 1000;
        tileResetRef.current = resetTile;
        const applyTile = (x: number, y: number, k: number) => {
          if (k === 1 && x === 0 && y === 0) { if (tileResetRef.current === resetTile) resetTile(); return; }
          const fw = Math.round(cw * k), fh = Math.round(ch * k);
          const vx = Math.round(x * fw), vy = Math.round(y * fh);
          cam?.setViewOffset?.(fw, fh, vx, vy, cw, ch);
          // uPrintTile maps pg = p * (1/k) + offset: keep offset in screen-px (vx/k, (fh - vy - ch)/k) for exact seam continuity
          tile.call(pressOf(store), vx / k, (fh - vy - ch) / k, 1 / k);
        };
        return { shot: await press.pullTiles((s, idx) => store.captureFrame(false, s ?? signal, { skipDelay: (idx ?? 0) > 0 }), applyTile, next === "oban2" ? 2 : 3, signal), maxPx: OBAN_MAX_PX, note: "" };
      } catch (error) {
        if (signal.aborted) throw error;
        return { shot: await store.captureFrame(false, signal), note: "The harbour changed between tiles: printed from a single frame." };
      } finally {
        if (tileResetRef.current === resetTile) tileResetRef.current = () => {};
      }
    };
    const capture = async (next: View = "current") => {
      if (pendingCapture.current) return;
      const controller = pendingCapture.current = new AbortController();
      setLowFailed(false);
      const id = ++generation.current;
      const capturedLens = lensRef.current;
      const capturedPose = poseSnapshot(store, next === "low");
      setRestrikeShown(false);
      setPendingView(next); setPhase("creating"); setNotice("");
      try {
        const { shot: { frame, receipt }, maxPx, note } = await shoot(next, controller.signal);
        if (!alive || id !== generation.current) return;
        const cap = postcardCaption(receipt);
        let print: Print;
        try { print = maxPx ? await composePostcard(frame, cap, { maxPx }) : await composePostcard(frame, cap); }
        finally { if (maxPx) frame.width = 0; }
        if (!alive || id !== generation.current) return;
        const blob = await new Promise<Blob | null>((resolve) => print.toBlob(resolve, "image/png"));
        if (!alive || id !== generation.current) return;
        if (!blob) throw new Error("postcard encoding failed");
        const url = URL.createObjectURL(blob);
        replaceUrl(next, url);
        const restrike = restrikeFor(receipt, capturedPose, capturedLens);
        const json = JSON.stringify({ receipt, plate: cap.plate, lens: capturedLens, restrike, view: next });
        setCards((prev) => ({ ...prev, [next]: { lens: capturedLens, url, file: cap.file, caption: cap.text, blob, print, cap, json, restrike, note } }));
        setView(next);
        setPhase("ready");
        // the receipt rides inside the PNG (an iTXt chunk); the link is swapped only once the bytes are re-sealed
        void import("./oban-press").then((press) => press.withProvenance(blob, json)).then((tagged) => {
          if (!tagged || !alive || !open.current || id !== generation.current || activeUrls.get(next) !== url) return;
          const sealed = URL.createObjectURL(tagged);
          replaceUrl(next, sealed);
          setCards((prev) => prev[next]?.url === url ? { ...prev, [next]: { ...prev[next]!, url: sealed, blob: tagged } } : prev);
        }).catch(() => { /* the plain PNG stays */ });
      } catch {
        if (!alive || id !== generation.current) return;
        if (activeUrls.size) { setLowFailed(true); setPhase("ready"); }
        else setPhase("failed");
      } finally { if (pendingCapture.current === controller) pendingCapture.current = null; }
    };
    take.current = (next) => { void capture(next); };
    const unsubscribe = store.onPostcard(() => {
      if (open.current || pendingCapture.current || document.querySelector("dialog[open]")) return;
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body
        ? active : document.querySelector<HTMLElement>(".hb-mark-btn");
      open.current = true;
      const initialLens = toPrintLens(store.getSnapshot().proofLens);
      openedLensRef.current = initialLens;
      lensRef.current = initialLens;
      setLens(initialLens);
      for (const direction of ["up", "down", "left", "right"] as const) store.keyPan(direction, false);
      store.stopAutomation();
      void capture();
    });
    return () => {
      alive = false;
      const wasOpen = open.current;
      open.current = false; unsubscribe();
      suriStop.current();
      pendingCapture.current?.abort(); pendingCapture.current = null;
      tileResetRef.current(); tileResetRef.current = () => {};
      if (wasOpen && lensRef.current !== openedLensRef.current) store.setProofLens?.(openedLensRef.current);
      activeUrls.forEach((url) => URL.revokeObjectURL(url)); activeUrls.clear();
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

  const applyLens = (next: ProofLens) => {
    lensRef.current = next; setLens(next);
    if (typeof store.setProofLens === "function") store.setProofLens(next);
    else pressOf(store)?.setProofLens?.(next);
  };

  const close = () => {
    generation.current++; open.current = false;
    suriStop.current();
    pendingCapture.current?.abort(); pendingCapture.current = null;
    tileResetRef.current(); tileResetRef.current = () => {};
    if (lensRef.current !== openedLensRef.current) applyLens(openedLensRef.current);
    dialog.current?.close(); setPhase("closed"); setCards({}); setView("current"); setNotice(""); setRestrikeShown(false);
    urls.current.forEach((url) => URL.revokeObjectURL(url)); urls.current.clear();
  };

  const choose = (next: View) => {
    if (cards[next]) {
      generation.current++; setRestrikeShown(false); setLowFailed(false); setNotice(""); setView(next);
    } else take.current(next);
  };
  const repull = () => take.current(view);
  const valid = (id: number) => open.current && id === generation.current;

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

  /** Copy the PNG itself; where the browser cannot hold an image on the clipboard, say so plainly. */
  const copyPng = async () => {
    if (!card) return;
    const id = generation.current;
    const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
    if (!Item || typeof navigator.clipboard?.write !== "function") { setNotice("This browser cannot copy images to the clipboard. Use Save instead."); return; }
    try { await navigator.clipboard.write([new Item({ "image/png": card.blob })]); if (valid(id)) setNotice("Print copied as a PNG."); }
    catch { if (valid(id)) setNotice("The clipboard refused the image. Use Save instead."); }
  };

  const saveDiptych = async () => {
    if (!card) return;
    const id = generation.current;
    setNotice("Setting the receipt verso…");
    try {
      const press = await import("./oban-press");
      if (!valid(id)) return;
      const blob = await press.toPng(press.diptych(card.print, press.verso(card.cap, card.print.height)));
      if (!blob || !valid(id)) { if (valid(id)) setNotice("The diptych could not be set."); return; }
      const sealed = await press.withProvenance(blob, card.json) ?? blob;
      if (!valid(id)) return;
      const url = URL.createObjectURL(sealed), a = document.createElement("a");
      a.href = url; a.download = card.file.replace(/\.png$/, "-diptych.png"); a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setNotice(`Diptych saved as ${a.download}.`);
    } catch { if (valid(id)) setNotice("The diptych could not be set."); }
  };

  const copyRestrike = async () => {
    if (!card?.restrike) return;
    const id = generation.current;
    try { await navigator.clipboard.writeText(card.restrike); if (!valid(id)) return; setNotice("Restrike link copied: it re-frames this exact plate."); setRestrikeShown(false); }
    catch { if (valid(id)) setRestrikeShown(true); }
  };

  /** The Living Suri: six seconds of the block proof pulled colour by colour (stepped, never swept, under reduced motion). */
  const pullSuri = () => {
    const press = pressOf(store);
    if (!press?.setSuriProgress) return;
    suriStop.current();
    const set = (t: number) => { press.setSuriProgress?.(t); setSuri(Math.min(SURI_STAGES.length - 1, Math.floor(t * (SURI_STAGES.length - 1) + 1e-6))); };
    let raf = 0;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const finish = () => { cancelAnimationFrame(raf); timers.forEach(clearTimeout); press.setSuriProgress?.(1); setSuri(null); suriStop.current = () => {}; };
    suriStop.current = finish;
    if (store.getSnapshot().reducedMotion) {
      SURI_STAGES.forEach((_, i) => timers.push(setTimeout(() => set(i / (SURI_STAGES.length - 1)), i * (SURI_MS / SURI_STAGES.length))));
      timers.push(setTimeout(() => { finish(); setNotice("Proof pulled: the finished print."); }, SURI_MS));
      return;
    }
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / SURI_MS);
      set(t);
      if (t < 1) raf = requestAnimationFrame(step); else { finish(); setNotice("Proof pulled: the finished print."); }
    };
    set(0);
    raf = requestAnimationFrame(step);
  };

  if (phase === "closed") return null;
  const press = pressOf(store);
  // "Pull a Print": the museum woodblock plate (postcard.ts). The dialog keeps its accessible name, Postcard (P).
  return <dialog ref={dialog} className="hb-postcard hb-paper hb-neat" aria-label="Postcard"
    onCancel={(e) => { e.preventDefault(); close(); }} onClose={(event) => { if (open.current && !event.currentTarget.open) close(); }}>
    <h2 className="hb-postcard-title">Pull a Print</h2>
    {phase === "creating" && !card && <p role="status">Pulling a print…</p>}
    {phase === "failed" && <><p role="alert">The postcard could not be created.</p><button type="button" className="hb-control" onClick={() => take.current()}>Try again</button></>}
    {card && <>
      <RakingLight card={card} low={view === "low"} />
      <p className="hb-caption" tabIndex={0} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>{card.caption}</p>
      {card.note && <p className="hb-caption" role="note">{card.note}</p>}
      <div role="status" aria-live="polite">{phase === "creating" ? (pending === "low" ? "Pulling the low harbour view…" : pending === "current" ? "Pulling a fresh print…" : "Pulling an Ōban print, tile by tile…")
        : suri != null ? `Suri: ${SURI_STAGES[suri]}` : copy === "copied" ? "Caption copied." : notice}</div>
      {copy === "fallback" && <label>Copy this caption:
        <textarea aria-label="Copy this caption:" readOnly value={card.caption} rows={8}
          ref={(el) => { if (el) { el.focus({ preventScroll: true }); el.select(); } }}
          onFocus={(e) => e.currentTarget.select()} style={{ width: "100%" }} />
      </label>}
      {restrikeShown && card.restrike && <label className="hb-caption">Restrike link:
        <input aria-label="Restrike link:" readOnly value={card.restrike} onFocus={(e) => e.currentTarget.select()} style={{ width: "100%" }} />
      </label>}
    </>}
    {lowFailed && <p role="alert">The {pending === "low" ? "low view" : "print"} could not be created. Your original postcard is still available.</p>}
    {card && <div className="hb-postcard-actions" role="group" aria-label="Press-proof lens" style={{ flexWrap: "wrap" }}>
      {PROOF_LENSES.map((l) => <button key={l} type="button" className="hb-pill" aria-pressed={lens === l} disabled={!press?.setProofLens || phase === "creating"} onClick={() => applyLens(l)}>{LENS_NAME[l]}</button>)}
      <button type="button" className="hb-control" disabled={!press?.setSuriProgress || suri != null || phase === "creating"} onClick={pullSuri}>Pull block proof (<i lang="ja">Suri</i>)</button>
      {suri != null && <button type="button" className="hb-control" onClick={() => suriStop.current()}>Stop proof</button>}
      {!press?.setSuriProgress && <span className="hb-caption">This harbour&rsquo;s press has no proof stages.</span>}
    </div>}
    <div className="hb-postcard-actions" style={{ flexWrap: "wrap" }}>
      {card && <select className="hb-control" aria-label="Postcard view" value={view} disabled={phase === "creating"}
        onChange={(e) => choose(e.currentTarget.value as View)}>
        <option value="current">Current view</option>
        <option value="low">Low harbour view</option>
        <option value="oban2">Ōban print, 2×2 tiles</option>
        <option value="oban3">Ōban print, 3×3 tiles</option>
      </select>}
      {phase === "ready" && card && <button type="button" className="hb-control" onClick={() => void copyCaption()}>Copy caption</button>}
      {phase === "ready" && card && <a ref={save} className="hb-control" href={card.url} download={card.file}>Save</a>}
      {phase === "ready" && card && <button type="button" className="hb-control" onClick={() => void copyPng()}>Copy PNG</button>}
      {phase === "ready" && card && <button type="button" className="hb-control" onClick={() => void saveDiptych()}>Save diptych</button>}
      {phase === "ready" && card?.restrike && <button type="button" className="hb-control" onClick={() => void copyRestrike()}>Copy restrike link</button>}
      {phase === "ready" && card && lens !== card.lens && <button type="button" className="hb-control" onClick={repull}>Pull again with this lens</button>}
      <button type="button" className="hb-control" onClick={close}>Close</button>
    </div>
  </dialog>;
}
