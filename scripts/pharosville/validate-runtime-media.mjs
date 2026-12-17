#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, normalize, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { HYBRID_TIERS } from "../../src/harbour/audio/engine/hybrid-loader.ts";
import { isCompleteGlb } from "../harbour/glb-json.mjs";

const repoRoot = process.cwd();
const publicRoot = resolve(repoRoot, "public");
const logosRoot = resolve(publicRoot, "logos");
const errors = [];
const referencedLogos = new Set();
const referencedHarbourMedia = new Set();
// Retired v2 runtime media: deleted from public/, never fetched by the v3 world. Source files may still
// mention these paths until the v2 runtime cleanup lands; they must neither require the file nor ship it.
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
  /\/chains\/[^"'`]+\.(?:jpe?g|png|svg|webp)/i,
  /\/logos\/cemetery\//,
  /\/pharosville\/assets\//,
  /\/sail-emblems\//,
  // the retired Garden Observatory world (deleted at the Harbour cutover)
  /\/pharosville\/(?:models|textures|stills)\//,
  /garden-reading-atlas/,
];

/** Below this a file cannot hold a header plus pixels, whatever the format. */
export const MIN_MEDIA_BYTES = 64;
/** The largest hand-authored logo in the inventory is 74 KB; past this an "SVG" is a bitmap. */
export const MAX_SVG_BYTES = 262_144;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);

/**
 * Structural sanity check for a media file: does the container agree with the
 * bytes actually on disk? This is not a decode, but it catches the corruption
 * that renders blank in the browser — truncation above all.
 */
export function findMediaFileProblems(mediaPath, bytes) {
  const extension = extname(mediaPath).toLowerCase();
  // The logo sync also plans its JSON URL manifest; it is not an image.
  if (extension === ".json") return [];
  if (bytes.length === 0) return ["file is empty"];
  if (extension === ".mp3") return findMp3Problems(bytes);
  if (bytes.length < MIN_MEDIA_BYTES) {
    return [`file is only ${bytes.length} bytes, too small to hold an image`];
  }
  const declared = DECLARED_FORMATS.get(extension);
  if (!declared) return [];

  // Dispatch on the container actually present, not the extension: a PNG named
  // .jpg still decodes in every browser. Swapping vector for raster does not.
  const actual = detectMediaFormat(bytes);
  if (!actual) {
    return ["is not a recognizable image: no PNG, JPEG, WebP, or SVG container found"];
  }
  if (actual === "mp3") return [`is MP3 audio behind a ${extension} image extension`];
  if ((actual === "svg") !== (declared === "svg")) {
    const label = actual === "svg" ? "an SVG" : `a ${actual.toUpperCase()}`;
    return [`is ${label} behind a ${extension} extension, so it is served with the wrong media type`];
  }

  switch (actual) {
    case "png":
      return findPngProblems(bytes);
    case "jpeg":
      return findJpegProblems(bytes);
    case "webp":
      return findWebpProblems(bytes);
    case "avif":
      return findAvifProblems(bytes);
    default:
      return findSvgProblems(bytes);
  }
}

const DECLARED_FORMATS = new Map([
  [".png", "png"],
  [".jpg", "jpeg"],
  [".jpeg", "jpeg"],
  [".webp", "webp"],
  [".avif", "avif"],
  [".svg", "svg"],
  [".mp3", "mp3"],
]);

const AVIF_BRANDS = new Set(["avif", "avis"]);

function isMpegLayer3Sync(bytes) {
  if (bytes.length < 3 || bytes[0] !== 0xff || (bytes[1] & 0xe0) !== 0xe0) return false;
  return (bytes[1] & 0x18) !== 0x08 && (bytes[1] & 0x06) === 0x02 && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c;
}

function detectMediaFormat(bytes) {
  if ((bytes.length >= 3 && bytes.toString("latin1", 0, 3) === "ID3") || isMpegLayer3Sync(bytes)) return "mp3";
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    return "webp";
  }
  if (bytes.length >= 12 && bytes.toString("latin1", 4, 8) === "ftyp") return "avif";
  if (/<svg[\s>]/i.test(bytes.toString("utf8", 0, 4096))) return "svg";
  return null;
}

/** Header and minimum size only. Decoding is left to the playback engine. */
export function findMp3Problems(bytes) {
  if (bytes.length < 128) return [`MP3 is only ${bytes.length} bytes, expected at least 128`];
  return detectMediaFormat(bytes) === "mp3" ? [] : ["MP3 is missing an ID3 header or MPEG frame sync"];
}

function findPngProblems(bytes) {
  let offset = 8;
  let sawIdat = false;
  let sawIend = false;

  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) {
      return [`PNG chunk header at byte ${offset} is truncated`];
    }
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (length > 0x7fffffff) {
      return [`PNG chunk ${type} declares an out-of-range length of ${length} bytes`];
    }
    const present = Math.max(0, bytes.length - offset - 12);
    if (length > present) {
      return [`PNG chunk ${type} declares ${length} bytes but only ${present} are present`];
    }

    if (offset === 8) {
      if (type !== "IHDR") return [`PNG starts with a ${type} chunk instead of IHDR`];
      const width = bytes.readUInt32BE(offset + 8);
      const height = bytes.readUInt32BE(offset + 12);
      if (width === 0 || height === 0) {
        return [`PNG declares zero dimensions (${width}x${height})`];
      }
    }
    if (type === "IDAT") sawIdat = true;
    offset += 12 + length;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }

  const problems = [];
  if (!sawIdat) problems.push("PNG carries no image data (no IDAT chunk)");
  if (!sawIend) problems.push("PNG is truncated: the stream never reaches IEND");
  return problems;
}

