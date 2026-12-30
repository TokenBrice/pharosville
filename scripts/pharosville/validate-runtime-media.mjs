#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, normalize, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { HYBRID_KINDS, HYBRID_TIERS } from "../../src/harbour/audio/engine/hybrid-loader.ts";
import { isCompleteGlb } from "../harbour/glb-json.mjs";
import { blankImageProblem } from "../harbour/sync-logos.mjs";
import { DECLARED_FORMATS, findMediaFileProblems } from "./media-formats.mjs";

const repoRoot = process.cwd();
const publicRoot = resolve(repoRoot, "public");
const logosRoot = resolve(publicRoot, "logos");
const errors = [];
const referencedLogos = new Set();
const referencedHarbourMedia = new Set();
const CEMETERY_REGISTER = "src/harbour/model/cemetery-logos.json";
// Retired v2 runtime media: deleted from public/, never fetched by the v3 world. No source may name these
// paths and none of the files may ship.
const RETIRED_HARBOUR_MEDIA = new Set([
  "/harbour/island.glb",
  "/harbour/island.glb.gz",
  "/harbour/terrain-splat.webp",
  "/harbour/terrain-topo.webp",
  "/harbour/groundcover.bin",
  "/harbour/flora/vegetation-instances.bin",
  "/harbour/walkways.json",
  "/harbour/light-pools.json",
  "/harbour/kit/life_beasts.glb",
  "/harbour/kit/life_beasts.glb.gz",
  "/harbour/emblems.png",
  "/harbour/chart-lettering.png",
]);
const retiredPatterns = [
  /\/pharosville\/assets\//,
  /\/sail-emblems\//,
  // the retired Garden Observatory world (deleted at the Harbour cutover)
  /\/pharosville\/(?:models|textures|stills)\//,
  /garden-reading-atlas/,
];

async function main() {
  const production = productionSources();
  validateStablecoinLogos();
  const markCount = validateCemeteryLogos() + validateChainMarks(production);
  await validateVisibleGraveMarks();
  validateHarbourMedia(production);
  validateNoRetiredRuntimeReferences(production);

  if (errors.length > 0) {
    console.error("PharosVille runtime media validation failed:");
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }

  console.log(
    `PharosVille runtime media validation passed for ${referencedLogos.size} logos, ${markCount} chain and cemetery marks and ${referencedHarbourMedia.size} Harbour media files.`,
  );
}

function validateStablecoinLogos() {
  const logosPath = resolve(repoRoot, "data/logos.json");
  const logos = JSON.parse(readFileSync(logosPath, "utf8"));
  if (!logos || typeof logos !== "object" || Array.isArray(logos)) {
    errors.push("data/logos.json must be an object.");
    return;
  }

  for (const [id, mediaPath] of Object.entries(logos)) {
    if (typeof mediaPath !== "string") {
      errors.push(`data/logos.json ${id} must reference a string path.`);
      continue;
    }
    if (!mediaPath.startsWith("/logos/") || mediaPath.startsWith("/logos/cemetery/")) {
      errors.push(`data/logos.json ${id} must reference a top-level same-origin logo: ${mediaPath}`);
      continue;
    }
    const extension = extname(mediaPath).toLowerCase();
    if (!DECLARED_FORMATS.has(extension) || extension === ".mp3") {
      errors.push(`data/logos.json ${id} must reference an image: ${mediaPath}`);
      continue;
    }
    if (!validatePublicPath(mediaPath, `data/logos.json ${id}`)) continue;
    referencedLogos.add(mediaPath.slice("/logos/".length));
  }

  // A grave may share a top-level logo, which then needs no entry of its own in the logo book.
  for (const path of cemeteryLogoPaths()) {
    if (path.startsWith("/logos/") && !path.startsWith("/logos/cemetery/")) referencedLogos.add(path.slice("/logos/".length));
  }

  // Original logo bytes remain registered build sources. The runtime map may
  // name an additional exact, smaller WebP, but never an unregistered source.
  const runtimeMapPath = resolve(logosRoot, "lossless.json");
  const runtimeMap = JSON.parse(readFileSync(runtimeMapPath, "utf8"));
  if (!runtimeMap || typeof runtimeMap !== "object" || Array.isArray(runtimeMap)) {
    errors.push("public/logos/lossless.json must be an object.");
  } else {
    for (const [source, target] of Object.entries(runtimeMap)) {
      if (!source.startsWith("/logos/") || !referencedLogos.has(source.slice("/logos/".length))) {
        errors.push(`lossless.json source is not registered in data/logos.json or ${CEMETERY_REGISTER}: ${source}`);
        continue;
      }
      if (typeof target !== "string" || target !== `${source}.lossless.webp`) {
        errors.push(`lossless.json must reference a top-level WebP: ${String(target)}`);
        continue;
      }
      if (validatePublicPath(target, `lossless.json ${source}`)) {
        referencedLogos.add(target.slice("/logos/".length));
        if (readFileSync(join(publicRoot, target.slice(1))).length >= readFileSync(join(publicRoot, source.slice(1))).length) errors.push(`lossless.json alternate is not smaller: ${target}`);
      }
    }
  }

  for (const fileName of readdirSync(logosRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)) {
    if (fileName === "lossless.json") continue;
    if (!referencedLogos.has(fileName)) {
      errors.push(`Top-level stablecoin logo is not referenced by data/logos.json or ${CEMETERY_REGISTER}: ${fileName}`);
    }
  }
}

