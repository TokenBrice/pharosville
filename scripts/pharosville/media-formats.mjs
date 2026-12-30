/** Structural validators for media containers: pure functions over bytes, with no repository or package imports. */
import { extname } from "node:path";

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

/** Container each file extension promises. */
export const DECLARED_FORMATS = new Map([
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
      if (length !== 13) return [`PNG IHDR declares ${length} bytes instead of 13`];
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
    if (marker === undefined) return [`JPEG ends in fill bytes at byte ${offset}, before any marker`];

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
      if (length < 7) return [`JPEG frame header 0x${marker.toString(16)} is only ${length} bytes, too short to hold dimensions`];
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

/** Checks whether `text` ends with a closing `</svg>` tag outside XML comments. */
function endsWithSvgClose(text) {
  let lastNonComment = "";
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("<!--", i);
    if (start < 0) {
      const tail = text.slice(i).trimEnd();
      if (tail) lastNonComment = tail;
      break;
    }
    const before = text.slice(i, start).trimEnd();
    if (before) lastNonComment = before;
    const end = text.indexOf("-->", start + 4);
    if (end < 0) return false;
    i = end + 3;
  }
  return /<\/svg\s*>$/i.test(lastNonComment);
}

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
  // Comments may legally follow the root element.
  if (!rootTag.endsWith("/>") && !endsWithSvgClose(text)) {
    problems.push("SVG is truncated: no closing </svg> tag");
  }
  const hasViewBox = /\bviewBox\s*=\s*["'][^"']*\d/i.test(rootTag);
  const hasSize = /\bwidth\s*=\s*["'][^"']*\d/i.test(rootTag) && /\bheight\s*=\s*["'][^"']*\d/i.test(rootTag);
  if (!hasViewBox && !hasSize) {
    problems.push("SVG has neither a viewBox nor an intrinsic width/height, so it has no size to render at");
  }
  return problems;
}
