import { devices } from "@playwright/test";
import { hardwareGpuLaunchArgs } from "./gpu-launch-args.mjs";

export { hardwareGpuLaunchArgs, shouldUseHardwareGpu } from "./gpu-launch-args.mjs";

export const PHAROSVILLE_BASE_VIEWPORT = { width: 1440, height: 960 } as const;

type ReducedMotion = "reduce" | "no-preference";
type TraceMode = "off" | "on" | "retain-on-failure" | "on-first-retry" | "on-all-retries";

interface PharosvilleProjectUse {
  baseURL: string;
  contextOptions: { reducedMotion: ReducedMotion };
  trace: TraceMode;
  viewport: typeof PHAROSVILLE_BASE_VIEWPORT;
}

export function buildSharedUse(baseURL: string, trace: TraceMode): PharosvilleProjectUse {
  return {
    baseURL,
    viewport: PHAROSVILLE_BASE_VIEWPORT,
    contextOptions: { reducedMotion: "reduce" },
    trace,
  };
}

const browserDeviceProfiles = {
  chromium: devices["Desktop Chrome"],
  firefox: devices["Desktop Firefox"],
  webkit: devices["Desktop Safari"],
} as const;

type AllowedBrowser = keyof typeof browserDeviceProfiles;

/**
 * MEASURED, do not retry: Firefox in `mcr.microsoft.com/playwright:v1.59.1-noble`
 * (the CI image at the time; CI now runs `v1.63.0-noble`, unmeasured for this)
 * cannot produce a WebGL context AT ALL. Reproduced in that exact image with
 * `webgl.force-enabled` / `webgl.disabled` / `webgl.forbid-software` prefs, and
 * with `LIBGL_ALWAYS_SOFTWARE`, `GALLIUM_DRIVER=llvmpipe` and
 * `MOZ_ENABLE_WEBRENDER` — every combination returns no context. Locally
 * Firefox is fine both on the GPU and forced to software GL, so this is the
 * container, not the browser.
 *
 * The consequence is a policy question, not a config one: the cross-browser
 * lane can only ever exercise the DOM fallback in CI. See TESTING.md.
 */
export function shouldReuseExistingServer() {
  if (process.env.PHAROSVILLE_VISUAL_REUSE === "1") return true;
  if (process.env.PHAROSVILLE_VISUAL_REUSE === "0") return false;
  return !process.env.CI;
}

export function parseBrowserSelection() {
  const configured = process.env.PHAROSVILLE_VISUAL_BROWSERS
    ?.split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const requested = configured?.length ? configured : ["chromium"];
  const normalized = [...new Set(requested)];
  const unsupported = normalized.filter((browser) => !Object.hasOwn(browserDeviceProfiles, browser));
  if (unsupported.length > 0) {
    throw new Error(`Unsupported browser project(s): ${unsupported.join(", ")}`);
  }
  return normalized as AllowedBrowser[];
}

export function buildBrowserProjects(base: PharosvilleProjectUse) {
  return parseBrowserSelection().map((browser) => {
    const args = hardwareGpuLaunchArgs(browser);
    const launchOptions = args.length > 0 ? { args } : {};
    return {
      name: `desktop-${browser}`,
      use: {
        ...browserDeviceProfiles[browser],
        baseURL: base.baseURL,
        contextOptions: base.contextOptions,
        viewport: base.viewport,
        trace: base.trace,
        ...(Object.keys(launchOptions).length > 0 ? { launchOptions } : {}),
      },
    };
  });
}
