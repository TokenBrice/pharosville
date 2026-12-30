/**
 * HarbourFeed: fetches the seven same-origin world endpoints, refreshes each on its producer
 * cadence, and keeps the last good payload per endpoint (a failed refresh never blanks the harbour;
 * it only lets that payload age into "stale"). No React.
 */
import { parseApiMeta, type ApiMeta } from "../../lib/api";
import { PHAROSVILLE_ENDPOINT_REGISTRY } from "@shared/lib/pharosville-endpoint-registry";
import { sourceFreshness } from "@shared/lib/source-freshness";
import { validEnrichment } from "./validate";
import { PHAROSVILLE_API_ENDPOINT_KEYS, type PharosVilleApiEndpointKey } from "@shared/types/pharosville-endpoint-keys";
import type { EndpointSnapshot, FeedFailureKind, HarbourPayloads } from "../model/types";

export type Fetcher = (path: string, maxAgeSec: number, signal: AbortSignal) => Promise<{ data: unknown; meta: ApiMeta | null; staleFallback?: boolean; degradedTransport?: boolean; revalidating?: boolean }>;

export interface FeedOptions {
  fetcher?: Fetcher;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  /** Skip a scheduled refresh while the page is hidden (re-checked every minute). */
  isHidden?: () => boolean;
  isOnline?: () => boolean;
  random?: () => number;
  windowTarget?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  documentTarget?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
}

const MIN_REFRESH_MS = 60_000;
const ERROR_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000];
/** A cold start has never shown this source: retry a transient first failure quickly. */
const COLD_FIRST_RETRY_MS = 2_500;
/** Grace after the producer's next expected write before polling again. */
const PRODUCER_GRACE_MS = 45_000;
/** A stale/SWR response gets a bounded jittered follow-up, doubling while consecutive copies stay stale. */
const STALE_FOLLOW_UP_BASE_MS = 8_000;
const STALE_FOLLOW_UP_MAX_MS = 60_000;
/** After this many stale copies in a row it is an outage: the follow-ups widen up to the longer cap. */
const STALE_OUTAGE_AFTER = 5;
const STALE_OUTAGE_MAX_MS = 300_000;
/** A fleet on show is cleared only once this many polls in a row report an empty register. */
const EMPTY_FLEET_POLLS = 2;

const REQUIRED_ARRAY: Record<PharosVilleApiEndpointKey, string | null> = {
  stablecoins: "peggedAssets", chains: "chains", stability: "history", pegSummary: "coins",
  stress: null, safetyGrades: "grades", mintBurn: "hourly",
};

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const fleetSize = (data: unknown): number => (data as { peggedAssets?: unknown[] } | null | undefined)?.peggedAssets?.length ?? 0;

export class FeedError extends Error {
  constructor(message: string, readonly kind: FeedFailureKind, readonly status: number | null = null, readonly retryAfter: string | null = null) {
    super(message);
    this.name = "FeedError";
  }
}

/**
 * Structural check + repair. Deliberately more tolerant than src/lib/world-payload-guard: the live
 * /api/stablecoins carries rows like `chainCirculating.Arbitrum.current: null`, which that guard
 * rejects wholesale (one null hides all 625 boats). Here a non-finite chain amount is dropped (it
 * reads as "no supply there"), never the payload. A register that lost every row, or lists a coin twice, is corrupt
 * rather than empty: it is rejected, so the last good fleet stays. The input is never changed.
 */
export function sanitizePayload(key: PharosVilleApiEndpointKey, data: unknown): unknown {
  if (!isRecord(data)) throw new FeedError(`${key}: payload is not an object`, "invalid-payload");
  const rec = data;
  const arr = REQUIRED_ARRAY[key];
  if (arr && !Array.isArray(rec[arr])) throw new FeedError(`${key}: missing ${arr}[]`, "invalid-payload");
  if (key !== "stablecoins" && !validEnrichment(key, rec)) throw new FeedError(`${key}: invalid consumed fields`, "invalid-payload");
  if (key === "stablecoins") {
    const listed = rec.peggedAssets as unknown[];
    const rows = listed.filter((a): a is Record<string, unknown> => isRecord(a) && typeof a.id === "string" && a.id.trim() !== "" && typeof a.pegType === "string");
    if (listed.length && !rows.length) throw new FeedError("stablecoins: no valid assets", "invalid-payload");
    if (new Set(rows.map((a) => a.id)).size !== rows.length) throw new FeedError("stablecoins: duplicate asset id", "invalid-payload");
    return {
      ...rec,
      peggedAssets: rows.map((a) => {
        const cc = (isRecord(a.chainCirculating) ? a.chainCirculating : {}) as Record<string, { current?: unknown } | null>;
        const clean: Record<string, unknown> = {};
        for (const [c, v] of Object.entries(cc)) if (v && typeof v.current === "number" && Number.isFinite(v.current)) clean[c] = v;
        const circ = isRecord(a.circulating) ? a.circulating : {};
        const circClean: Record<string, number | null> = {};
        for (const [k, v] of Object.entries(circ)) circClean[k] = typeof v === "number" && Number.isFinite(v) ? v : null;
        return { ...a, chainCirculating: clean, circulating: circClean, chains: Array.isArray(a.chains) ? a.chains.filter((c) => typeof c === "string" && c !== "") : [], symbol: String(a.symbol ?? a.id), name: String(a.name ?? a.id) };
      }),
    };
  }
  return rec;
}

