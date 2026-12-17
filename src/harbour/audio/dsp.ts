/**
 * The harbour's one-shot DSP, purified (Phase 1C): a thin face over the grounded maritime-garden kit
 * (synth/kit.ts) and its 23 clips (synth/clips.ts). The legacy noisy synthesisers (creak, cricket, crunch,
 * adze, saw, owl, gun, drizzle, rain, songbird) are gone: rain lives in the beds (Bed C), and every kind here
 * is a grounded sound of the harbour itself.
 */

import { PURIFIED_SYNTHS, type PurifiedClipKind } from "./synth/clips";

export type { Clip, Rng } from "./synth/kit";
export { makeRng } from "./synth/kit";
export {
  CLIP_FIRST, CLIP_LAZY, CLIP_MONO, CLIP_PLAN, CLIP_RATE, CLIP_REFRESH, CLIP_SECONDS, CLIP_WARM, estimateClipBankBytes,
  PURIFIED_SYNTHS as SYNTHS, renderClipNow as renderNow,
} from "./synth/clips";

/** Every one-shot the harbour can play: the 23 purified kinds. */
export type ClipKind = PurifiedClipKind;

/** The kinds in a fixed order (tests, diagnostics). */
export const CLIP_KINDS = Object.keys(PURIFIED_SYNTHS) as readonly ClipKind[];

/** A wave on the shore (stereo). */
export const shoreWash = PURIFIED_SYNTHS.shore;
/** Near thunder: the tearing crack, then the roll. */
export const thunder = PURIFIED_SYNTHS.thunder;
/** Far thunder: only the low roll. */
export const rumble = PURIFIED_SYNTHS.rumble;
