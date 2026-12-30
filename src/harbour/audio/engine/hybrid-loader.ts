/** Same-origin CC0 samples. The procedural voices remain available on every miss. */
export const HYBRID_MANIFEST_URL = "/harbour/audio/manifest.json";
export const HYBRID_TIERS = ["b", "c"] as const;
export type HybridTier = (typeof HYBRID_TIERS)[number];
export const HYBRID_KINDS = ["nature", "piano", "flute", "koto", "bell"] as const;
export type HybridKind = (typeof HYBRID_KINDS)[number];
export type HybridNatureRole = "birds" | "crickets" | "brook";

export interface HybridManifestEntry {
  readonly id: string;
  readonly kind: HybridKind;
  readonly tier: HybridTier;
  readonly path: string;
  readonly sampleRate: number;
  readonly channels: number;
  readonly delaySamples: number;
  readonly durationSec: number;
  readonly bytes: number;
  readonly sha256: string;
  readonly trimDb: number;
  readonly role?: HybridNatureRole;
  readonly rootMidi?: number;
  readonly loopStartSec?: number;
  readonly loopEndSec?: number;
  readonly xfadeSec?: number;
  readonly source?: string;
}

export interface HybridManifest {
  readonly version: 1;
  readonly license: "CC0-1.0";
  readonly entries: readonly HybridManifestEntry[];
}

export interface HybridPreload {
  readonly manifest: HybridManifest;
  readonly predecoded: ReadonlyMap<string, AudioBuffer>;
}

export interface HybridLedger {
  reserveExternal(key: string | symbol, bytes: number): boolean;
  releaseExternal(key: string | symbol): void;
}

export interface HybridLoaderOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly manifest?: HybridManifest;
  readonly predecoded?: ReadonlyMap<string, AudioBuffer>;
  readonly enabled?: boolean;
  readonly maxBytes?: number;
  readonly onReady?: (id: string, entry: HybridManifestEntry) => void;
  /** A sample evicted while still read: its bytes stay on the ledger until every reader lets go, so stop them now. */
  readonly onEvict?: (id: string) => void;
}

export interface HybridSampleStore {
  get(id: string): AudioBuffer | null;
  entry(id: string): HybridManifestEntry | undefined;
  entries(kind?: HybridKind): readonly HybridManifestEntry[];
  readonly manifest: HybridManifest | null;
  readonly bytes: number;
  readonly enabled: boolean;
  loadManifest(signal?: AbortSignal): Promise<HybridManifest | null>;
  request(ids: readonly string[]): Promise<void>;
  /** Synchronously materialize already-predecoded entries (for deterministic offline renders). */
  materialize(ids: readonly string[]): void;
  prefetchTier(tier: HybridTier): Promise<void>;
  setPinned(id: string, pinned: boolean): void;
  /** A source starts reading a cached sample; call the result (idempotent) once it has stopped. Null when not cached. */
  acquire?(id: string): (() => void) | null;
  evict(id: string): void;
  /** Evict the oldest unpinned cached sample (e.g. when a data-coupled clip needs PCM room). */
  evictOldest?(): boolean;
  setPaused(paused: boolean): void;
  subscribe?(listener: (id: string, entry: HybridManifestEntry) => void): () => void;
  dispose(): void;
}

const natureOrder = ["brook", "birds", "crickets"];
const instrumentOrder = ["koto", "piano", "flute", "bell"];

function validManifest(value: unknown): value is HybridManifest {
  const m = value as Partial<HybridManifest> | null;
  if (m?.version !== 1 || m.license !== "CC0-1.0" || !Array.isArray(m.entries)) return false;
  const ids = new Set<string>();
  return m.entries.every((e: HybridManifestEntry) => {
    if (!e || typeof e.id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(e.id) || ids.has(e.id)) return false;
    ids.add(e.id);
    return typeof e.path === "string" && /^\/[a-zA-Z0-9_./-]+$/.test(e.path)
      && !e.path.includes("//") && !e.path.includes("..")
      && (e.kind === "nature" ? e.tier === "b" : e.tier === "c" && instrumentOrder.includes(e.kind))
      && (e.role === undefined || natureOrder.includes(e.role))
      && Number.isFinite(e.sampleRate) && e.sampleRate > 0 && Number.isInteger(e.channels) && e.channels >= 1
      && Number.isFinite(e.durationSec) && e.durationSec > 0 && Number.isInteger(e.delaySamples) && e.delaySamples >= 0
      && Number.isFinite(e.trimDb) && Number.isSafeInteger(e.bytes) && e.bytes >= 0 && typeof e.sha256 === "string"
      && (e.source === undefined || typeof e.source === "string")
      && [e.rootMidi, e.loopStartSec, e.loopEndSec, e.xfadeSec].every((v) => v === undefined || Number.isFinite(v));
  });
}