/** Same-origin GET with the freshness evidence of src/lib/api.ts (body _meta, X-Data-Age, Age, Warning). */
export const defaultFetcher: Fetcher = async (path, maxAgeSec, signal) => {
  const url = new URL(path, "https://pharosville.local");
  if (!path.startsWith("/api/") || url.origin !== "https://pharosville.local" || !url.pathname.startsWith("/api/")) throw new FeedError(`not a same-origin /api/ path: ${path}`, "invalid-payload");
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);
  const timeout = setTimeout(() => controller.abort(new DOMException("API request timed out", "TimeoutError")), 15_000);
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(combined.reason);
    if (combined.aborted) onAbort(); else combined.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([(async () => {
      combined.throwIfAborted();
      const res = await fetch(path, { cache: "no-cache", signal: combined, headers: { accept: "application/json" } });
      if (!res.ok) throw new FeedError(`${path}: HTTP ${res.status}`, "http", res.status, res.headers.get("Retry-After"));
      let json: unknown;
      try { json = await res.json(); }
      catch (error) { if (combined.aborted) throw error; throw new FeedError(`${path}: invalid JSON`, "invalid-payload"); }
      let meta: ApiMeta | null = null;
      let data = json;
      if (json && typeof json === "object" && !Array.isArray(json) && "_meta" in json) {
        const { _meta, ...rest } = json as Record<string, unknown>;
        meta = parseApiMeta(_meta);
        data = rest;
      }
      const revalidating = res.headers.get("x-pharos-revalidating")?.trim() === "1";
      return { data, ...sourceFreshness(meta, res.headers, maxAgeSec, Date.now()), ...(revalidating ? { revalidating: true } : {}) };
    })(), aborted]);
  } catch (error) {
    if (error instanceof FeedError) throw error;
    throw new FeedError(`${path}: ${controller.signal.aborted ? "timed out" : "network request failed"}`, controller.signal.aborted ? "timeout" : "network");
  } finally {
    clearTimeout(timeout);
    combined.removeEventListener("abort", onAbort);
  }
};

/** Next poll: just after the producer's next expected write, within [1 min, one producer interval]. */
export function nextRefreshDelayMs(key: PharosVilleApiEndpointKey, meta: ApiMeta | null): number {
  const intervalSec = PHAROSVILLE_ENDPOINT_REGISTRY[key].producerIntervalSec, interval = intervalSec * 1000;
  // the remainder is taken in seconds: a huge finite age would overflow in milliseconds
  const ageSec = meta && Number.isFinite(meta.ageSeconds) ? Math.max(0, meta.ageSeconds) : null;
  if (ageSec === null) return Math.max(MIN_REFRESH_MS, interval / 2);
  const untilNext = (intervalSec - (ageSec % intervalSec)) * 1000 + PRODUCER_GRACE_MS;
  return Math.min(interval, Math.max(MIN_REFRESH_MS, untilNext));
}

export class HarbourFeed {
  readonly payloads: HarbourPayloads = {};
  private readonly fetcher: Fetcher;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;
  private readonly isHidden: () => boolean;
  private readonly isOnline: () => boolean;
  private readonly random: () => number;
  private readonly windowTarget: FeedOptions["windowTarget"];
  private readonly documentTarget: FeedOptions["documentTarget"];
  private due = new Map<PharosVilleApiEndpointKey, number>();
  private retryNotBefore = new Map<PharosVilleApiEndpointKey, number>();
  private inFlight = new Map<PharosVilleApiEndpointKey, Promise<void>>();
  private timers = new Map<PharosVilleApiEndpointKey, unknown>();
  private errors = new Map<PharosVilleApiEndpointKey, number>();
  private staleStreaks = new Map<PharosVilleApiEndpointKey, number>();
  /** Authoritative empty registers in a row while a fleet is on show: a failed, rejected or outdated poll starts the count again. */
  private emptyFleets = 0;
  private listeners = new Set<(payloads: HarbourPayloads, key: PharosVilleApiEndpointKey) => void>();
  private abort = new AbortController();
  private running = false;