function cemeteryLogoPaths() {
  return new Set(Object.values(JSON.parse(readFileSync(resolve(repoRoot, CEMETERY_REGISTER), "utf8"))));
}

/**
 * Each registered mark must render. Marks of the cemetery's own live in logos/cemetery/ and need a grave each; one that
 * matches a top-level logo is registered there instead of shipping twice.
 */
function validateCemeteryLogos() {
  const paths = cemeteryLogoPaths();
  for (const path of paths) validatePublicPath(path, CEMETERY_REGISTER);
  const files = readdirSync(join(logosRoot, "cemetery"));
  for (const file of files) {
    if (!paths.has(`/logos/cemetery/${file}`)) errors.push(`Cemetery logo is not referenced by ${CEMETERY_REGISTER}: ${file}`);
  }
  return files.length;
}

/** A blank mark loads without an error, so its grave would show nothing at all. Only a checkout without sharp skips this, never CI. */
async function validateVisibleGraveMarks() {
  try {
    import.meta.resolve("sharp");
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND" || process.env.CI) throw error;
    console.log("NOTICE grave marks were not decoded: sharp is not installed (npm ci)");
    return;
  }
  for (const path of cemeteryLogoPaths()) {
    const file = join(publicRoot, path.slice(1));
    if (path.includes("..") || !existsSync(file)) continue; // reported by validateCemeteryLogos
    const problem = await blankImageProblem(readFileSync(file));
    if (problem) errors.push(`${CEMETERY_REGISTER} file shows nothing: ${path} ${problem}`);
  }
}

/** Chain marks are addressed as `/chains/<slug>.svg`; every shipped one must render, and every literal path must exist. */
function validateChainMarks(production) {
  const files = readdirSync(join(publicRoot, "chains"));
  for (const file of files) {
    if (extname(file) === ".svg") validatePublicPath(`/chains/${file}`, "public/chains");
    else errors.push(`Unexpected file in public/chains: ${file}`);
  }
  for (const [sourcePath, source] of production) {
    for (const [path] of source.matchAll(/(?<![\w.])\/chains\/[A-Za-z0-9._-]+\.(?:jpe?g|png|svg|webp)\b/g)) {
      validatePublicFileExists(path, sourcePath);
    }
  }
  return files.length;
}

/**
 * Every same-origin `/harbour/...` asset the runtime, the layout and the first-paint shell name must
 * exist; images must also be structurally decodable, and GLBs must carry a glTF 2 binary header.
 */
function validateHarbourMedia(production) {
  const data = ["src/harbour/data/layout.json", "index.html"]
    .map((path) => [path, readFileSync(resolve(repoRoot, path), "utf8")]);
  for (const [sourcePath, source] of [...production, ...data]) {
    for (const match of source.matchAll(/(?<![\w.])\/harbour\/[A-Za-z0-9._/-]+\.(?:glb|png|jpe?g|webp|avif|json|mp3|bin|bvh)\b/g)) {
      const mediaPath = match[0];
      if (referencedHarbourMedia.has(mediaPath)) continue;
      if (RETIRED_HARBOUR_MEDIA.has(mediaPath)) {
        errors.push(`${sourcePath} references retired v2 runtime media: ${mediaPath}`);
        continue;
      }
      if ([".glb", ".json", ".bin", ".bvh"].includes(extname(mediaPath))) {
        if (!validatePublicFileExists(mediaPath, sourcePath)) continue;
        referencedHarbourMedia.add(mediaPath);
        if (extname(mediaPath) === ".glb") {
          validateGlbHeader(mediaPath, sourcePath);
        }
        continue;
      }
      if (validatePublicPath(mediaPath, sourcePath)) referencedHarbourMedia.add(mediaPath);
    }
  }
  for (const required of ["/harbour/lighthouse.glb", "/harbour/kit/manifest.json"]) {
    if (!referencedHarbourMedia.has(required) && validatePublicFileExists(required, "Harbour runtime")) referencedHarbourMedia.add(required);
  }
  validateManifestGlbs();
  validateAudioManifest();
  // Authoring/development inventory: production transports are generated and roundtrip-checked by
  // build-asset-registry.mjs; verify-asset-registry.mjs additionally checks the built representation.
  if (existsSync(join(publicRoot, "harbour/sea-sdf.png"))) errors.push("public/harbour/sea-sdf.png would deploy unused: it belongs in assets/harbour/");
  for (const retired of RETIRED_HARBOUR_MEDIA) {
    if (existsSync(join(publicRoot, retired.slice(1)))) {
      errors.push(`Retired runtime media must not ship in public/: ${retired}`);
    }
  }
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const inventory = walk(join(publicRoot, "harbour"));
  // Unbuilt development fetches each GLB's gzip sibling.
  for (const glb of inventory.filter((f) => f.endsWith(".glb"))) {
    const gz = `${glb}.gz`, name = relative(publicRoot, gz);
    if (!existsSync(gz)) { errors.push(`${name} is missing: run npm run harbour:compress`); continue; }
    if (!gunzipSync(readFileSync(gz)).equals(readFileSync(glb))) errors.push(`${name} is stale: run npm run harbour:compress`);
  }
}

