import type { Plugin } from "vite";
// @ts-expect-error The shared bundle budgets ship without TypeScript declarations.
import { audioJsChunkPattern } from "../bundle-budgets.mjs";

const mountedAudioUiModules = new Set([
  "controller.ts",
  "legend.ts",
  "SoundToggle.tsx",
  "SoundPopover.tsx",
  "sound-toggle.css",
  "sound-popover.css",
]);

/**
 * True for every module under `src/harbour/audio/` except the mounted sound UI surface
 * (controller, legend, SoundToggle/SoundPopover and their stylesheets). Core engine, bank, synth,
 * feed and music modules may only live in lazy audio chunks, never in index/harbour-app/mount.
 */
export function isCoreAudioModuleId(id: string): boolean {
  const match = id.replace(/\\/g, "/").match(/(?:^|\/)src\/harbour\/audio\/(.+)$/);
  if (!match) return false;
  const relativePath = match[1]!.split("?")[0]!;
  return !mountedAudioUiModules.has(relativePath);
}

/** `assets/<name>` directly, with a name the Audio JS budget counts (scripts/bundle-budgets.mjs owns the list). */
const isAudioChunkFile = (fileName: string): boolean =>
  fileName.startsWith("assets/") && audioJsChunkPattern.test(fileName.slice("assets/".length));

/**
 * Build-only guard over Rollup's rendered module graph (immune to Terser identifier mangling):
 * any core audio module must live in one of the eight audited lazy audio chunks, so neither the
 * entry/Harbour/mount chunks nor an unlisted audio chunk can escape the Audio JS budget.
 */
export function enforceCoreAudioIsolation(): Plugin {
  return {
    name: "pharosville-enforce-core-audio-isolation",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        const coreAudioModules = output.moduleIds.filter(isCoreAudioModuleId);
        if (coreAudioModules.length > 0 && !isAudioChunkFile(output.fileName)) {
          this.error(
            `Core audio module(s) landed in unlisted JS chunk ${output.fileName}: ${coreAudioModules.join(", ")}. ` +
              "Keep audio engine/bank/synth/feed/music modules in the eight audited audio chunks " +
              "(ambience, music, feed, audio-shared, audio-limiter.worklet, audio-reverb.worklet, sounding-stone, unplayed-names) so the Audio JS cap covers them.",
          );
        }
      }
    },
  };
}
