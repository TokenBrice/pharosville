/** Capture evidence is local diagnostics; unavailable driver identity is explicit, never guessed. */
export function classifyGpu(identity) {
  if (typeof identity !== "string" || !identity.trim() || /^(none|unknown|null|undefined|webgl(?: 2\.0)?|\?)$/i.test(identity.trim())) return "unknown";
  if (/swiftshader|llvmpipe|softpipe|software|swrast|microsoft basic render/i.test(identity)) return "software";
  return /nvidia|geforce|quadro|radeon|\bamd\b|intel|apple|adreno|mali|powervr|tegra/i.test(identity) ? "hardware" : "unknown";
}

export function detectGpuBackend(gpu, fallback = "WebGL2") {
  return gpu.match(/Vulkan|Metal|Direct3D\d*|D3D\d*|OpenGL(?: ES)?/i)?.[0] ?? fallback;
}

/** Serialized into the page. Dev captures can fall back to loaded content, built link smoke cannot. */
export async function collectDeliveryIdentity({ required = false } = {}) {
  const digest = async (path) => {
    const response = await fetch(path);
    if (!response.ok || (path.endsWith("json") && !response.headers.get("content-type")?.includes("json"))) {
      if (required) throw new Error(`Missing built identity ${path}`);
      return null;
    }
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await response.arrayBuffer()))].map((n) => n.toString(16).padStart(2, "0")).join("");
  };
  return { documentHash: await digest("/"), assetRegistryHash: await digest("/asset-registry.json") };
}

/** JSON with sorted keys, so receipts written in another field order still compare equal. */
const canonical = (value) => JSON.stringify(value, (_key, v) => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));

/** A replayable API snapshot: `{ epoch, responses }`, or a scenario's `{ epoch, steps: [{ atMs: 0, responses }, …] }`. */
export function requireSnapshot(snapshot, epoch = snapshot?.epoch) {
  const isResponses = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const steps = snapshot?.steps;
  if (steps === undefined ? !isResponses(snapshot?.responses) : !Array.isArray(steps) || !steps.length || steps.some((step) => !isResponses(step?.responses))) {
    throw new Error("Snapshot requires responses, or non-empty steps with responses");
  }
  if (epoch === null || !Number.isFinite(Number(epoch))) throw new Error("Snapshot requires epoch or --epoch");
  return snapshot;
}

/** Where a capture and its burst frames go. The image and sidecar names always differ, whatever the case of `.png`. */
export function capturePaths(out) {
  if (!/\.png$/i.test(out)) throw new Error(`--out must end in .png: ${out}`);
  const stem = out.slice(0, -4), frame = (index) => (index ? `${stem}-${String(index - 1).padStart(2, "0")}` : stem);
  return { image: (index = 0) => (index ? `${frame(index)}.png` : out), sidecar: (index = 0) => `${frame(index)}.provenance.json` };
}

export function compareProvenance(before, after) {
  const required = ["gpu", "browser", "backend", "buildHash", "fixtureHash", "viewport", "dpr", "effectiveState"];
  if ([before, after].some((p) => !p || required.some((key) => p[key] == null || p[key] === "") || classifyGpu(p.gpu) !== "hardware")) {
    return { status: "UNVERIFIED", exitCode: [before, after].some((p) => p && classifyGpu(p.gpu) !== "hardware") ? 78 : 1, incompatible: [], reason: "Missing or unverified capture provenance" };
  }
  // Builds may differ in an A/B; both must be identified. Everything controlling pixels must match.
  // Of the device only motion preference and input kind do; the browser and GPU are compared above.
  const controls = (p) => ({ ...p, device: { reducedMotion: p.device?.reducedMotion, input: p.device?.input } });
  const [a, b] = [controls(before), controls(after)];
  const incompatible = ["gpu", "browser", "backend", "driver", "fixtureHash", "viewport", "dpr", "effectiveState", "device"]
    .filter((key) => canonical(a[key]) !== canonical(b[key]));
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
