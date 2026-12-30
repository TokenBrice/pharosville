import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

const SIM_SEED_VIRTUAL = "sim-seed-generator.ts";
// Mirrors the stdin bundle in scripts/harbour/build-sim-seeds.mjs (which is itself a tracked input).
const SIM_SEED_SOURCE = `
export {buildSimLayout} from './src/harbour/sim/layout-graph.ts';
export {legTimes} from './src/harbour/sim/plan.ts';
export {outingSeed} from './src/harbour/sim/outings.ts';
export {SIM_SEED_VERSION,simSeedKey} from './src/harbour/sim/seeds.ts';`;

const COMPILER_ENTRIES = ["scripts/harbour/archipelago/cli.ts"];
const SIM_SEED_SCRIPT = "scripts/harbour/build-sim-seeds.mjs";
/** Packages that run, bundle or (through `createRequire`) validate for the compiler without a traceable import. */
const TOOLCHAIN_PACKAGES = ["tsx", "esbuild", "gltf-validator"];
const TEST_ENTRIES = [
  "scripts/harbour/archipelago/archipelago.test.ts",
  "scripts/harbour/archipelago/botany.test.ts",
  "scripts/harbour/archipelago/compile.test.ts",
];

/** Non-import inputs read by the compiler/validator or pinning its toolchain (never compiler outputs). */
export const COMPILER_EXTRA_INPUTS = [
  SIM_SEED_SCRIPT,
  "scripts/harbour/archipelago/capacity.json",
  "public/harbour/civic/manifest.json",
  "public/harbour/kit/manifest.json",
  "public/harbour/flora/vegetation.glb",
  // The lockfile is hashed only through `compilerToolchainFingerprint` (the compiler's own
  // dependency graph), so unrelated dev-dependency bumps do not invalidate the stage.
  ".node-version",
  "tsconfig.json",
];

const WORLD_EXACT_INPUTS = new Set([
  "scripts/harbour/build-sim-seeds.mjs",
  "package.json",
  "package-lock.json",
  ".node-version",
  ".github/actions/setup-workspace/action.yml",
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

/**
 * Everything a publish installs, in install order: the layout, then the manifest that vouches for it, come last
 * (stage.ts and the sync workflow read this list). Never hashed into the compiler `sourceHash`, even if a runtime
 * file imports one with `?url`.
 */
export const COMPILER_OUTPUTS = Object.freeze([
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

/** Bare npm package name of an external import specifier, or null for builtins/relative/absolute paths. */
function packageName(spec) {
  if (spec.startsWith("node:") || spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("<")) return null;
  const parts = spec.split("/");
  return spec.startsWith("@") ? (parts.length > 1 ? parts.slice(0, 2).join("/") : null) : parts[0];
}

function collectExternalPackages(metafile, out) {
  for (const input of Object.values(metafile?.inputs ?? {}))
    for (const imp of input.imports ?? []) {
      if (!imp.external) continue;
      const name = packageName(imp.path);
      if (name) out.add(name);
    }
}

async function traceBuilds(entryPoints, root) {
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
  return [entriesRes.metafile, seedsRes.metafile];
}

async function traceImports(entryPoints, root) {
  const out = new Set();
  for (const metafile of await traceBuilds(entryPoints, root)) collectMetafileInputs(metafile, out);
  return out;
}

/** Resolve `name` as npm would from the lockfile package at `from` (nested scopes first, then hoisted). */
function resolveLockPackage(packages, from, name) {
  let scope = from;
  for (;;) {
    const key = (scope ? scope + "/" : "") + "node_modules/" + name;
    if (packages[key]) return key;
    if (!scope) return null;
    const cut = scope.lastIndexOf("node_modules/");
    scope = cut <= 0 ? "" : scope.slice(0, cut - 1);
  }
}

/**
 * SHA-256 over the locked (key, version, integrity, resolved) of `rootPackages` and their transitive
 * `dependencies`/`optionalDependencies`. A missing required package is recorded, never skipped silently.
 */
export function fingerprintLockfile(lockDoc, rootPackages) {
  const packages = lockDoc?.packages ?? {};
  const entries = new Set(), visited = new Set();
  const visit = (from, name, optional) => {
    const key = resolveLockPackage(packages, from, name);
    if (!key) {
      if (!optional) entries.add(`missing:${from}>${name}`);
      return;
    }
    if (visited.has(key)) return;
    visited.add(key);
    const pkg = packages[key];
    entries.add([key, pkg.version ?? "", pkg.integrity ?? "", pkg.resolved ?? "", pkg.link ? "link" : ""].join("\t"));
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(key, dep, false);
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) visit(key, dep, true);
  };
  for (const name of [...new Set(rootPackages)].sort()) visit("", name, false);
  const h = createHash("sha256");
  for (const entry of [...entries].sort()) h.update(entry).update("\n");
  return h.digest("hex");
}

/** Sorted external npm packages the compiler, sim-seed bundle and seed script import, plus their runners. */
export async function compilerPackages(root = ROOT) {
  const out = new Set(TOOLCHAIN_PACKAGES);
  for (const metafile of await traceBuilds([...COMPILER_ENTRIES, SIM_SEED_SCRIPT], root))
    collectExternalPackages(metafile, out);
  return [...out].sort();
}

/** Lockfile fingerprint of the compiler's npm toolchain (unrelated dependency bumps leave it unchanged). */
export async function compilerToolchainFingerprint(root = ROOT) {
  const lockDoc = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
  return fingerprintLockfile(lockDoc, await compilerPackages(root));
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
