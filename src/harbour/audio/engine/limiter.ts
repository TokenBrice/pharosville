/**
 * Master limiter bridge. Sound starts instantly on a native branch (DynamicsCompressor brick-wall at -3 dB +
 * a gentle tanh soft clip); when the lookahead AudioWorklet (`pharos-lookahead-limiter`, a same-origin Vite
 * asset — never blob:/data:) has loaded, the bridge crossfades to it with equal gain over 50 ms and then
 * drops the native branch. A processor error fades the native branch back in from silence.
 *
 * Live, `ready` settles within LIMITER_LIVE_TIMEOUT_MS (sound must not wait on a slow network): if the module
 * is still loading by then, this bridge stays native for its lifetime.
 *
 * The worklet class is NOT imported here (that would pull its `registerProcessor` into the main bundle); only
 * its URL is. PROCESSOR_NAME is asserted equal to the worklet's LIMITER_PROCESSOR_NAME in the engine tests.
 */

import { AUDIO_LIMITER_WORKLET_URL } from "../worklets/limiter-url";
import { dbToGain } from "./mix";

export const PROCESSOR_NAME = "pharos-lookahead-limiter";
export const LIMITER_LIVE_TIMEOUT_MS = 800;
export const LIMITER_XFADE_SEC = 0.05;
export const LIMITER_DROP_NATIVE_MS = 60;
const NATIVE_DELAY_SEC = 0.006;
const ALIGN_SEC = NATIVE_DELAY_SEC - 0.0025; // worklet lookahead

export const NATIVE_THRESHOLD_DB = -3;
export const NATIVE_RATIO = 20;
/**
 * The spec's DynamicsCompressor applies an automatic makeup gain of (1 / curve(0 dBFS))^0.6. With thr -3 dB,
 * knee 0, ratio 20, curve(0 dB) = -3 + 3/20 = -2.85 dB, so makeup = +1.71 dB. The native branch trims it back
 * out so both branches sit at the same level below threshold and the crossfade is level-matched.
 */
export const NATIVE_MAKEUP_DB = 0.6 * -(NATIVE_THRESHOLD_DB - NATIVE_THRESHOLD_DB / NATIVE_RATIO);

export type LimiterMode = "native" | "worklet";

const moduleCache = new WeakMap<BaseAudioContext, Promise<boolean>>();

