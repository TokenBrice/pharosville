import { build } from "esbuild";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

const SIM_SEED_VIRTUAL = "sim-seed-generator.ts";
// Mirrors the stdin bundle in scripts/harbour/build-sim-seeds.mjs (which is itself a tracked input).
const SIM_SEED_SOURCE = `
export {buildSimLayout} from './src/harbour/sim/layout-graph.ts';
export {legTimes} from './src/harbour/sim/plan.ts';
export {outingSeed} from './src/harbour/sim/outings.ts';
export {simSeedVersion,simSeedKey} from './src/harbour/sim/seeds.ts';`;

const COMPILER_ENTRIES = ["scripts/harbour/archipelago/cli.ts"];
const TEST_ENTRIES = [
  "scripts/harbour/archipelago/archipelago.test.ts",
  "scripts/harbour/archipelago/botany.test.ts",
  "scripts/harbour/archipelago/compile.test.ts",
];

/** Non-import inputs read by the compiler/validator or pinning its toolchain (never compiler outputs). */
export const COMPILER_EXTRA_INPUTS = [
  "scripts/harbour/build-sim-seeds.mjs",
  "scripts/harbour/blender/island/capacity.json",
  "public/harbour/civic/manifest.json",
  "public/harbour/kit/manifest.json",
  "public/harbour/flora/vegetation.glb",
  "package-lock.json",
];

const WORLD_EXACT_INPUTS = new Set([
  "scripts/harbour/build-sim-seeds.mjs",
  "scripts/harbour/blender/island/capacity.json",
  "package.json",
  "package-lock.json",
  "vitest.config.ts",
  "src/test-setup.ts",
  ".github/workflows/deploy-cloudflare.yml",
]);

const WORLD_DIR_PREFIXES = [
  "scripts/harbour/archipelago/",
  "public/harbour/",
  "assets/harbour/",
  "src/harbour/data/",
];

const TSCONFIG_RE = /^tsconfig[^/]*\.json$/;

/** Staged compiler outputs (never hashed into compiler `sourceHash` even if a runtime file imports `?url`). */
const COMPILER_OUTPUTS = new Set([
  "public/harbour/archipelago-west.glb",
  "public/harbour/archipelago-west.glb.gz",
  "public/harbour/archipelago-east.glb",
  "public/harbour/archipelago-east.glb.gz",
  "public/harbour/archipelago-outer.glb",
  "public/harbour/archipelago-outer.glb.gz",
  "public/harbour/occlusion.bvh",
  "public/harbour/archipelago-flora.bin",
  "public/harbour/archipelago-groundcover.bin",
  "public/harbour/sea-sdf.webp",
  "public/harbour/fairways.png",
  "assets/harbour/sea-sdf.png",
  "src/harbour/data/sim-seeds.json",
  "src/harbour/data/layout.json",
  "assets/harbour/archipelago-manifest.json",
]);

function normalizeInput(p) {
  return p.split("?")[0].replaceAll("\\", "/");
}

function collectMetafileInputs(metafile, out) {
  for (const raw of Object.keys(metafile?.inputs ?? {})) {
    const p = normalizeInput(raw);
    if (p === SIM_SEED_VIRTUAL || p.startsWith("<") || p.startsWith("node_modules/") || p.startsWith("../")) continue;
    out.add(p);
  }
}

async function traceImports(entryPoints, root) {
  const absWorkingDir = resolve(root);
  const shared = {
    absWorkingDir,
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    packages: "external",
    metafile: true,
    define: { "import.meta.env": '{"PROD":true,"DEV":false}' },
  };
  const [entriesRes, seedsRes] = await Promise.all([
    build({ ...shared, entryPoints, outdir: "out" }),
    build({
      ...shared,
      stdin: { contents: SIM_SEED_SOURCE, resolveDir: absWorkingDir, sourcefile: SIM_SEED_VIRTUAL, loader: "ts" },
    }),
  ]);
  const out = new Set();
  collectMetafileInputs(entriesRes.metafile, out);
  collectMetafileInputs(seedsRes.metafile, out);
  return out;
}

/** Sorted repo-relative paths affecting compiler/validator output (excludes tests, docs, CI, and outputs). */
export async function compilerClosure(root = ROOT, exclude = []) {
  const files = await traceImports(COMPILER_ENTRIES, root);
  for (const extra of COMPILER_EXTRA_INPUTS) files.add(extra);
  for (const out of COMPILER_OUTPUTS) files.delete(out);
  for (const out of exclude) files.delete(normalizeInput(out));
  return [...files].sort();
}

/** Sorted repo-relative import closure for the compiler and archipelago Vitest suites (plus sim-seed bundle). */
export async function worldClosure(root = ROOT) {
  const files = await traceImports([...COMPILER_ENTRIES, ...TEST_ENTRIES], root);
  for (const extra of COMPILER_EXTRA_INPUTS) files.add(extra);
  return [...files].sort();
}

/** Whether a repo-relative path matches the non-import inputs for the `world` CI lane. */
export function isNonImportWorldInput(file) {
  const p = normalizeInput(file);
  if (WORLD_EXACT_INPUTS.has(p) || TSCONFIG_RE.test(p)) return true;
  return WORLD_DIR_PREFIXES.some((prefix) => p.startsWith(prefix));
}

/** Whether any changed repo-relative path intersects the full world closure or its non-import inputs. */
export async function isWorldAffected(changedFiles, root = ROOT) {
  const list = [...changedFiles].map(normalizeInput).filter(Boolean);
  if (list.length === 0) return false;
  if (list.some(isNonImportWorldInput)) return true;
  const closure = new Set(await worldClosure(root));
  return list.some((p) => closure.has(p));
}
