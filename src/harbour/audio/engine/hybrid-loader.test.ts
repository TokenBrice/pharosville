import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHybridLoader, HYBRID_MANIFEST_URL, type HybridLedger, type HybridManifest, type HybridManifestEntry,
} from "./hybrid-loader";

function sample(id: string, extra: Partial<HybridManifestEntry> = {}): HybridManifestEntry {
  return {
    id, kind: "piano", tier: "c", path: `/harbour/audio/${id}.mp3`, sampleRate: 16000, channels: 1,
    delaySamples: 32, durationSec: 0.01, bytes: 100, sha256: "a".repeat(64), trimDb: -3, ...extra,
  };
}

const manifest = (...entries: HybridManifestEntry[]): HybridManifest => ({ version: 1, license: "CC0-1.0", entries });
const a = sample("a"), b = sample("b"), c = sample("c");
const take = manifest(a, b, c);

function buffer(length = 160, sampleRate = 16000, numberOfChannels = 1): AudioBuffer {
  const data = Array.from({ length: numberOfChannels }, (_, ch) => {
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) out[i] = ch * 1000 + i;
    return out;
  });
  return {
    length, sampleRate, numberOfChannels, duration: length / sampleRate, getChannelData: (ch: number) => data[ch],
  } as AudioBuffer;
}

function context(decodeAudioData = async (_data: ArrayBuffer) => buffer(), sampleRate = 16000): BaseAudioContext {
  return {
    sampleRate, decodeAudioData,
    createBuffer: (ch: number, len: number, sr: number) => buffer(len, sr, ch),
  } as unknown as BaseAudioContext;
}

class Ledger implements HybridLedger {
  limit = Infinity;
  held = new Map<string | symbol, number>();
  attempts: number[] = [];
  reserveExternal(key: string | symbol, bytes: number) {
    this.attempts.push(bytes);
    if (bytes > this.limit) return false;
    this.held.set(key, bytes);
    return true;
  }
  releaseExternal(key: string | symbol) { this.held.delete(key); }
  get bytes() { return [...this.held.values()].reduce((total, n) => total + n, 0); }
}