/** ISO/MPEG-2 Layer III synthesis-filterbank decoder delay retained by FFmpeg/Chromium after stripping Xing. */
const MP3_DECODER_DELAY = 529;

/** Strip Xing encoder delay and/or MPEG synthesis-filterbank decoder delay without double-stripping. */
function trim(ac: BaseAudioContext, entry: HybridManifestEntry, decoded: AudioBuffer): AudioBuffer | null {
  if (!(decoded.length > 0)) return null;
  const expected = Math.max(1, Math.round(entry.durationSec * decoded.sampleRate));
  const scale = decoded.sampleRate / entry.sampleRate;
  const delay = Math.round(entry.delaySamples * scale);
  const decoderDelay = entry.delaySamples > 0 ? Math.round(MP3_DECODER_DELAY * scale) : 0;
  const extra = decoded.length - expected;
  const offset = delay > 0 && extra >= delay + decoderDelay
    ? delay + decoderDelay
    : delay > 0 && extra >= delay
      ? delay
      : decoderDelay > 0 && extra >= decoderDelay
        ? decoderDelay
        : 0;
  if (!offset && extra <= 16) return decoded;
  const length = Math.min(expected, decoded.length - offset);
  if (!(length > 0)) return null;
  try {
    const buf = ac.createBuffer(decoded.numberOfChannels, length, decoded.sampleRate);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      buf.getChannelData(c).set(decoded.getChannelData(c).subarray(offset, offset + length));
    }
    return buf;
  } catch {
    // A limited context may reject this sample rate. Charge the whole buffer instead.
    return decoded;
  }
}