function findJpegProblems(bytes) {
  let offset = 2;
  let scanOffset = -1;
  let sawFrame = false;

  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      return [`JPEG segment at byte ${offset} is malformed: expected a marker`];
    }
    let markerOffset = offset;
    while (markerOffset + 1 < bytes.length && bytes[markerOffset + 1] === 0xff) markerOffset += 1;
    const marker = bytes[markerOffset + 1];
    offset = markerOffset;

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9) break;

    if (offset + 4 > bytes.length) {
      return [`JPEG segment 0x${marker.toString(16)} is truncated at byte ${offset}`];
    }
    const length = bytes.readUInt16BE(offset + 2);
    const present = bytes.length - offset - 2;
    if (length < 2) {
      return [`JPEG segment 0x${marker.toString(16)} declares an invalid length of ${length}`];
    }
    if (length > present) {
      return [
        `JPEG segment 0x${marker.toString(16)} declares ${length} bytes but only ${present} are present`,
      ];
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      if (width === 0 || height === 0) {
        return [`JPEG declares zero dimensions (${width}x${height})`];
      }
      sawFrame = true;
    }
    offset += 2 + length;
    if (marker === 0xda) {
      scanOffset = offset;
      break;
    }
  }

  const problems = [];
  if (!sawFrame) problems.push("JPEG carries no frame header (no SOFn segment)");
  if (scanOffset < 0) {
    problems.push("JPEG carries no scan data (no SOS segment)");
  } else if (bytes.lastIndexOf(JPEG_EOI) < scanOffset) {
    // 0xFFD9 cannot occur inside entropy-coded data, so its absence means truncation.
    problems.push("JPEG is truncated: the scan never reaches an EOI marker");
  }
  return problems;
}

function findWebpProblems(bytes) {
  const declared = bytes.readUInt32LE(4) + 8;
  if (declared > bytes.length) {
    return [`WebP RIFF header declares ${declared} bytes but the file is ${bytes.length}`];
  }

  let offset = 12;
  let sawImage = false;
  while (offset + 8 <= declared) {
    const fourcc = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const present = bytes.length - offset - 8;
    if (size > present) {
      return [`WebP chunk ${fourcc} declares ${size} bytes but only ${present} are present`];
    }
    if (fourcc === "VP8 " || fourcc === "VP8L" || fourcc === "VP8X") sawImage = true;
    offset += 8 + size + (size % 2);
  }

  return sawImage ? [] : ["WebP carries no image chunk (VP8, VP8L, or VP8X)"];
}

/**
 * Structural check of the ISO-BMFF container of an AVIF image: the leading ftyp box must declare an
 * AVIF (or HEIF-compatible) brand and every top-level box must fit inside the file, with media data present.
 */
function findAvifProblems(bytes) {
  if (bytes.length < 16) return ["AVIF header is truncated: missing complete ftyp box"];
  if (bytes.toString("latin1", 4, 8) !== "ftyp") return ["AVIF does not start with an ftyp box"];
  const ftypSize = bytes.readUInt32BE(0);
  if (ftypSize < 16 || (ftypSize - 16) % 4 !== 0 || ftypSize > bytes.length) {
    return [`AVIF ftyp box declares ${ftypSize} bytes but the file is ${bytes.length}`];
  }
  const brands = [bytes.toString("latin1", 8, 12)];
  for (let offset = 16; offset + 4 <= ftypSize; offset += 4) {
    brands.push(bytes.toString("latin1", offset, offset + 4));
  }
  if (!brands.some((brand) => AVIF_BRANDS.has(brand))) {
    return [`AVIF ftyp box has no AVIF brand (expected avif or avis; found ${brands.join(", ")})`];
  }

  let offset = 0;
  let sawMediaData = false;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return [`AVIF box header at byte ${offset} is truncated`];
    let size = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > bytes.length) return [`AVIF ${type} box extended size at byte ${offset} is truncated`];
      const high = bytes.readUInt32BE(offset + 8);
      const low = bytes.readUInt32BE(offset + 12);
      size = high * 2 ** 32 + low;
      header = 16;
    } else if (size === 0) {
      size = bytes.length - offset;
    }
    if (size < header) return [`AVIF ${type} box at byte ${offset} declares an invalid size of ${bytes.readUInt32BE(offset)}`];
    if (offset + size > bytes.length) {
      return [`AVIF ${type} box at byte ${offset} declares ${size} bytes but only ${bytes.length - offset} are present`];
    }
    if (type === "mdat" && size > header) sawMediaData = true;
    offset += size;
  }
  return sawMediaData ? [] : ["AVIF carries no media data box (no mdat)"];
}

