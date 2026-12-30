/**
 * Hardware rendering for the local visual lane.
 *
 * Playwright's bundled Chromium falls back to SwiftShader with DEFAULT flags —
 * that part of the documented warning is exact. What it does not say is that
 * the fallback is a flag choice, not a limitation: the same bundled browser
 * reports `ANGLE (NVIDIA, Vulkan 1.4.341, RTX 5070 Ti)` when asked for the GPU.
 *
 * That matters because SwiftShader draws this scene at about 2fps, and the
 * lane is not merely slow at that rate — it is WRONG. Multi-second long tasks
 * time out clicks and trip the world's error boundary, so the operator's own
 * merge gates fail locally for reasons that have nothing to do with the code
 * under test.
 *
 * This does NOT reopen the rule it sits next to: look and frame time are still
 * judged with `npm run preview`, which launches the operator's real Chrome with
 * the fixed capture profiles in `scripts/harbour/shared-browser.mjs`. This only
 * stops the correctness lane from being crippled.
 *
 * Off under CI, whose runners have no GPU to ask for, and overridable either
 * way with `PHAROSVILLE_VISUAL_GPU`.
 */
const HARDWARE_GPU_ARGS = [
  "--ignore-gpu-blocklist",
  "--enable-gpu",
  "--use-cmd-decoder=passthrough",
];

export function shouldUseHardwareGpu() {
  if (process.env.PHAROSVILLE_VISUAL_GPU === "1") return true;
  if (process.env.PHAROSVILLE_VISUAL_GPU === "0") return false;
  return !process.env.CI;
}

export function hardwareGpuLaunchArgs(browser, platform = process.platform) {
  // CI proves the DOM fallback. Default Chromium can still create SwiftShader
  // without hardware flags, blocking that DOM behind software scene rendering.
  if (browser === "chromium" && process.env.CI && !shouldUseHardwareGpu()) return ["--disable-webgl"];
  // ANGLE Vulkan falls back to SwiftShader on macOS; Metal reaches the real GPU.
  return browser === "chromium" && shouldUseHardwareGpu()
    ? [...HARDWARE_GPU_ARGS, platform === "darwin" ? "--use-angle=metal" : "--use-angle=vulkan"]
    : [];
}
