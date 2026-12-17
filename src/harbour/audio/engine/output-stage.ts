/**
 * Output stage: an M/S width matrix per listening mode (gliding τ = 0.1 s, so mode switches never click),
 * then a Butterworth HPF at 30 Hz (sub-rumble the playback chain cannot reproduce) and a Butterworth LPF at
 * 14.5 kHz (procedural noise above it is only fizz).
 *
 *   L' = L·(1+w)/2 + R·(1−w)/2,   R' = R·(1+w)/2 + L·(1−w)/2      (M + w·S, M − w·S)
 *
 * Speakers keep full width; headphones narrow slightly (no crossfeed path, no comb); mono folds to M.
 */

import { createHighpass, createLowpass } from "./filters";
import type { OutputMode } from "./mix";

export const OUTPUT_WIDTH: Readonly<Record<OutputMode, number>> = { speakers: 1, headphones: 0.78, mono: 0 };
/** Pan scale callers pass to `place()`: the matrix already narrows, this keeps hard pans off the extremes. */
export const OUTPUT_PAN_SCALE: Readonly<Record<OutputMode, number>> = { speakers: 1, headphones: 0.8, mono: 0 };
export const OUTPUT_GLIDE_TAU = 0.1;
export const OUTPUT_HPF_HZ = 30;
export const OUTPUT_LPF_HZ = 14_500;

export class OutputStage {
  readonly input: GainNode;
  readonly output: BiquadFilterNode;
  private readonly splitter: ChannelSplitterNode;
  private readonly merger: ChannelMergerNode;
  private readonly direct: [GainNode, GainNode];
  private readonly cross: [GainNode, GainNode];
  private readonly hpf: BiquadFilterNode;
  private modeValue: OutputMode;

  constructor(private readonly ac: BaseAudioContext, mode: OutputMode = "speakers") {
    this.modeValue = mode;
    this.input = ac.createGain();
    this.input.channelCount = 2;
    this.input.channelCountMode = "explicit";
    this.splitter = ac.createChannelSplitter(2);
    this.merger = ac.createChannelMerger(2);
    const w = OUTPUT_WIDTH[mode];
    const g = (v: number) => { const n = ac.createGain(); n.gain.value = v; return n; };
    this.direct = [g((1 + w) / 2), g((1 + w) / 2)];
    this.cross = [g((1 - w) / 2), g((1 - w) / 2)];
    this.input.connect(this.splitter);
    // L -> L' (direct[0]), R -> R' (direct[1]); L -> R' (cross[0]), R -> L' (cross[1])
    this.splitter.connect(this.direct[0], 0);
    this.splitter.connect(this.direct[1], 1);
    this.splitter.connect(this.cross[0], 0);
    this.splitter.connect(this.cross[1], 1);
    this.direct[0].connect(this.merger, 0, 0);
    this.cross[1].connect(this.merger, 0, 0);
    this.direct[1].connect(this.merger, 0, 1);
    this.cross[0].connect(this.merger, 0, 1);
    this.hpf = createHighpass(ac, OUTPUT_HPF_HZ);
    this.output = createLowpass(ac, OUTPUT_LPF_HZ);
    this.merger.connect(this.hpf);
    this.hpf.connect(this.output);
  }

  get mode(): OutputMode { return this.modeValue; }
  get panScale(): number { return OUTPUT_PAN_SCALE[this.modeValue]; }

  setMode(mode: OutputMode, t: number = this.ac.currentTime): void {
    this.modeValue = mode;
    const w = OUTPUT_WIDTH[mode];
    for (const n of this.direct) n.gain.setTargetAtTime((1 + w) / 2, t, OUTPUT_GLIDE_TAU);
    for (const n of this.cross) n.gain.setTargetAtTime((1 - w) / 2, t, OUTPUT_GLIDE_TAU);
  }

  dispose(): void {
    for (const n of [this.input, this.splitter, ...this.direct, ...this.cross, this.merger, this.hpf, this.output]) {
      try { n.disconnect(); } catch { /* ignore */ }
    }
  }
}