const SVG_ROOT_PATTERN = /<svg\b[^>]*>/i;
const EMBEDDED_RASTER_PATTERN = /data:image\/(?:png|jpe?g|gif|webp|bmp|tiff);base64,\s*([A-Za-z0-9+/=\s]+)/gi;

function findSvgProblems(bytes) {
  const text = bytes.toString("utf8");

  let rasterBytes = 0;
  for (const match of text.matchAll(EMBEDDED_RASTER_PATTERN)) rasterBytes += match[1].length;
  if (rasterBytes * 2 > text.length) {
    const share = Math.round((rasterBytes / text.length) * 100);
    return [`is a bitmap wearing an .svg extension: ${share}% of the file is base64 raster data`];
  }
  if (bytes.length > MAX_SVG_BYTES) {
    return [
      `SVG is ${Math.round(bytes.length / 1024)} KB, far past the ${Math.round(MAX_SVG_BYTES / 1024)} KB ceiling for vector art`,
    ];
  }

  const root = SVG_ROOT_PATTERN.exec(text);
  if (!root) return ["is not an SVG: no <svg> root element"];
  const rootTag = root[0];

  const problems = [];
  if (!rootTag.endsWith("/>") && !/<\/svg\s*>\s*$/i.test(text)) {
    problems.push("SVG is truncated: no closing </svg> tag");
  }
  const hasViewBox = /\bviewBox\s*=\s*["'][^"']*\d/i.test(rootTag);
  const hasSize = /\bwidth\s*=\s*["'][^"']*\d/i.test(rootTag) && /\bheight\s*=\s*["'][^"']*\d/i.test(rootTag);
  if (!hasViewBox && !hasSize) {
    problems.push("SVG has neither a viewBox nor an intrinsic width/height, so it has no size to render at");
  }
  return problems;
}

function main() {
  validateStablecoinLogos();
  validateHarbourMedia();
  validateNoRetiredRuntimeReferences();

  if (errors.length > 0) {
    console.error("PharosVille runtime media validation failed:");
    for (const error of errors) console.error(`- ${error}`);
    process.exit(1);
  }

  console.log(
    `PharosVille runtime media validation passed for ${referencedLogos.size} logos and ${referencedHarbourMedia.size} Harbour media files.`,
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

  // Original logo bytes remain registered build sources. The runtime map may
  // name an additional exact, smaller WebP, but never an unregistered source.
  const runtimeMapPath = resolve(logosRoot, "lossless.json");
  const runtimeMap = JSON.parse(readFileSync(runtimeMapPath, "utf8"));
  if (!runtimeMap || typeof runtimeMap !== "object" || Array.isArray(runtimeMap)) {
    errors.push("public/logos/lossless.json must be an object.");
  } else {
    for (const [source, target] of Object.entries(runtimeMap)) {
      if (!source.startsWith("/logos/") || !referencedLogos.has(source.slice("/logos/".length))) {
        errors.push(`lossless.json source is not registered in data/logos.json: ${source}`);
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
      errors.push(`Top-level stablecoin logo is not referenced by data/logos.json: ${fileName}`);
    }
  }
}

/**
 * Every same-origin `/harbour/...` asset the runtime, the layout and the first-paint shell name must
 * exist; images must also be structurally decodable, and GLBs must carry a glTF 2 binary header.
 */
function validateHarbourMedia() {
  const sources = [
    ...productionSourceFiles().filter((file) => file.startsWith("src/")),
    "src/harbour/data/layout.json",
    "index.html",
  ];
  for (const sourcePath of sources) {
    const source = readFileSync(resolve(repoRoot, sourcePath), "utf8");
    for (const match of source.matchAll(/(?<![\w.])\/harbour\/[A-Za-z0-9._/-]+\.(?:glb|png|jpe?g|webp|avif|json|mp3)\b/g)) {
      const mediaPath = match[0];
      if (referencedHarbourMedia.has(mediaPath)) continue;
      if (RETIRED_HARBOUR_MEDIA.has(mediaPath)) {
        errors.push(`${sourcePath} references retired v2 runtime media: ${mediaPath}`);
        continue;
      }
      if (extname(mediaPath) === ".glb" || extname(mediaPath) === ".json") {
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
      kind: ["nature", "piano", "flute", "koto", "bell"].includes(entry.kind),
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

function validateNoRetiredRuntimeReferences() {
  for (const sourcePath of productionSourceFiles()) {
    const source = readFileSync(resolve(repoRoot, sourcePath), "utf8");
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

function productionSourceFiles() {
  return execFileSync("git", ["ls-files", "src"], { cwd: repoRoot, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((file) => /\.(?:ts|tsx)$/.test(file))
    .filter((file) => !/(?:^|\/)(?:__fixtures__|__tests__|tests?)\//.test(file))
    .filter((file) => !/\.test\.(?:ts|tsx)$/.test(file))
    .filter((file) => existsSync(resolve(repoRoot, file)))
    .map((file) => relative(repoRoot, resolve(repoRoot, file)).split(sep).join("/"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