const mp3 = async () => new Response(new Uint8Array([1, 2, 3]));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { resolve, promise };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("hybrid sample store", () => {
  it("disables all work under Save-Data or explicit opt-out, except opted-in offline PCM", async () => {
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    let calls = 0;
    const fetch = async () => { calls++; return Response.json(take); };
    const predecoded = new Map([["a", buffer()]]);
    for (const opts of [{ enabled: true }, { enabled: false, predecoded, manifest: take }]) {
      const store = createHybridLoader(context(), new Ledger(), { fetch, ...opts });
      expect(store.enabled).toBe(false);
      expect(await store.loadManifest()).toBeNull();
      await store.request(["a"]);
      await store.prefetchTier("c");
      store.materialize(["a"]);
      expect(store.bytes).toBe(0);
    }
    const offline = createHybridLoader(context(), new Ledger(), { fetch, manifest: take, predecoded });
    expect(offline.enabled).toBe(true);
    const job = offline.request(["a"]);
    expect(offline.get("a")).toBe(predecoded.get("a"));
    await job;
    expect(calls).toBe(0);
  });

  it("fetches lazily, deduplicates the manifest and each root, and retries a failed download", async () => {
    const paths: string[] = [];
    const store = createHybridLoader(context(), new Ledger(), {
      fetch: async (url, init) => {
        paths.push(String(url));
        if (init?.mode !== "same-origin" || init.redirect !== "error") throw new Error("unexpected request");
        if (url === HYBRID_MANIFEST_URL) return Response.json(take);
        if (url === b.path && paths.filter((p) => p === b.path).length === 1) return new Response(null, { status: 404 });
        return mp3();
      },
    });
    expect(paths).toEqual([]);
    expect(store.manifest).toBeNull();
    await Promise.all([store.loadManifest(), store.request(["a", "a", "absent"]), store.request(["a", "b"])]);
    expect(paths).toEqual([HYBRID_MANIFEST_URL, a.path, b.path]);
    expect(store.entry("a")).toEqual(a);
    expect(store.entries("piano")).toEqual(take.entries);
    expect(store.get("b")).toBeNull();
    await store.request(["a", "b"]);
    expect(paths).toEqual([HYBRID_MANIFEST_URL, a.path, b.path, b.path]);
    expect(store.bytes).toBe(1280);
  });

  it("rejects malformed, ambiguous or unsafe manifests and recovers from network and JSON errors", async () => {
    const invalid = [
      null, { ...take, version: 2 }, { ...take, license: "other" }, { ...take, entries: {} }, manifest(a, a),
      ...["https://host/file", "//host/file", "/x//file", "/../file", "/\\host/file", "/%2e%2e/file", "local.mp3"]
        .map((path) => manifest({ ...a, path })),
      ...[{ id: "../a" }, { sampleRate: 0 }, { channels: 0 }, { durationSec: 0 }, { delaySamples: -1 }, { trimDb: NaN }]
        .map((bad) => manifest({ ...a, ...bad })),
    ];
    let attempt = 0;
    const store = createHybridLoader(context(), new Ledger(), {
      fetch: async () => {
        if (attempt++ === 0) throw new Error("offline");
        if (attempt === 2) return new Response("{");
        if (attempt === 3) return new Response(null, { status: 503 });
        return Response.json(invalid.length ? invalid.shift() : take);
      },
    });
    const failures = invalid.length + 3;
    for (let i = 0; i < failures; i++) expect(await store.loadManifest()).toBeNull();
    expect(await store.loadManifest()).toEqual(take);
  });

  it("keeps gapless takes intact and strips scaled delay or trailing padding from every channel", () => {
    const gapless = buffer(), shortPad = buffer(176), noDelay = buffer(180);
    const predecoded = new Map([
      ["a", gapless], ["b", shortPad], ["c", noDelay], ["d", buffer(400, 32000, 2)], ["empty", buffer(0)],
    ]);
    const ready: string[] = [];
    const store = createHybridLoader(context(), new Ledger(), {
      manifest: manifest(...[...predecoded.keys()].map((id) => sample(id))), predecoded,
      onReady(id, e) { ready.push(e.id); if (id === "a") throw new Error("listener"); },
    });
    store.materialize([...predecoded.keys(), "a", "unknown"]);
    expect(ready).toEqual(["a", "b", "c", "d"]);
    expect(store.get("a")).toBe(gapless);
    expect(store.get("b")).toBe(shortPad);
    expect(store.get("c")!.length).toBe(160);
    expect(store.get("c")!.getChannelData(0)[0]).toBe(0);
    const d = store.get("d")!;
    expect([d.length, d.sampleRate, d.numberOfChannels]).toEqual([320, 32000, 2]);
    expect(d.getChannelData(0)[0]).toBe(64);
    expect(d.getChannelData(1)[319]).toBe(1383);
    expect(store.get("empty")).toBeNull();
    expect(store.bytes).toBe((160 + 176 + 160 + 640) * 4);
  });

  it("strips the 529-sample MP3 decoder delay when Xing is already stripped, and evictOldest skips pinned", () => {
    const koto = sample("koto", { sampleRate: 16000, delaySamples: 576, durationSec: 1.8 });
    const both = sample("both", { sampleRate: 16000, delaySamples: 576, durationSec: 1.8 });
    const birds = sample("birds", { sampleRate: 24000, delaySamples: 576, durationSec: 10.5 });
    const predecoded = new Map([
      ["koto", buffer(28800 + 529, 16000)],
      ["both", buffer(28800 + 576 + 529, 16000)],
      ["birds", buffer(252000 + 529, 24000)],
    ]);
    const store = createHybridLoader(context(), new Ledger(), {
      manifest: manifest(koto, both, birds), predecoded,
    });
    store.materialize(["koto", "both", "birds"]);
    expect(store.get("koto")!.length).toBe(28800);
    expect(store.get("koto")!.getChannelData(0)[0]).toBe(529);
    expect(store.get("both")!.length).toBe(28800);
    expect(store.get("both")!.getChannelData(0)[0]).toBe(576 + 529);
    expect(store.get("birds")!.length).toBe(252000);
    expect(store.get("birds")!.getChannelData(0)[0]).toBe(529);
    store.setPinned("koto", true);
    expect(store.evictOldest?.()).toBe(true);
    expect(store.get("koto")).not.toBeNull();
    expect(store.get("both")).toBeNull();
  });

  it("reserves at the source rate before decode and tightens to exact PCM on a 192 kHz device", async () => {
    const ledger = new Ledger();
    const log: number[][] = [];
    const original = new ArrayBuffer(3);
    let copied = false;
    vi.stubGlobal("OfflineAudioContext", class {
      constructor(ch: number, len: number, sr: number) { log.push([ch, len, sr]); }
      async decodeAudioData(data: ArrayBuffer) {
        copied = data !== original;
        log.push([ledger.bytes, data.byteLength]);
        return buffer(192);
      }
    });
    const store = createHybridLoader(context(undefined, 192000), ledger, {
      manifest: take, fetch: async () => ({ ok: true, arrayBuffer: async () => original }) as Response,
    });
    await store.request(["a"]);
    expect(log).toEqual([[1, 1, 16000], [768, 3]]);
    expect(copied).toBe(true);
    expect(ledger.attempts).toEqual([768, 640]);
    expect(store.get("a")!.getChannelData(0)[0]).toBe(32);
    expect(ledger.bytes).toBe(store.bytes);
  });

  it("skips unaffordable decodes and releases failed, empty and unexpectedly large results", async () => {
    const ledger = new Ledger();
    let calls = 0;
    const ac = context(async () => {
      if (++calls === 1) throw new Error("decode failed");
      return calls === 2 ? buffer(0) : buffer(160, 16000, 2);
    });
    const store = createHybridLoader(ac, ledger, { manifest: take, fetch: mp3 });
    ledger.limit = 767;
    await store.request(["a"]);
    expect(calls).toBe(0);
    ledger.limit = 768;
    for (let i = 0; i < 3; i++) {
      await store.request(["a"]);
      expect(store.get("a")).toBeNull();
      expect(ledger.bytes).toBe(0);
      expect(store.bytes).toBe(0);
    }
    expect(calls).toBe(3);
  });

  it("evicts the least recently used unpinned sample only after an atomic resize succeeds", () => {
    const ledger = new Ledger();
    const predecoded = new Map([["a", buffer()], ["b", buffer()], ["c", buffer()], ["big", buffer(160, 16000, 2)]]);
    const store = createHybridLoader(context(), ledger, {
      manifest: manifest(a, b, c, sample("big")), predecoded, maxBytes: 1280,
    });
    store.materialize(["a", "b"]);
    store.get("a");
    store.materialize(["c"]);
    expect(store.get("b")).toBeNull();
    store.setPinned("a", true);
    store.materialize(["b"]);
    expect(store.get("c")).toBeNull();
    store.materialize(["big"]);
    expect(store.get("a")).toBe(predecoded.get("a"));
    expect(store.get("b")).toBe(predecoded.get("b"));
    expect(ledger.bytes).toBe(1280);
    store.evict("a");
    expect(ledger.bytes).toBe(640);
    ledger.limit = 1000;
    store.materialize(["big"]);
    expect(store.get("b")).toBe(predecoded.get("b"));
    expect(store.get("big")).toBeNull();
    expect(ledger.bytes).toBe(640);
    ledger.limit = 1280;
    store.materialize(["big"]);
    expect(store.get("b")).toBeNull();
    expect(ledger.bytes).toBe(1280);
    store.dispose();
    expect(ledger.held.size).toBe(0);
  });

  it("combines external and session aborts, resumes on a fresh signal and never fetches after disposal", async () => {
    const signals: AbortSignal[] = [];
    const store = createHybridLoader(context(), new Ledger(), {
      fetch: async (url, init) => {
        const signal = init!.signal!;
        signals.push(signal);
        if (signals.length === 2 && url === HYBRID_MANIFEST_URL) return Response.json(take);
        if (signals.length === 4) return mp3();
        return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      },
    });
    const controller = new AbortController();
    const shared = store.loadManifest();
    const loading = store.loadManifest(controller.signal);
    controller.abort();
    expect(await loading).toBeNull();
    expect(await shared).toBeNull();
    expect(await store.loadManifest()).toEqual(take);
    const job = store.request(["a"]);
    store.setPaused(true);
    await job;
    await store.request(["b"]);
    expect(signals.length).toBe(3);
    expect(signals[2].aborted).toBe(true);
    store.setPaused(false);
    await store.request(["a"]);
    expect(signals[3].aborted).toBe(false);
    expect(store.bytes).toBe(640);
    const late = store.request(["b"]);
    store.dispose();
    await late;
    await store.prefetchTier("c");
    expect(signals.length).toBe(5);
    expect(signals[4].aborted).toBe(true);
    expect(store.bytes).toBe(0);
    expect(store.get("a")).toBeNull();
  });

  it("does not let a late manifest replace a resumed session or restart old tier requests", async () => {
    const first = deferred<Response>();
    const paths: string[] = [];
    const signals: AbortSignal[] = [];
    const store = createHybridLoader(context(), new Ledger(), {
      fetch: async (url, init) => {
        paths.push(String(url));
        signals.push(init!.signal!);
        if (paths.length === 1) return first.promise;
        return Response.json(manifest(b));
      },
    });
    const old = store.prefetchTier("c");
    store.setPaused(true);
    expect(signals[0].aborted).toBe(true);
    store.setPaused(false);
    await store.loadManifest();
    first.resolve(Response.json(take));
    await old;
    expect(store.entries()).toEqual([b]);
    expect(paths).toEqual([HYBRID_MANIFEST_URL, HYBRID_MANIFEST_URL]);
  });

  it("keeps concurrent estimates separate and discards late decodes across pause, resume and disposal", async () => {
    const ledger = new Ledger();
    const jobs = [deferred<AudioBuffer>(), deferred<AudioBuffer>(), deferred<AudioBuffer>(), deferred<AudioBuffer>()];
    const started = jobs.map(() => deferred<void>());
    let calls = 0;
    const ac = context(() => {
      started[calls].resolve();
      return jobs[calls++].promise;
    });
    const store = createHybridLoader(ac, ledger, { manifest: take, fetch: mp3 });
    const first = store.request(["a", "b", "c"]);
    await started[1].promise;
    expect(ledger.held.size).toBe(1);
    expect(ledger.bytes).toBe(1536);
    expect(calls).toBe(2);
    store.setPaused(true);
    store.setPaused(false);
    const next = store.request(["a"]);
    jobs[0].resolve(buffer());
    await started[2].promise;
    expect(store.get("a")).toBeNull();
    jobs[2].resolve(buffer(150));
    await next;
    expect(ledger.bytes).toBe(768 + 600);
    jobs[1].resolve(buffer());
    await first;
    expect(ledger.bytes).toBe(600);
    expect(store.get("b")).toBeNull();
    const last = store.request(["c"]);
    await started[3].promise;
    store.dispose();
    jobs[3].resolve(buffer());
    await last;
    expect(ledger.held.size).toBe(0);
    expect(store.bytes).toBe(0);
  });

  it("finishes all koto callbacks before the other instruments and orders nature beds brook first", async () => {
    const entries = [
      sample("bell", { kind: "bell" }), sample("k1", { kind: "koto" }), sample("flute", { kind: "flute" }),
      sample("piano"), sample("k2", { kind: "koto" }),
      ...(["crickets", "birds", "brook"] as const).map((role) => sample(role, { tier: "b", kind: "nature", role })),
    ];
    const order: string[] = [], ready: string[] = [];
    let readyBeforePiano: string[] = [];
    const store = createHybridLoader(context(), new Ledger(), {
      fetch: async (url) => {
        if (url === HYBRID_MANIFEST_URL) return Response.json(manifest(...entries));
        order.push(entries.find((e) => e.path === url)!.id);
        if (order.at(-1) === "piano") readyBeforePiano = [...ready];
        return mp3();
      },
      onReady(id) { ready.push(id); },
    });
    await store.prefetchTier("c");
    await store.prefetchTier("b");
    expect(order).toEqual(["k1", "k2", "piano", "flute", "bell", "brook", "birds", "crickets"]);
    expect(readyBeforePiano).toEqual(["k1", "k2"]);
    expect(ready.length).toBe(8);
  });
});