  constructor(opts: FeedOptions = {}) {
    this.fetcher = opts.fetcher ?? defaultFetcher;
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.random = opts.random ?? Math.random;
    this.isOnline = opts.isOnline ?? (() => typeof navigator === "undefined" || navigator.onLine !== false);
    this.windowTarget = opts.windowTarget ?? (typeof window === "undefined" ? undefined : window);
    this.documentTarget = opts.documentTarget ?? (typeof document === "undefined" ? undefined : document);
    this.isHidden = opts.isHidden ?? (() => typeof document !== "undefined" && document.visibilityState === "hidden");
  }

  /** Called after every endpoint update (success or failure). */
  subscribe(fn: (payloads: HarbourPayloads, key: PharosVilleApiEndpointKey) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** UI wake status describes an admitted overdue request, not a future retry deadline. */
  get refreshingOverdue(): boolean {
    return [...this.inFlight.keys()].some((key) => (this.due.get(key) ?? Infinity) <= this.now());
  }

  /** Fetch everything now, then keep each endpoint on its own cadence. Resolves after the first round. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    this.windowTarget?.addEventListener("online", this.wake);
    this.documentTarget?.addEventListener("visibilitychange", this.wake);
    await Promise.all(PHAROSVILLE_API_ENDPOINT_KEYS.map((k) => this.refresh(k)));
  }

  stop(): void {
    this.running = false;
    this.abort.abort();
    this.windowTarget?.removeEventListener("online", this.wake);
    this.documentTarget?.removeEventListener("visibilitychange", this.wake);
    this.inFlight.clear();
    this.due.clear();
    this.retryNotBefore.clear();
    this.staleStreaks.clear();
    this.errors.clear();
    this.emptyFleets = 0;
    for (const h of this.timers.values()) this.clearTimer(h);
    this.timers.clear();
  }

  /** Wake only failed/overdue sources, preserving server and contract retry deadlines. */
  private wake = (): void => {
    if (!this.running || this.isHidden() || !this.isOnline()) return;
    for (const key of PHAROSVILLE_API_ENDPOINT_KEYS) {
      const failed = (this.payloads[key]?.failureStreak ?? 0) > 0;
      if ((failed || (this.due.get(key) ?? Infinity) <= this.now()) && (this.retryNotBefore.get(key) ?? 0) <= this.now()) void this.refresh(key);
    }
  };

  refresh(key: PharosVilleApiEndpointKey): Promise<void> {
    if (!this.running) return Promise.resolve();
    const pending = this.inFlight.get(key);
    if (pending) return pending;
    const task = this.fetchEndpoint(key);
    this.inFlight.set(key, task);
    const settled = () => { if (this.inFlight.get(key) === task) this.inFlight.delete(key); };
    void task.then(settled, settled);
    return task;
  }

  private async fetchEndpoint(key: PharosVilleApiEndpointKey): Promise<void> {
    const entry = PHAROSVILLE_ENDPOINT_REGISTRY[key];
    const abort = this.abort;
    const prev = this.payloads[key] as EndpointSnapshot<unknown> | undefined;
    let delay: number;
    this.retryNotBefore.delete(key);
    const old = this.timers.get(key);
    if (old != null) this.clearTimer(old);
    this.timers.delete(key);
    try {
      if (!this.isOnline()) throw new FeedError("offline", "offline");
      const { data: raw, meta, staleFallback = false, degradedTransport = false, revalidating = false } = await this.fetcher(entry.path, entry.metaMaxAgeSec, abort.signal);
      if (!this.running || this.abort !== abort) return;
      const data = sanitizePayload(key, raw);
      const accepted: EndpointSnapshot<unknown> = {
        data, meta, fetchedAtMs: this.now(), error: null, staleFallback, degradedTransport,
        failureKind: null, failureStreak: 0, nextRetryAtMs: null,
      };
      (this.payloads as Record<string, EndpointSnapshot<unknown>>)[key] = this.reconcile(key, prev, accepted);
      this.errors.delete(key);
      if (staleFallback || revalidating) {
        const streak = (this.staleStreaks.get(key) ?? 0) + 1;
        this.staleStreaks.set(key, streak);
        const jitter = 0.75 + this.random() * 0.5;
        const cap = streak > STALE_OUTAGE_AFTER ? STALE_OUTAGE_MAX_MS : STALE_FOLLOW_UP_MAX_MS;
        const base = Math.min(cap, STALE_FOLLOW_UP_BASE_MS * 2 ** Math.min(streak - 1, 6));
        delay = Math.min(cap, Math.round(base * jitter));
      } else {
        this.staleStreaks.delete(key);
        delay = nextRefreshDelayMs(key, meta);
      }
    } catch (err) {
      if (!this.running || this.abort !== abort) return;
      const n = this.errors.get(key) ?? 0;
      this.errors.set(key, n + 1);
      const failure = err instanceof FeedError ? err : new FeedError(err instanceof Error ? err.message : String(err), this.isOnline() ? "network" : "offline");
      // A plain upstream 500 is a transient outage, not a contract failure.
      const contractFailure = failure.kind === "invalid-payload" || (failure.status != null && [400, 401, 403, 404, 405].includes(failure.status));
      const jitter = 0.8 + this.random() * 0.4;
      const coldFirstRetry = prev?.fetchedAtMs == null && n === 0;
      const backoffStep = Math.max(0, n - (prev?.fetchedAtMs == null ? 1 : 0));
      delay = contractFailure ? 600_000 : coldFirstRetry
        ? Math.round(COLD_FIRST_RETRY_MS * jitter)
        : Math.min(600_000, Math.round(ERROR_BACKOFF_MS[Math.min(backoffStep, ERROR_BACKOFF_MS.length - 1)] * jitter));
      const retryAfter = failure.status === 429 || failure.status === 502 || failure.status === 503 ? retryAfterMs(failure.retryAfter, this.now()) : null;
      // the server may ask for more patience, never for less: Retry-After: 0 must not start a tight loop
      if (retryAfter != null) delay = Math.max(delay, retryAfter);
      // (a wake waits for that same moment; a failure without a server deadline is retried as soon as she is back online)
      if (contractFailure || retryAfter != null) this.retryNotBefore.set(key, this.now() + delay);
      if (key === "stablecoins") this.emptyFleets = 0;
      this.staleStreaks.delete(key);
      (this.payloads as Record<string, EndpointSnapshot<unknown>>)[key] = {
        data: prev?.data ?? null, meta: prev?.meta ?? null, fetchedAtMs: prev?.fetchedAtMs ?? null,
        staleFallback: prev?.staleFallback ?? false, degradedTransport: prev?.degradedTransport ?? false,
        error: failure.message, failureKind: failure.kind, failureStreak: n + 1, nextRetryAtMs: this.now() + delay,
      };
    }
    // scheduled first, and each listener on its own: one that throws must not end this endpoint's polling
    this.schedule(key, delay);
    for (const fn of this.listeners) {
      try { fn(this.payloads, key); } catch (error) { console.error(`[harbour] feed listener failed (${key})`, error); }
    }
  }

  /** What an accepted response installs, given the snapshot on show: a worse one leaves that snapshot's reading and age. */
  private reconcile(key: PharosVilleApiEndpointKey, prev: EndpointSnapshot<unknown> | undefined, next: EndpointSnapshot<unknown>): EndpointSnapshot<unknown> {
    if (prev?.data == null) return next;
    const kept = { data: prev.data, meta: prev.meta, fetchedAtMs: prev.fetchedAtMs };
    // the edge's last-good copy can be older than the reading this visitor already has
    if (next.staleFallback && next.meta && prev.meta && next.meta.updatedAt < prev.meta.updatedAt) {
      if (key === "stablecoins") this.emptyFleets = 0;
      return { ...next, ...kept };
    }
    if (key !== "stablecoins") return next;
    const emptied = fleetSize(next.data) === 0 && fleetSize(prev.data) > 0;
    // (the edge's fallback copy says what was, not that the register is empty now)
    this.emptyFleets = emptied && !next.staleFallback ? this.emptyFleets + 1 : 0;
    return emptied && this.emptyFleets < EMPTY_FLEET_POLLS
      ? { ...next, ...kept, staleFallback: prev.staleFallback ?? false, degradedTransport: prev.degradedTransport ?? false } : next;
  }

  private schedule(key: PharosVilleApiEndpointKey, ms: number): void {
    if (!this.running) return;
    const delay = Number.isFinite(ms) && ms >= 0 ? ms : MIN_REFRESH_MS;
    this.due.set(key, this.now() + delay);
    this.arm(key, delay);
  }

  private arm(key: PharosVilleApiEndpointKey, ms: number): void {
    const old = this.timers.get(key);
    if (old != null) this.clearTimer(old);
    this.timers.set(key, this.setTimer(() => {
      this.timers.delete(key);
      if (!this.running) return;
      if (this.isHidden() || !this.isOnline()) { this.arm(key, MIN_REFRESH_MS); return; }
      void this.refresh(key);
    }, ms));
  }
}

/** RFC Retry-After seconds or HTTP date, bounded to an hour. */
export function retryAfterMs(value: string | null, nowMs: number): number | null {
  if (!value?.trim()) return null;
  const trimmed = value.trim();
  const delay = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : /^[A-Za-z]{3},/.test(trimmed) ? Date.parse(trimmed) - nowMs : NaN;
  return Number.isFinite(delay) && delay >= 0 ? Math.min(3_600_000, delay) : null;
}