/** Soft clip: linear to 0.8, then a tanh knee that never exceeds 1.0. */
export function softClipCurve(points = 4097): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(points);
  const knee = 0.8;
  for (let i = 0; i < points; i++) {
    const x = (i / (points - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee));
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

const isOffline = (ac: BaseAudioContext) => typeof OfflineAudioContext !== "undefined" && ac instanceof OfflineAudioContext;

function loadModule(ac: BaseAudioContext): Promise<boolean> {
  let p = moduleCache.get(ac);
  if (!p) {
    const worklet = (ac as { audioWorklet?: AudioWorklet }).audioWorklet;
    p = worklet && typeof worklet.addModule === "function" && typeof AudioWorkletNode !== "undefined"
      ? worklet.addModule(AUDIO_LIMITER_WORKLET_URL).then(() => true, () => false)
      : Promise.resolve(false);
    moduleCache.set(ac, p);
  }
  return p;
}

export interface LimiterOptions {
  /** Wait for the worklet with no timeout (offline renders always do). */
  readonly waitForWorklet?: boolean;
  /** Called when a running worklet faults and the bridge falls back to native. */
  readonly onFallback?: () => void;
}

export class Limiter {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly ready: Promise<LimiterMode>;
  private readonly compressor: DynamicsCompressorNode;
  private readonly trim: GainNode;
  private readonly shaper: WaveShaperNode;
  private readonly nativeGain: GainNode;
  private readonly workletGain: GainNode;
  private worklet: AudioWorkletNode | null = null;
  private alignment: DelayNode | null = null;
  private modeValue: LimiterMode = "native";
  private nativeConnected = true;
  /** A processor error happened: never re-attach the worklet on this bridge. */
  private faulted = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(private readonly ac: BaseAudioContext, private readonly options: LimiterOptions = {}) {
    this.input = ac.createGain();
    this.output = ac.createGain();
    this.compressor = ac.createDynamicsCompressor();
    this.compressor.threshold.value = NATIVE_THRESHOLD_DB;
    this.compressor.knee.value = 0;
    this.compressor.ratio.value = NATIVE_RATIO;
    this.compressor.attack.value = 0.001;
    this.compressor.release.value = 0.12;
    this.trim = ac.createGain();
    this.trim.gain.value = dbToGain(-NATIVE_MAKEUP_DB);
    this.shaper = ac.createWaveShaper();
    this.shaper.curve = softClipCurve();
    this.shaper.oversample = "2x";
    this.nativeGain = ac.createGain();
    this.nativeGain.gain.value = 1;
    this.workletGain = ac.createGain();
    this.workletGain.gain.value = 0;
    this.input.connect(this.compressor);
    this.compressor.connect(this.trim);
    this.trim.connect(this.shaper);
    this.shaper.connect(this.nativeGain);
    this.nativeGain.connect(this.output);
    this.workletGain.connect(this.output);
    this.ready = this.boot();
  }

  get mode(): LimiterMode { return this.modeValue; }

  private async boot(): Promise<LimiterMode> {
    const load = loadModule(this.ac);
    const wait = this.options.waitForWorklet === true || isOffline(this.ac);
    if (wait) return (await load) ? this.attach() : "native";
    const box: { timer?: ReturnType<typeof setTimeout> } = {};
    const timeout = new Promise<boolean>((r) => { box.timer = setTimeout(() => r(false), LIMITER_LIVE_TIMEOUT_MS); });
    const first = await Promise.race([load, timeout]);
    clearTimeout(box.timer);
    return first ? this.attach() : "native";
  }

  /** Builds the worklet branch and swaps to it; "native" when it cannot (disposed, faulted, already attached). */
  private attach(): LimiterMode {
    if (this.disposed || this.faulted) return "native";
    if (this.worklet) return this.modeValue;
    let node: AudioWorkletNode;
    try {
      node = new AudioWorkletNode(this.ac, PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: "explicit",
      });
    } catch {
      return "native";
    }
    this.worklet = node;
    node.onprocessorerror = () => this.fallback();
    this.input.connect(node);
    this.swapToWorklet(node);
    return "worklet";
  }

  private swapToWorklet(node: AudioWorkletNode): void {
    const t = this.ac.currentTime;
    const live = !isOffline(this.ac) && (this.ac as { state?: string }).state === "running";
    this.modeValue = "worklet";
    this.nativeGain.gain.cancelScheduledValues(t);
    this.workletGain.gain.cancelScheduledValues(t);
    const start = t + NATIVE_DELAY_SEC;
    const end = start + LIMITER_XFADE_SEC;
    if (live && typeof this.ac.createDelay === "function") {
      // Match the compressor while both paths sound. Glide the delay to zero afterwards
      // so the worklet keeps its own latency without skipping 3.5 ms of audio.
      const delay = this.ac.createDelay(0.01);
      this.alignment = delay;
      delay.delayTime.value = ALIGN_SEC;
      delay.delayTime.setValueAtTime(ALIGN_SEC, end);
      delay.delayTime.linearRampToValueAtTime(0, end + 1);
      node.connect(delay);
      delay.connect(this.workletGain);
    } else {
      node.connect(this.workletGain);
    }
    if (!live) {
      // nothing audible yet (offline render before startRendering, or a suspended context): swap in place,
      // both as the param's intrinsic value and as an event at t, so no earlier gain survives the swap
      this.nativeGain.gain.value = 0;
      this.workletGain.gain.value = 1;
      this.nativeGain.gain.setValueAtTime(0, t);
      this.workletGain.gain.setValueAtTime(1, t);
      this.dropNative();
      return;
    }
    // Let the delay lines fill before opening the new branch. Without a DelayNode,
    // fade through silence at the midpoint to avoid mixing misaligned signals.
    const mid = start + LIMITER_XFADE_SEC / 2;
    this.nativeGain.gain.setValueAtTime(1, start);
    this.nativeGain.gain.linearRampToValueAtTime(0, this.alignment ? end : mid);
    this.workletGain.gain.setValueAtTime(0, this.alignment ? start : mid);
    this.workletGain.gain.linearRampToValueAtTime(1, end);
    const check = () => {
      this.timer = null;
      if (this.disposed || this.modeValue !== "worklet") return;
      if (this.ac.currentTime < end + 0.005) { this.timer = setTimeout(check, LIMITER_DROP_NATIVE_MS); return; }
      this.dropNative();
    };
    this.timer = setTimeout(check, LIMITER_DROP_NATIVE_MS);
  }

  private dropNative(): void {
    if (!this.nativeConnected) return;
    try { this.input.disconnect(this.compressor); } catch { /* ignore */ }
    this.nativeConnected = false;
  }

  /** Processor fault: the worklet now outputs silence; fade the native branch back in from silence. */
  private fallback(): void {
    if (this.disposed || this.modeValue === "native") return;
    const t = this.ac.currentTime;
    this.modeValue = "native";
    this.faulted = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.nativeConnected) { this.input.connect(this.compressor); this.nativeConnected = true; }
    this.nativeGain.gain.cancelScheduledValues(t);
    this.nativeGain.gain.setValueAtTime(0, t);
    this.nativeGain.gain.linearRampToValueAtTime(1, t + 0.03);
    this.workletGain.gain.cancelScheduledValues(t);
    this.workletGain.gain.setValueAtTime(0, t);
    if (this.worklet) {
      try { this.input.disconnect(this.worklet); } catch { /* ignore */ }
      try { this.worklet.disconnect(); } catch { /* ignore */ }
      this.worklet.onprocessorerror = null;
      this.worklet = null;
    }
    this.alignment?.disconnect();
    this.alignment = null;
    this.options.onFallback?.();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    for (const n of [this.input, this.compressor, this.trim, this.shaper, this.nativeGain, this.workletGain, this.worklet, this.alignment, this.output]) {
      try { n?.disconnect(); } catch { /* ignore */ }
    }
  }
}