function validateGlbHeader(mediaPath, sourcePath) {
  const bytes = readFileSync(join(publicRoot, mediaPath.slice(1)));
  if (!isCompleteGlb(bytes)) {
    errors.push(`${sourcePath} file cannot render: ${mediaPath} is not a complete glTF 2 binary`);
  }
}

/** Every GLB named by the kit and civic manifests must exist on disk and carry a complete glTF 2 header. */
function validateManifestGlbs() {
  const manifests = [
    {
      path: "public/harbour/kit/manifest.json",
      files: (manifest) => [
        ...(manifest.hulls ?? []).flatMap((hull) => [hull.file, hull.lod]),
        ...(manifest.lods ?? []).map((lod) => lod.file),
        ...(manifest.props ?? []).map((prop) => prop.file),
        ...(manifest.wreck_kit?.items ?? []).map((item) => item.file),
      ],
    },
    {
      path: "public/harbour/civic/manifest.json",
      files: (manifest) => Object.values(manifest.kinds ?? {}).map((kind) => kind.file),
    },
  ];
  for (const { path, files } of manifests) {
    const fullPath = resolve(repoRoot, path);
    if (!existsSync(fullPath)) {
      errors.push(`${path} is missing`);
      continue;
    }
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(fullPath, "utf8"));
    } catch (error) {
      errors.push(`${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const base = path.replace(/\/[^/]+$/, "").replace(/^public/, "");
    for (const file of files(manifest)) {
      if (typeof file !== "string" || file.length === 0) {
        errors.push(`${path} has a GLB entry without a file name`);
        continue;
      }
      const mediaPath = `${base}/${file}`;
      if (RETIRED_HARBOUR_MEDIA.has(mediaPath)) {
        errors.push(`${path} references retired v2 runtime media: ${mediaPath}`);
        continue;
      }
      const onDisk = join(publicRoot, mediaPath.slice(1));
      if (!existsSync(onDisk)) {
        errors.push(`${path} references missing GLB: ${mediaPath}`);
        continue;
      }
      validateGlbHeader(mediaPath, path);
    }
  }
}

/** The manifest is the complete inventory of optional, same-origin post-click audio. */
function validateAudioManifest() {
  const dir = join(publicRoot, "harbour/audio");
  const manifestPath = "/harbour/audio/manifest.json";
  if (!validatePublicFileExists(manifestPath, "Harbour audio")) return;
  referencedHarbourMedia.add(manifestPath);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  } catch (error) {
    errors.push(`${manifestPath} is not valid JSON: ${error.message}`);
    return;
  }
  if (manifest?.version !== 1 || manifest.license !== "CC0-1.0" || !Array.isArray(manifest.entries) || !manifest.entries.length) {
    errors.push(`${manifestPath} requires version 1, license CC0-1.0 and a non-empty entries array`);
    return;
  }

  const doc = "docs/pharosville/AUDIO_PROVENANCE.md";
  const provenance = existsSync(doc) ? readFileSync(doc, "utf8") : "";
  if (!provenance.includes(manifest.license)) errors.push(`${doc} must document CC0-1.0`);
  const files = new Set();
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (file.isFile() && file.name === "manifest.json") continue;
    if (file.isFile() && file.name.endsWith(".mp3")) files.add(`/harbour/audio/${file.name}`);
    else errors.push(`Unexpected file or directory in public/harbour/audio: ${file.name}`);
  }

  const ids = new Set();
  const paths = new Set();
  let totalBytes = 0;
  for (const [index, entry] of manifest.entries.entries()) {
    const label = `${manifestPath} entries[${index}]`;
    if (typeof entry?.id !== "string" || !entry.id.trim() || ids.has(entry.id)) {
      errors.push(`${label} needs a unique non-empty id`);
      continue;
    }
    ids.add(entry.id);
    if (!provenance.includes(`\`${entry.id}\``)) errors.push(`${doc} is missing ${entry.id}`);
    const checks = {
      kind: HYBRID_KINDS.includes(entry.kind),
      tier: HYBRID_TIERS.includes(entry.tier),
      sampleRate: [16000, 22050, 24000, 44100, 48000].includes(entry.sampleRate),
      channels: entry.channels === 1 || entry.channels === 2,
      delaySamples: Number.isInteger(entry.delaySamples) && entry.delaySamples >= 0,
      durationSec: Number.isFinite(entry.durationSec) && entry.durationSec > 0,
      trimDb: Number.isFinite(entry.trimDb),
      bytes: Number.isInteger(entry.bytes) && entry.bytes > 0,
      sha256: typeof entry.sha256 === "string" && /^[a-f0-9]{64}$/.test(entry.sha256),
    };
    for (const [field, valid] of Object.entries(checks)) {
      if (!valid) errors.push(`${label} (${entry.id}) has invalid ${field}`);
    }
    const path = entry.path;
    if (typeof path !== "string" || !/^\/harbour\/audio\/[a-z0-9-]+\.mp3$/.test(path)) {
      errors.push(`${label} (${entry.id}) needs a same-origin /harbour/audio/ MP3 path`);
      continue;
    }
    if (!files.has(path)) {
      errors.push(`${label} references missing MP3: ${path}`);
      continue;
    }
    const data = readFileSync(join(publicRoot, path.slice(1)));
    if (!paths.has(path)) totalBytes += data.length;
    paths.add(path);
    referencedHarbourMedia.add(path);
    if (data.length !== entry.bytes) errors.push(`${path} has ${data.length} bytes, expected ${entry.bytes}`);
    if (createHash("sha256").update(data).digest("hex") !== entry.sha256) errors.push(`${path} SHA-256 mismatch`);
    for (const problem of findMediaFileProblems(path, data)) errors.push(`${path} ${problem}`);
  }
  for (const path of files) {
    if (!paths.has(path)) errors.push(`Orphan MP3 missing from ${manifestPath}: ${path}`);
  }
  if (totalBytes > 2 * 1024 * 1024) errors.push(`Harbour MP3s exceed 2 MiB (${totalBytes} bytes)`);
}