describe("hybrid sample store: live sources and the ledger", () => {
  const preloaded = (ledger: Ledger, onEvict?: (id: string) => void) => {
    const predecoded = new Map([["a", buffer()], ["b", buffer()]]);
    const store = createHybridLoader(context(), ledger, { manifest: take, predecoded, ...(onEvict ? { onEvict } : {}) });
    store.materialize(["a", "b"]);
    return store;
  };

  it("keeps an evicted sample on the ledger until its last reader lets go, and says it was evicted", () => {
    const ledger = new Ledger(), evicted: string[] = [], store = preloaded(ledger, (id) => evicted.push(id));
    expect(ledger.bytes).toBe(1280);
    const one = store.acquire!("a")!, two = store.acquire!("a")!;
    expect(store.acquire!("nope")).toBeNull();
    store.evict("a");
    expect(evicted).toEqual(["a"]);
    expect(store.get("a")).toBeNull();
    expect([store.bytes, ledger.bytes]).toEqual([1280, 1280]);
    one(); one(); // (idempotent)
    expect(ledger.bytes).toBe(1280);
    two();
    expect([store.bytes, ledger.bytes]).toEqual([640, 640]);
  });

  it("under pressure gives up an idle sample before a sounding one, and claims room only when bytes came back", () => {
    const ledger = new Ledger(), stops = new Map<string, () => void>();
    const store = preloaded(ledger, (id) => stops.get(id)?.());
    const free = store.acquire!("a")!; // the older of the two, but it sounds
    expect(store.evictOldest!()).toBe(true);
    expect([store.get("a"), store.get("b")].map(Boolean)).toEqual([true, false]);
    expect(store.evictOldest!()).toBe(false); // its reader has not stopped: nothing freed yet
    expect(ledger.bytes).toBe(640);
    free();
    expect(ledger.bytes).toBe(0);
    // and when the owner stops the reads in onEvict, the room is there at once
    const again = preloaded(new Ledger(), (id) => stops.get(id)?.());
    for (const id of ["a", "b"]) stops.set(id, again.acquire!(id)!);
    expect(again.evictOldest!()).toBe(true);
    expect(again.bytes).toBe(640);
  });

  it("shares one decoder per format, and decodes on the live context when no more may be made", async () => {
    let made = 0;
    vi.stubGlobal("OfflineAudioContext", class {
      constructor(readonly ch: number, readonly len: number, readonly sampleRate: number) { if (made > 0) throw new Error("too many contexts"); made++; }
      decodeAudioData = async () => buffer();
    });
    const live = vi.fn(async () => buffer()), other = sample("d", { sampleRate: 24000 });
    const store = createHybridLoader(context(live), new Ledger(), {
      fetch: async (url) => (url === HYBRID_MANIFEST_URL ? Response.json(manifest(a, b, c, other)) : mp3()),
    });
    await store.request(["a", "b", "c", "d"]);
    expect(made).toBe(1);
    expect(live).toHaveBeenCalledTimes(1);
    expect(["a", "b", "c", "d"].every((id) => store.get(id))).toBe(true);
  });
});
