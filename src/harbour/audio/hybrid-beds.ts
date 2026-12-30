/**
 * The hybrid nature beds (Option B): the optional CC0 loops (garden birds by day, crickets by night, the brook) that join
 * the synthesised beds as they load. This module owns the sample store, the manifest's retries, the live and fading beds
 * and their twilight crossfade; ambience.ts owns the levels, the clock and the bus they play into, and is this module's
 * only browser importer (so the bundler keeps it inside the lazy ambience chunk).
 */
import type { HarbourAudio } from "./engine/audio-core";
import { createHybridLoader, type HybridNatureRole, type HybridPreload, type HybridSampleStore } from "./engine/hybrid-loader";
import { clamp01, dbToGain } from "./engine/mix";

/** A manifest that would not load is asked for again after 30, 60 and 120 s, then not until the next play session. */
const MANIFEST_RETRIES = 3, MANIFEST_BACKOFF_SEC = 30;
const NATURE_IDS = { birds: "garden-birds", crickets: "night-crickets", brook: "garden-brook" };
/** The fade of the beds and the one-shots when the sound is switched off or hidden, before they are released outright. */
export const PAUSE_RETRACT_SEC = 0.03;

interface HybridBed {
  id: string;
  buf: AudioBuffer;
  sources: AudioBufferSourceNode[];
  gain: GainNode;
  nodes: AudioNode[];
  /** The level last steered to; unset until the first. */
  aim?: number;
  /** Lets go of the store's PCM once both reads have stopped. */
  free: (() => void) | null | undefined;
  evictId?: string | undefined;
}

/** What the beds read from the ambience that owns them, live. */
export interface HybridBedsHost {
  readonly ac: BaseAudioContext;
  readonly engine: HarbourAudio;
  /** The caller drives the clock (offline rendering). */
  readonly manual: boolean;
  readonly inputs: Readonly<{ night: number; garden: number; waterfall: number }>;
  /** Neither paused nor disposed. */
  active(): boolean;
  /** The audio time the synthesised beds started. */
  born(): number;
  /** The bus the beds play into. */
  output(): AudioNode;
  /** A role's level under the current inputs, before its trim. */
  level(role: HybridNatureRole): number;
}

export class HybridBeds {
  /** The sample store (nature loops and the music's samples); null when hybrid sound is off. */
  readonly store: HybridSampleStore | null;
  private diurnal: "birds" | "crickets" | null = null;
  private readonly beds = new Map<HybridNatureRole, HybridBed>();
  private readonly fading = new Set<HybridBed>();
  private manifestRequested = false;
  /** Failed manifest reads this play session, and when the next may go out (audio time). */
  private manifestFails = 0;
  private manifestAt = -Infinity;
  /** Advanced by every pause: a manifest read that outlives its play session is ignored. */
  private epoch = 0;
  private wanted = "";
  private retryAt = 0;
  private disposed = false;

  /** `hybrid`: lazy samples by default live, none by default offline, or predecoded for a deterministic render. */
  constructor(private readonly host: HybridBedsHost, hybrid: boolean | HybridPreload | undefined) {
    const preload = typeof hybrid === "object" ? hybrid : undefined;
    this.store = hybrid === false || (hybrid === undefined && host.manual) ? null
      : createHybridLoader(host.ac, host.engine, {
        ...(preload ? { manifest: preload.manifest, predecoded: preload.predecoded } : {}),
        onReady: () => this.sync(),
        onEvict: (id) => this.stopBedsOf(id),
      });
  }

  /** Beds sounding now, the ones fading out included. */
  get count(): number { return this.beds.size + this.fading.size; }

  /** Drop the store's oldest sample for the clip bank, and leave the bank 15 s before asking for it again. */
  reclaim(): boolean {
    if (!this.store?.evictOldest?.()) return false;
    this.retryAt = this.host.ac.currentTime + 15;
    return true;
  }

  /** Stop the loads and fade the beds (at once on a clock that will not run the fade); the manifest's count restarts. */
  pause(): void {
    this.store?.setPaused(true);
    const liveFade = !this.host.manual && this.host.ac.state === "running";
    if (liveFade) {
      for (const bed of this.fading) bed.evictId = undefined;
      for (const role of [...this.beds.keys()]) this.fade(role);
    } else {
      for (const bed of this.beds.values()) { bed.evictId = undefined; this.disconnect(bed); }
      this.beds.clear();
      this.releaseFading();
    }
    this.wanted = "";
    this.manifestRequested = false;
    this.manifestFails = 0; this.manifestAt = -Infinity;
    this.epoch++;
  }

  resume(): void {
    this.store?.setPaused(false);
    this.sync();
  }

  /** Release the beds still fading out now, keeping their samples. */
  releaseFading(): void {
    for (const bed of [...this.fading]) { bed.evictId = undefined; this.disconnect(bed); }
  }

  dispose(): void {
    this.disposed = true;
    for (const bed of [...this.beds.values(), ...this.fading]) {
      bed.evictId = undefined;
      this.disconnect(bed);
    }
    this.beds.clear();
    this.store?.dispose();
  }