export function createHybridLoader(
  ac: BaseAudioContext, ledger: HybridLedger, opts: HybridLoaderOptions = {},
): HybridSampleStore {
  const saveData = typeof navigator !== "undefined"
    && (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
  const enabled = opts.enabled !== false && (!!opts.predecoded || !saveData);
  let manifest = enabled && validManifest(opts.manifest) ? opts.manifest : null;
  let loading: { promise: Promise<HybridManifest | null>; controller: AbortController } | null = null;
  let session = new AbortController();
  let paused = false, disposed = false;
  const available = () => enabled && !paused && !disposed;
  const entry = (id: string) => manifest?.entries.find((e) => e.id === id);
  const fetchLocal = (path: string, signal: AbortSignal) =>
    (opts.fetch ?? globalThis.fetch)(path, { signal, mode: "same-origin", redirect: "error" });

  async function readManifest(signal: AbortSignal): Promise<HybridManifest | null> {
    try {
      const response = await fetchLocal(HYBRID_MANIFEST_URL, signal);
      if (!response.ok) return null;
      const data: unknown = await response.json();
      if (signal.aborted || !validManifest(data)) return null;
      manifest = data;
      return manifest;
    } catch {
      return null;
    }
  }

  function loadManifest(signal?: AbortSignal): Promise<HybridManifest | null> {
    if (!available() || signal?.aborted) return Promise.resolve(null);
    if (manifest || opts.manifest) return Promise.resolve(manifest);
    if (!loading || loading.controller.signal.aborted) {
      const controller = new AbortController();
      const promise = readManifest(controller.signal).finally(() => {
        if (loading?.controller === controller) loading = null;
      });
      loading = { controller, promise };
    }
    const { controller, promise } = loading;
    if (!signal) return promise;
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort);
    return promise.finally(() => signal.removeEventListener("abort", abort));
  }

  const ledgerKey = Symbol("hybrid-pcm");
  const maxBytes = opts.maxBytes ?? Infinity;
  // Includes both pending decodes and cached samples. Only the latter are eviction candidates.
  const reserved = new Map<string, number>();
  const cache = new Map<string, AudioBuffer>();
  const pinned = new Set<string>();
  const listeners = new Set<(id: string, entry: HybridManifestEntry) => void>();
  /** Live sources per buffer, and the bytes of buffers evicted under them: still held, so still counted. */
  const readers = new Map<AudioBuffer, number>();
  const lingering = new Map<AudioBuffer, number>();
  let bytes = 0;

  function reserveWithLru(id: string, size: number): boolean {
    if (!Number.isSafeInteger(size) || size <= 0 || size > maxBytes) return false;
    let next = bytes - (reserved.get(id) ?? 0) + size;
    const victims: string[] = [];
    // Map insertion order is LRU order. Simulate each removal until the ledger accepts a single resize.
    const candidates = cache.keys();
    while (next > maxBytes || !ledger.reserveExternal(ledgerKey, next)) {
      const candidate = candidates.next();
      if (candidate.done) return false;
      // (a sample still sounding frees nothing yet)
      if (pinned.has(candidate.value) || readers.has(cache.get(candidate.value)!)) continue;
      victims.push(candidate.value);
      next -= reserved.get(candidate.value)!;
    }
    for (const victim of victims) {
      cache.delete(victim);
      reserved.delete(victim);
    }
    bytes = next;
    reserved.set(id, size);
    return true;
  }

  function release(id: string): void {
    const size = reserved.get(id);
    if (size === undefined) return;
    reserved.delete(id);
    free(size);
  }

  function free(size: number): void {
    bytes -= size;
    if (bytes) ledger.reserveExternal(ledgerKey, bytes);
    else ledger.releaseExternal(ledgerKey);
  }

  /** Drops a cached sample. A buffer still read moves to `lingering`: the budget never undercounts live PCM. */
  function drop(id: string): void {
    const buf = cache.get(id);
    if (!buf) return;
    cache.delete(id);
    if (!readers.has(buf)) { release(id); return; }
    lingering.set(buf, reserved.get(id)!);
    reserved.delete(id);
    opts.onEvict?.(id);
  }

  function publish(e: HybridManifestEntry, decoded: AudioBuffer): void {
    const buf = trim(ac, e, decoded);
    if (!buf || !reserveWithLru(e.id, buf.length * buf.numberOfChannels * 4)) return;
    cache.set(e.id, buf);
    try { opts.onReady?.(e.id, e); } catch { /* a listener cannot invalidate committed PCM */ }
    for (const listener of [...listeners]) {
      try { listener(e.id, e); } catch { /* a listener cannot invalidate committed PCM */ }
    }
  }

  function materialize(ids: readonly string[]): void {
    if (!opts.predecoded) return;
    for (const id of ids) {
      if (!available()) return;
      if (reserved.has(id)) continue;
      const e = entry(id), buf = opts.predecoded.get(id);
      if (e && buf) publish(e, buf);
    }
  }

  const decoders = new Map<string, BaseAudioContext>();
  /** One decoder per format: Chromium limits how many contexts a page may hold. */
  function decoderFor(e: HybridManifestEntry): BaseAudioContext {
    const key = `${e.channels}:${e.sampleRate}`;
    let decoder = decoders.get(key);
    if (!decoder) {
      try { decoder = new OfflineAudioContext(e.channels, 1, e.sampleRate); } catch { decoder = ac; }
      decoders.set(key, decoder);
    }
    return decoder;
  }

  async function download(e: HybridManifestEntry, signal: AbortSignal): Promise<void> {
    try {
      const response = await fetchLocal(e.path, signal);
      if (!response.ok || signal.aborted) return;
      const data = await response.arrayBuffer();
      if (signal.aborted) return;
      const decoder = decoderFor(e);
      const targetSr = decoder === ac ? ac.sampleRate : e.sampleRate;
      const estimate = Math.ceil(e.durationSec * targetSr + e.delaySamples) * e.channels * 4;
      if (!reserveWithLru(e.id, estimate)) return;
      const decoded = await decoder.decodeAudioData(data.slice(0));
      if (!signal.aborted) publish(e, decoded);
    } catch {
      // Fetch, decoder and format failures simply leave this root procedural.
    } finally {
      if (!cache.has(e.id)) release(e.id);
    }
  }

  // Limit the whole store to two jobs even when different callers request overlapping sets.
  // A decode cannot be cancelled, so keep its reservation until it settles, even across resume.
  const active = new Map<string, Promise<void>>();
  const inflight = new Map<string, Promise<void>>();

  function abortSession(): void {
    session.abort();
    loading?.controller.abort();
    loading = null;
    inflight.clear();
  }

  async function schedule(e: HybridManifestEntry, signal: AbortSignal): Promise<void> {
    while (!signal.aborted && (active.size >= 2 || active.has(e.id))) {
      await (active.get(e.id) ?? Promise.race(active.values()));
    }
    if (signal.aborted || cache.has(e.id)) return;
    const work = download(e, signal);
    active.set(e.id, work);
    try { await work; } finally { active.delete(e.id); }
  }

  async function request(ids: readonly string[]): Promise<void> {
    if (!available() || !ids.length) return;
    const signal = session.signal;
    if (!manifest && !await loadManifest()) return;
    if (signal.aborted) return;
    materialize(ids);
    const jobs: Promise<void>[] = [];
    for (const id of new Set(ids)) {
      const e = entry(id);
      if (!e || signal.aborted || cache.has(id) || opts.predecoded?.has(id)) continue;
      let job = inflight.get(id);
      if (!job) {
        job = schedule(e, signal).finally(() => {
          if (!signal.aborted) inflight.delete(id);
        });
        inflight.set(id, job);
      }
      jobs.push(job);
    }
    await Promise.all(jobs);
  }

  async function prefetchTier(tier: HybridTier): Promise<void> {
    if (!available()) return;
    const signal = session.signal;
    const data = manifest ?? await loadManifest();
    if (!data || signal.aborted) return;
    const group = data.entries.filter((e) => e.tier === tier);
    if (tier === "b") {
      await request(natureOrder.flatMap((role) => group.filter((e) => e.role === role).map((e) => e.id)));
      return;
    }
    // Music can pin the koto roots and release the silk bank before any other instrument decodes.
    const ids = (kind: string) => group.filter((e) => e.kind === kind).map((e) => e.id);
    await request(ids("koto"));
    if (!signal.aborted) await request(instrumentOrder.slice(1).flatMap(ids));
  }

  return {
    enabled, entry, loadManifest, request, materialize, prefetchTier,
    get manifest() { return manifest; },
    get bytes() { return bytes; },
    entries(kind) {
      const entries = manifest?.entries ?? [];
      return kind ? entries.filter((e) => e.kind === kind) : entries;
    },
    get(id) {
      const buf = cache.get(id);
      if (!buf) return null;
      cache.delete(id);
      cache.set(id, buf);
      return buf;
    },
    setPinned(id, pin) {
      if (disposed) return;
      if (pin) pinned.add(id);
      else pinned.delete(id);
    },
    acquire(id) {
      const buf = cache.get(id);
      if (!buf) return null;
      readers.set(buf, (readers.get(buf) ?? 0) + 1);
      let open = true;
      return () => {
        if (!open || disposed) return;
        open = false;
        const left = readers.get(buf)! - 1;
        if (left) { readers.set(buf, left); return; }
        readers.delete(buf);
        const size = lingering.get(buf);
        if (lingering.delete(buf)) free(size!);
      };
    },
    evict(id) {
      pinned.delete(id);
      drop(id);
    },
    evictOldest() {
      const spare = [...cache.keys()].filter((id) => !pinned.has(id)), before = bytes;
      // an idle sample frees its room at once; one still sounding only when its last reader stops
      const id = spare.find((k) => !readers.has(cache.get(k)!)) ?? spare[0];
      if (id === undefined) return false;
      drop(id);
      return bytes < before;
    },
    setPaused(value) {
      if (disposed || paused === value) return;
      paused = value;
      if (paused) abortSession();
      else session = new AbortController();
    },
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      abortSession();
      listeners.clear();
      cache.clear();
      pinned.clear();
      reserved.clear();
      readers.clear();
      lingering.clear();
      decoders.clear();
      bytes = 0;
      ledger.releaseExternal(ledgerKey);
    },
  };
}
