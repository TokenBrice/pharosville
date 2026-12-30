import { useEffect, useRef, useState } from "react";
import { ArrivalShell } from "@/components/arrival-shell";
import type { ERROR_CODES } from "@/error-diagnostic";
import { reportClientError } from "@/error-reporter";
import { preloadDetails } from "../ui/details";
import { Engine } from "../engine/engine";
import { FAILURE_COPY, failureCode, isAbort, type BootFailureKind, type HarbourLifecycle } from "../engine/failure";
import { canViewportShowMap, isWidescreenViewport } from "@/systems/viewport-gate";
import { SYSTEMS } from "../systems";
import { publishPresentation, renderedPresentation } from "../ui/presentation";
import type { RenderedFleetState } from "../engine/types";
import { dismissPoster, POSTER_FADE_MS, resetPosterState } from "./poster";
import { arrivalFade, startWake, wakeDrifts, wantsWake } from "./wake";
import "./harbour-app.css";

/** Pending-only hold, measured from this mount's first composer-completed frame, not navigation/init. */
const DATA_WAIT_MS = 2000;
/** A prepared revision with an incomplete rendered fleet must not strand the poster indefinitely. */
const FLEET_WAIT_MS = 3000;
/** Sustained healthy runtime before the automatic graphics-remount budget is replenished. */
const HEALTHY_RESET_MS = 30_000;
/** Lazy overlay chunk retries after a post-start import/mount failure (the live world stays up). */
const UI_MOUNT_RETRY_MS = 750;
const UI_MOUNT_RETRIES = 2;
/** The arrival shell unmounts just after the 500 ms crossfade (poster, card and HUD together; poster.ts) has ended. */
const SHELL_GONE_MS = POSTER_FADE_MS + 100;

let automaticGraphicsRemounts = 0;
/** Test hook: reset the module-level automatic remount budget between component fixtures. */
export function resetGraphicsRemountBudget(): void { automaticGraphicsRemounts = 0; }
const admitted = () => isWidescreenViewport(screen.width, screen.height) && canViewportShowMap(innerWidth, innerHeight);
/** Post-reveal idle warmup: never compete with the crossfade's first DetailPanels parse. */
function scheduleIdleWarmup(run: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const timer = window.setTimeout(run, 1500);
  return () => clearTimeout(timer);
}

/** The canonical diagnostic code of each boot failure (error-diagnostic.ts drops codes it does not know). */
const BOOT_ERROR_CODE: Record<BootFailureKind, typeof ERROR_CODES[number]> = {
  loading: "asset-load", shader: "shader-link", "graphics-buffers": "renderer-create",
  "context-lost": "context-loss", frames: "frame-failure", unknown: "boot-failure",
};

type Stage = "recovering" | "loading" | "waiting" | "live" | "empty" | "partial" | "unavailable" | "failed";

const STAGE_TEXT: Record<Exclude<Stage, "failed">, string> = {
  loading: "Raising the harbour.",
  recovering: "The harbour’s graphics were interrupted. Restoring the view.",
  waiting: "Waiting for the fleet’s readings.",
  live: "The harbour is live.",
  empty: "The harbour is ready. No boats in the current readings.",
  partial: "Harbour ready; some boats could not be displayed.",
  unavailable: "Harbour ready; live readings unavailable.",
};

/**
 * Production mount of the Harbour: the same Engine + SYSTEMS + overlay UI as the dev entry
 * (src/harbour/main.ts), owned by React so the viewport gate can unmount it. Lazily loaded by
 * src/client.tsx only after both size checks pass, so blocked viewports never start the world
 * runtime or its /api/* feed.
 */