  /** Follow the inputs: ask for the samples the hour and the place want, start, steer and cross-fade their beds. */
  sync(): void {
    const { store, host } = this, { ac } = host;
    if (!host.active() || !store?.enabled) return;
    if (!store.manifest) {
      if (!this.manifestRequested && this.manifestFails <= MANIFEST_RETRIES && ac.currentTime >= this.manifestAt) {
        const epoch = this.epoch;
        this.manifestRequested = true;
        void store.loadManifest().then((manifest) => {
          if (epoch !== this.epoch) return; // a pause aborted it, and has already reset the count
          this.manifestRequested = false;
          if (manifest) { this.sync(); return; }
          this.manifestAt = ac.currentTime + MANIFEST_BACKOFF_SEC * 2 ** this.manifestFails++;
        });
      }
      return;
    }

    const { night, garden, waterfall } = host.inputs, t = ac.currentTime;
    const next = night < 0.45 ? "birds" : night >= 0.55 ? "crickets" : this.diurnal ?? (night < 0.5 ? "birds" : "crickets");
    const other = next === "birds" ? "crickets" : "birds";
    // A download for the previous time of day may also finish after the switch.
    const otherId = NATURE_IDS[other];
    const otherFading = [...this.fading].some((b) => b.id === otherId);
    if (this.diurnal !== next || (!otherFading && store.get(otherId))) {
      if (!host.manual && ac.state === "running" && this.beds.has(other)) {
        // Gentle ~3 s twilight crossfade; evict once the outgoing bed finishes fading out.
        this.fade(other, 0.7, 3, otherId);
      } else {
        this.fade(other);
        store.evict(otherId);
      }
      this.diurnal = next;
    }
    const roles: HybridNatureRole[] = [next];
    if (waterfall > 0.05 || garden > 0.1) roles.push("brook");
    else this.fade("brook");

    const ids = roles.map((role) => NATURE_IDS[role]), wanted = ids.join(",");
    // Record the request before materialize, whose onReady can run synchronously. Back off on a refused cache fill.
    if (wanted !== this.wanted || (t >= this.retryAt && ids.some((id) => !store.get(id)))) {
      this.wanted = wanted;
      this.retryAt = t + 10;
      if (host.manual) store.materialize(ids);
      else void store.request(ids);
    }
    for (const role of roles) {
      const id = NATURE_IDS[role], buf = store.get(id), entry = store.entry(id);
      let bed = this.beds.get(role);
      if (bed && bed.buf !== buf) {
        this.fade(role);
        bed = undefined;
      }
      if (!buf || !entry) continue;
      const target = clamp01(host.level(role)) * dbToGain(entry.trimDb) * Math.SQRT1_2;
      if (!bed && target > 1e-5) bed = this.start(role, id, buf, t);
      if (!bed) continue;
      if (bed.aim === target) continue;
      bed.aim = target;
      const param = bed.gain.gain;
      param.cancelScheduledValues(t);
      param.setTargetAtTime(target, t, host.manual && t <= host.born() + 0.05 ? 0.05 : 2);
    }
  }

  private start(role: HybridNatureRole, id: string, buf: AudioBuffer, t: number): HybridBed | undefined {
    const { ac } = this.host;
    const gain = ac.createGain();
    gain.gain.value = 0;
    gain.connect(this.host.output());
    const bed: HybridBed = { id, buf, sources: [], gain, nodes: [gain], free: this.store?.acquire?.(id) };
    try {
      for (const right of [false, true]) {
        const src = ac.createBufferSource();
        bed.sources.push(src);
        bed.nodes.push(src);
        src.buffer = buf;
        src.loop = true;
        src.playbackRate.value = right ? 1.008 : 1;
        if (typeof ac.createStereoPanner === "function") {
          const pan = ac.createStereoPanner();
          bed.nodes.push(pan);
          pan.pan.value = right ? 0.55 : -0.55;
          src.connect(pan).connect(gain);
        } else src.connect(gain);
        src.start(t, right ? (0.41 * buf.duration) % buf.duration : 0);
      }
    } catch {
      this.disconnect(bed);
      return undefined;
    }
    this.beds.set(role, bed);
    return bed;
  }

  private fade(role: HybridNatureRole, tau = 0.005, stopSec = PAUSE_RETRACT_SEC, evictId?: string): void {
    const bed = this.beds.get(role);
    if (!bed) return;
    this.beds.delete(role);
    bed.evictId = evictId;
    this.fading.add(bed);
    const t = this.host.ac.currentTime, param = bed.gain.gain;
    param.cancelScheduledValues(t);
    param.setTargetAtTime(0, t, tau);
    bed.sources[0]!.onended = () => this.disconnect(bed);
    try { for (const src of bed.sources) src.stop(t + stopSec); }
    catch { this.disconnect(bed); }
  }

  /** The store dropped `id` under pressure: its reads end now, so the bytes they hold really come back. */
  private stopBedsOf(id: string): void {
    const now = this.host.manual || this.host.ac.state !== "running";
    for (const [role, bed] of this.beds) {
      if (bed.id !== id) continue;
      if (!now) { this.fade(role); continue; }
      this.beds.delete(role);
      this.disconnect(bed);
    }
    if (now) for (const bed of [...this.fading]) if (bed.id === id) this.disconnect(bed);
  }

  private disconnect(bed: HybridBed): void {
    this.fading.delete(bed);
    const evictId = bed.evictId;
    bed.evictId = undefined;
    bed.gain.gain.cancelScheduledValues(this.host.ac.currentTime);
    bed.gain.gain.value = 0;
    for (const src of bed.sources) {
      src.onended = null;
      try { src.stop(); } catch { /* already ended or never started */ }
      try { src.buffer = null; } catch { /* already released */ }
    }
    for (const node of bed.nodes) { try { node.disconnect(); } catch { /* already disconnected */ } }
    bed.free?.();
    bed.free = null;
    if (evictId && !this.disposed && ![...this.beds.values()].some((b) => b.buf === bed.buf) && this.store?.get(evictId) === bed.buf) {
      this.store.evict(evictId);
    }
  }
}
