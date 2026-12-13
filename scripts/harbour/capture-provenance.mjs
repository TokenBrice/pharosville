/** Capture evidence is local diagnostics; unavailable driver identity is explicit, never guessed. */
export function classifyGpu(identity) {
  if (typeof identity !== "string" || !identity.trim() || /^(none|unknown|null|undefined|webgl(?: 2\.0)?|\?)$/i.test(identity.trim())) return "unknown";
  if (/swiftshader|llvmpipe|softpipe|software|swrast|microsoft basic render/i.test(identity)) return "software";
  return /nvidia|geforce|quadro|radeon|\bamd\b|intel|apple|adreno|mali|powervr|tegra/i.test(identity) ? "hardware" : "unknown";
}

export function compareProvenance(before, after) {
  const required = ["gpu", "browser", "backend", "buildHash", "fixtureHash", "viewport", "dpr", "effectiveState"];
  if ([before, after].some((p) => !p || required.some((key) => p[key] == null || p[key] === "") || classifyGpu(p.gpu) !== "hardware")) {
    return { status: "UNVERIFIED", exitCode: [before, after].some((p) => p && classifyGpu(p.gpu) !== "hardware") ? 78 : 1, incompatible: [], reason: "Missing or unverified capture provenance" };
  }
  // Builds may differ in an A/B; both must be identified. Everything controlling pixels must match.
  const incompatible = ["gpu", "browser", "backend", "driver", "fixtureHash", "viewport", "dpr", "effectiveState"]
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  return { status: incompatible.length ? "INCOMPATIBLE" : "VERIFIED", incompatible };
}

/** Runs in the capture page. The governor retires queries in FIFO order while continuing to
 * submit new frames. Stop at the last measured submission. The live queue may never be empty. */
export async function drainGovernor(tail) {
  const g = window.__harbour?.governor;
  const retired = () => g.gpuCompletedSamples + g.gpuDisjointSamples;
  const before = tail.gpuCompletedSamples + tail.gpuDisjointSamples;
  const target = before + tail.gpuPendingQueries;
  if (!Number.isSafeInteger(target) || !Number.isSafeInteger(tail.disjointStart)) return null;
  const deadline = performance.now() + tail.timeout;
  for (;;) {
    if (!g || window.__harbour?.governor !== g || g.frameId < tail.frame || retired() < before) {
      throw Error("Governor replaced during GPU measurement");
    }
    const pendingQueries = Math.max(0, target - retired());
    if (!pendingQueries || performance.now() >= deadline) {
      return { pendingQueries, disjointSamples: g.gpuDisjointSamples - tail.disjointStart };
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}