export function HarbourApp() {
  const worldRef = useRef<HTMLDivElement>(null);
  const uiRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage>("loading");
  const [shellGone, setShellGone] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<BootFailureKind>("unknown");
  /** Every overlay mount failed: the world stays live, but nothing on the page can be operated. */
  const [uiFailed, setUiFailed] = useState(false);
  const retry = () => {
    if (!admitted()) return;
    automaticGraphicsRemounts = 0; // the visitor asked: this attempt gets its own automatic recovery
    setStage("loading"); setShellGone(false); setAttempt((value) => value + 1);
  };

  useEffect(() => {
    const world = worldRef.current;
    const ui = uiRef.current;
    if (!world || !ui) return;
    // The window may have shrunk while this chunk loaded, before its resize event reached the gate. If it grows back
    // in the same way the gate never notices either, so wait for the room here.
    if (!admitted()) {
      const readmit = () => { if (admitted()) setAttempt((value) => value + 1); };
      window.addEventListener("resize", readmit);
      return () => window.removeEventListener("resize", readmit);
    }
    let cancelled = false;
    let engine: Engine | null = null;
    let unmountUI: (() => void) | null = null;
    let stopWatching: (() => void) | undefined;
    let stopLifecycle: (() => void) | undefined;
    let remounting = false;
    let failed = false;
    let released = false;
    let shellTimer = 0;
    let stopWake: (() => void) | null = null;
    let cancelIdleWarmup: (() => void) | null = null;
    let healthyTimer = 0;
    let uiRetryTimer = 0;
    let uiRetryCount = 0;
    let uiMounted = false;
    let pendingMarkFocus = false;
    let focusFallback: HTMLElement | null = null;
    let focusOrigin: HTMLElement | null = null;

    /** A throwing overlay teardown must not keep the engine alive or the poster away. */
    const dropOverlay = () => {
      const cleanup = unmountUI;
      unmountUI = null; uiMounted = false;
      try { cleanup?.(); } catch (error) { console.error("[harbour] overlay teardown failed", error); }
    };
    const restoreArrival = () => {
      stopWatching?.(); clearTimeout(shellTimer); stopWake?.(); stopWake = null;
      cancelIdleWarmup?.(); cancelIdleWarmup = null;
      clearTimeout(healthyTimer); healthyTimer = 0;
      clearTimeout(uiRetryTimer); uiRetryTimer = 0;
      dropOverlay(); setUiFailed(false);
      pendingMarkFocus = false; focusFallback = null; focusOrigin = null;
      resetPosterState(); setShellGone(false);
      const arrival = document.querySelector<HTMLElement>(".pv-arrival");
      if (arrival) arrival.inert = false;
    };
    const release = () => {
      if (released) return;
      released = true;
      stopLifecycle?.();
      clearTimeout(healthyTimer); healthyTimer = 0;
      clearTimeout(uiRetryTimer); uiRetryTimer = 0;
      dropOverlay(); engine?.dispose();
    };
    const fail = (code: BootFailureKind) => {
      if (failed) return;
      failed = true;
      clearTimeout(healthyTimer); healthyTimer = 0;
      clearTimeout(uiRetryTimer); uiRetryTimer = 0;
      restoreArrival(); engine?.abort(); setFailure(code); setStage("failed");
      reportClientError("render", { code: BOOT_ERROR_CODE[code] }, `harbour-boot:${code}`);
      void settled?.then(() => { if (!cancelled) release(); });
    };
    const remount = () => {
      if (remounting || failed) return;
      if (automaticGraphicsRemounts >= 1) { fail("context-lost"); return; }
      automaticGraphicsRemounts++; remounting = true;
      void settled.then(() => {
        if (cancelled || failed || !admitted()) return;
        release(); setStage("loading"); setAttempt((value) => value + 1);
      });
    };
    const lifecycle = ({ state, code }: HarbourLifecycle) => {
      if (cancelled) return;
      if (state === "RECOVERING") {
        clearTimeout(healthyTimer); healthyTimer = 0;
        if (automaticGraphicsRemounts >= 1) { fail(code ?? "context-lost"); return; }
        restoreArrival(); setStage("recovering");
        if (code === "shader") remount();
      } else if (state === "BOOTING" && code === "context-lost") {
        clearTimeout(healthyTimer); healthyTimer = 0;
        remount();
      }
      else if (state === "FAILED") fail(code ?? "unknown");
    };
    resetPosterState();
    const tryFocusMark = (): boolean => {
      const mark = ui.querySelector<HTMLElement>(".hb-mark-btn");
      if (!mark) return false;
      mark.focus({ preventScroll: true });
      pendingMarkFocus = false; focusFallback = null; focusOrigin = null;
      return true;
    };
    const focusStillOurs = () => {
      const active = document.activeElement;
      return !active || active === document.body || active === focusFallback
        || active === focusOrigin || !!focusOrigin?.contains(active);
    };
    // React may commit the overlay a turn after mountHarbourUI returns; hand focus over then, unless the user moved it.
    const retryMarkFocus = () => {
      if (cancelled || failed || !pendingMarkFocus) return;
      if (!focusStillOurs()) { pendingMarkFocus = false; focusFallback = null; focusOrigin = null; return; }
      tryFocusMark();
    };
    const scheduleMarkFocusRetry = () => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(retryMarkFocus);
      else window.setTimeout(retryMarkFocus, 0);
    };
    const finishMountFocus = () => {
      if (!pendingMarkFocus) return;
      if (!focusStillOurs()) { pendingMarkFocus = false; focusFallback = null; focusOrigin = null; return; }
      if (!tryFocusMark()) scheduleMarkFocusRetry();
    };
    const mountOverlay = async (initial?: Promise<typeof import("../ui/mount")>): Promise<void> => {
      const unwanted = () => cancelled || failed || released || uiMounted || !engine?.canPublish;
      if (unwanted()) return;
      try {
        const { mountHarbourUI } = await (initial ?? import("../ui/mount"));
        if (unwanted()) return;
        unmountUI = mountHarbourUI(engine!, ui);
        uiMounted = true;
      } catch (error) {
        if (cancelled || failed || released) return;
        console.error("[harbour] overlay mount failed", error);
        reportClientError("render", { code: "module-load" }, "harbour-ui-mount");
        if (uiRetryCount < UI_MOUNT_RETRIES) {
          uiRetryCount++;
          clearTimeout(uiRetryTimer);
          uiRetryTimer = window.setTimeout(() => {
            uiRetryTimer = 0;
            void mountOverlay();
          }, UI_MOUNT_RETRY_MS * uiRetryCount);
        } else setUiFailed(true);
        return;
      }
      try { finishMountFocus(); } catch (error) { console.error("[harbour] overlay focus handoff failed", error); }
    };
    const boot = async () => {
      // Start the overlay chunk while the engine initializes; it mounts after the first frame is running.
      const uiMountPromise = import("../ui/mount");
      // An early abort never awaits it; keep a late import rejection from surfacing as unhandled.
      void uiMountPromise.catch(() => { /* mountOverlay() reports and retries after the world is live. */ });
      engine = new Engine(world);
      stopLifecycle = engine.onLifecycle(lifecycle);
      for (const make of SYSTEMS) engine.add(make());
      await engine.init();
      if (cancelled || !engine.canPublish) return;
      delete window.__harbourStats; // a previous mount's stats must not count as this world's first frame
      const feed = engine.ctx.services.get("feed");
      const readiness = engine.ctx.services.get("readiness");
      let firstRenderedAt: number | undefined;
      let incompleteSince: number | undefined;
      let incompleteRevision: number | undefined;
      let warnedIncompleteRevision: number | undefined;
      const simulation = engine.ctx.services.get("simulation-status");
      let revealed = false;
      let markedCompleteFleet = false;
      const reveal = (next: Exclude<Stage, "loading" | "failed" | "recovering">) => {
        if (cancelled || !engine?.canPublish) return;
        setStage(next);
        // Only a complete harbour that stays complete earns its automatic recovery back.
        if (next !== "live" && next !== "empty") { clearTimeout(healthyTimer); healthyTimer = 0; }
        else if (!healthyTimer && automaticGraphicsRemounts > 0) {
          healthyTimer = window.setTimeout(() => {
            healthyTimer = 0;
            if (!cancelled && !failed) automaticGraphicsRemounts = 0;
          }, HEALTHY_RESET_MS);
        }
        if (revealed) return;
        revealed = true;
        // the harbour wakes (wake.ts): the live camera starts pulled back about the Pharos and the lamps dark. A pending
        // subject link (?sel=, ?coin=, ?chain=, ?place=) owns the camera instead: no drift, the poster crossfades
        // straight into the subject's swoop (the lamp beat still plays).
        const wake = !!engine && wantsWake(engine);
        // P2-C the 5-second arrival: the anchors are tagged only over a ready, complete fleet (wake.ts ARRIVAL_EVENT)
        if (wake && engine) stopWake = startWake(engine, { drift: wakeDrifts(), anchors: next === "live" });
        const arrival = document.querySelector<HTMLElement>(".pv-arrival");
        if (arrival?.contains(document.activeElement)) {
          if (!tryFocusMark()) {
            const fallback = document.querySelector<HTMLElement>("main");
            fallback?.focus({ preventScroll: true });
            focusFallback = fallback; focusOrigin = arrival;
            pendingMarkFocus = true;
            scheduleMarkFocusRetry();
          }
        }
        if (arrival) arrival.inert = true;
        // E28: the poster settles onto that first frame (registered on the hero), dimmed toward the live hour
        dismissPoster("crossfade", engine ? arrivalFade(engine) : {});
        cancelIdleWarmup?.();
        cancelIdleWarmup = scheduleIdleWarmup(() => {
          cancelIdleWarmup = null;
          if (cancelled) return;
          void preloadDetails().catch(() => { /* A later interaction may retry a failed warmup. */ });
        });
        shellTimer = window.setTimeout(() => {
          setShellGone(true);
        }, SHELL_GONE_MS);
      };
      stopWatching = engine.onRendered((rendered: RenderedFleetState) => {
        if (cancelled || !engine?.canPublish) return;
        publishPresentation(engine.ctx, renderedPresentation(rendered, readiness, simulation?.unavailable === true));
        const now = performance.now();
        firstRenderedAt ??= now;
        const model = engine?.ctx.services.get("model");
        // A snapshot alone is not proof: the committed revision's entire fleet must have drawn.
        const complete = model?.hasFleet && readiness?.prepared && readiness.revision > 0
          && rendered.revision === readiness.revision && (rendered.drawn ?? rendered.boats) === readiness.boats;
        if (complete) {
          // The first non-empty render can be partial. Mark only a matched, prepared revision.
          if (!markedCompleteFleet && readiness.boats > 0 && !simulation?.unavailable) {
            performance.mark("pv:first-complete-fleet");
            markedCompleteFleet = true;
          }
          reveal(readiness.boats === 0 ? "empty" : "live");
          return;
        }
        const incomplete = readiness?.prepared && rendered.revision === readiness.revision && (rendered.drawn ?? rendered.boats) < readiness.boats;
        if (incomplete) {
          if (incompleteRevision !== readiness.revision) incompleteSince = undefined;
          incompleteRevision = readiness.revision;
          incompleteSince ??= now;
          if (now - incompleteSince > FLEET_WAIT_MS) {
            if (warnedIncompleteRevision !== readiness.revision) {
              warnedIncompleteRevision = readiness.revision;
              console.warn("[harbour] revealing incomplete fleet", { revision: readiness.revision, rendered: rendered.drawn ?? rendered.boats, expected: readiness.boats });
            }
            reveal("partial");
            return;
          }
        } else {
          incompleteSince = undefined;
          incompleteRevision = undefined;
        }
        const snapshot = feed?.payloads.stablecoins;
        const boatless = model?.boats.length === 0 && rendered.boats === 0;
        if (boatless && (snapshot?.data === null || simulation?.unavailable)) {
          reveal("unavailable");
        } else if (!revealed && boatless && snapshot === undefined && now - firstRenderedAt >= DATA_WAIT_MS) {
          // Pending is not stale: retain the real empty awaiting model, without inventing fog or boats.
          // DataSystem later commits a prepared model+pose atomically; Fleet draws it in one step.
          reveal("waiting");
        }
      });
      engine.start();
      // Not awaited: disposal and graphics recovery wait on `settled`, and a hanging overlay chunk must not hold them.
      void mountOverlay(uiMountPromise);
    };

    const settled = boot().catch((error: unknown) => {
      if (cancelled || isAbort(error)) return;
      console.error("[harbour] boot failed", error);
      fail(failureCode(error));
    });

    return () => {
      cancelled = true;
      clearTimeout(healthyTimer); healthyTimer = 0;
      clearTimeout(uiRetryTimer); uiRetryTimer = 0;
      stopLifecycle?.();
      engine?.abort(); // a mount torn down mid-boot (React's dev double-mount) stops booting at once
      stopWatching?.();
      clearTimeout(shellTimer);
      stopWake?.();
      cancelIdleWarmup?.(); cancelIdleWarmup = null;
      resetPosterState();
      // dispose only after init settles: systems must not be torn down mid-load
      void settled.finally(() => {
        try { release(); } catch (error) { console.error("[harbour] dispose failed", error); }
      });
    };
  }, [attempt]);

  return (
    <>
      <div ref={worldRef} className="pv-world" aria-hidden="true" />
      <div ref={uiRef} />
      {stage === "failed"
        ? <ArrivalShell stage={FAILURE_COPY[failure]} action={<button type="button" onClick={failure === "graphics-buffers" ? () => location.reload() : retry}>{failure === "graphics-buffers" ? "Reload page" : "Retry harbour"}</button>} />
        : !shellGone && <ArrivalShell stage={STAGE_TEXT[stage]} />}
      {uiFailed && shellGone && stage !== "failed" && (
        <section className="pv-recovery" aria-label="Harbour controls unavailable">
          <p role="alert">The harbour’s controls could not load.</p>
          <button type="button" onClick={() => location.reload()}>Reload page</button>
          <a href="https://pharos.watch/">Open Pharos analytics</a>
        </section>
      )}
    </>
  );
}