function validatePublicFileExists(mediaPath, source) {
  const relativePath = mediaPath.slice(1);
  if (relativePath.includes("..") || !existsSync(join(publicRoot, relativePath))) {
    errors.push(`${source} file is missing: ${mediaPath}`);
    return false;
  }
  return true;
}

function validateNoRetiredRuntimeReferences(production) {
  for (const [sourcePath, source] of production) {
    for (const pattern of retiredPatterns) {
      if (pattern.test(source)) {
        errors.push(`${sourcePath} still references retired runtime media matching ${pattern}`);
      }
    }
  }
}

function validatePublicPath(mediaPath, source) {
  if (mediaPath.includes("://") || mediaPath.startsWith("//")) {
    errors.push(`${source} must use a same-origin public path: ${mediaPath}`);
    return false;
  }
  const relativePath = mediaPath.slice(1);
  if (!relativePath || relativePath.includes("..") || normalize(relativePath).startsWith("..")) {
    errors.push(`${source} uses an invalid public path: ${mediaPath}`);
    return false;
  }
  const filePath = join(publicRoot, relativePath);
  if (!existsSync(filePath)) {
    errors.push(`${source} file is missing: ${mediaPath}`);
    return false;
  }
  // The file is referenced correctly even when its bytes are broken, so the
  // caller still counts it; a decode problem fails the run on its own.
  for (const problem of findMediaFileProblems(mediaPath, readFileSync(filePath))) {
    errors.push(`${source} file cannot render: ${mediaPath} ${problem}`);
  }
  return true;
}

/** `[path, text]` of every tracked production source, read once for all the reference scans. */
function productionSources() {
  return execFileSync("git", ["ls-files", "src"], { cwd: repoRoot, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((file) => /\.(?:ts|tsx)$/.test(file))
    .filter((file) => !/(?:^|\/)(?:__fixtures__|__tests__|tests?)\//.test(file))
    .filter((file) => !/\.test\.(?:ts|tsx)$/.test(file))
    .filter((file) => existsSync(resolve(repoRoot, file)))
    .map((file) => [file, readFileSync(resolve(repoRoot, file), "utf8")]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
