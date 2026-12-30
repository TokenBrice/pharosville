/** What the limiter and the Air share to boot their AudioWorklets: offline detection, one module load per context, the node. */

export const isOffline = (ac: BaseAudioContext): boolean => typeof OfflineAudioContext !== "undefined" && ac instanceof OfflineAudioContext;

/** Whether `ac` can load and run an AudioWorklet at all (never on an insecure origin or an old browser). */
export const canLoadWorklet = (ac: BaseAudioContext): boolean =>
  typeof (ac as { audioWorklet?: AudioWorklet }).audioWorklet?.addModule === "function" && typeof AudioWorkletNode !== "undefined";

/** One stereo processor node (throws when the processor is not registered). */
export const stereoWorkletNode = (ac: BaseAudioContext, name: string): AudioWorkletNode => new AudioWorkletNode(ac, name, {
  numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit",
});

const loads = new WeakMap<BaseAudioContext, Map<string, Promise<boolean>>>();

/** Load the worklet module at `url` once per context; false when it cannot load. Never rejects. */
export function loadWorkletModule(ac: BaseAudioContext, url: string): Promise<boolean> {
  let cache = loads.get(ac);
  if (!cache) loads.set(ac, cache = new Map());
  let load = cache.get(url);
  if (!load) {
    load = canLoadWorklet(ac)
      ? Promise.resolve().then(() => ac.audioWorklet.addModule(url)).then(() => true, () => false)
      : Promise.resolve(false);
    cache.set(url, load);
  }
  return load;
}
