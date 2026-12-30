/**
 * SAIL LOGOS (P7 d, unified into `npm run sync:pharos-watch`): the pharos-watch logo book → public/logos + data/logos.json.
 * A library step of scripts/harbour/sync-pharos-watch.mjs; it plans every change in memory and writes nothing itself.
 *
 * READ-ONLY on the source checkout: data/logos.json (slug ids), public/logos/* (top level and cemetery/) and the
 * cemetery; the registry and the legacy llama → slug redirects come in from sync-source.mjs.
 *   1. every slug in the source logos.json is mirrored (its path, and its bytes when they differ); an id whose path moved
 *      (a .svg the source re-issued as .png) carries every other entry that shared the old file along with it;
 *   2. every other entry here (DefiLlama-only llama ids, retired slugs) keeps its path and refreshes its bytes from the
 *      same-named source file (top level, or the cemetery for a `<id>-<file>` copy);
 *   3. payload coins with no logo yet resolve through the matching chain below (own entry → source logos.json → source
 *      `<id>-*` file → registry llama id → redirect slug → the same coin by symbol + name in the registry, then the
 *      cemetery → identity/name match). A coin with none of these has no logo on pharos.watch either (the sail keeps
 *      its monogram).
 * An .svg that is mostly an embedded bitmap, or past the media validator's vector ceiling, is rasterised to a 256 px
 * .png (sharp, pinned by the lockfile, so CI and local runs agree); the source .svg hash is kept in the sync stamp so it
 * is only re-rasterised when the source changes. Files this run leaves unreferenced are deleted; a top-level logo that
 * a grave shares (src/harbour/model/cemetery-logos.json) counts as referenced.
 * Every path read, written or deleted here is contained: the source book, the cemetery register and lossless.json are data.
 * Runtime-only lossless WebP alternates and logos/lossless.json are regenerated alongside the originals;
 * originals stay the emblem/brand-colour build sources, and only smaller, exact RGBA alternates are selected.
 * A mark a grave shares is only ever replaced by an image with something to see: a blank or undecodable one is refused,
 * because the cemetery shows whatever loads (it falls back to initials only on a load error).
 */
import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { findMediaFileProblems, MAX_SVG_BYTES } from "../pharosville/media-formats.mjs";

const IMAGE = /\.(png|jpe?g|svg|webp)$/i;
const exists = (p) => stat(p).then(() => true, () => false);
const readJson = async (p) => JSON.parse(await readFile(p, "utf8"));
const readOrNull = (p) => readFile(p).catch(() => null);
export const sha12 = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 12);
const LOSSLESS_MAP = "/logos/lossless.json";
const LOSSLESS_SUFFIX = ".lossless.webp";
/** Workers for the lossless pass; sharp threads each decode itself. */
const LOSSLESS_WORKERS = 4;

/** The absolute path of root-relative `rel` inside `baseDir`, or null when it is not a plain path strictly inside it. */
export function safeSubpath(baseDir, rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\0") || rel.split(/[\\/]/).includes("..")) return null;
  const base = resolve(baseDir), file = resolve(base, `./${rel}`);
  return file.startsWith(base + sep) ? file : null;
}
const topLevel = (p) => typeof p === "string" && /^\/logos\/[^/\\]+$/.test(p) && IMAGE.test(p) && !p.includes("\0");
/** Where a sync may write or delete `p`: a top-level image in public/logos (or the lossless map); null for anything else. */
export function logoTarget(root, p) {
  return topLevel(p) || p === LOSSLESS_MAP ? safeSubpath(join(root, "public"), p) : null;
}
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** An .svg the runtime-media validator would reject as vector art: mostly base64 raster, or past the size ceiling. */
function needsRaster(path, buf) {
  if (!path.toLowerCase().endsWith(".svg")) return false;
  if (buf.length > MAX_SVG_BYTES) return true;
  const text = buf.toString("utf8");
  let raster = 0;
  for (const m of text.matchAll(/data:image\/[a-z]+;base64,\s*([A-Za-z0-9+/=\s]+)/gi)) raster += m[1].length;
  return raster * 2 > text.length;
}

async function rasterise(buf) {
  const { default: sharp } = await import("sharp");
  return sharp(buf, { density: 300 }).resize({ width: 256 }).png({ compressionLevel: 9 }).toBuffer();
}

/** Why `bytes` would show nothing, or null once they decode to at least one pixel with positive alpha. */
export async function blankImageProblem(bytes) {
  const { default: sharp } = await import("sharp");
  try {
    const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let i = info.channels - 1; i < data.length; i += info.channels) if (data[i] > 0) return null;
    return "has no visible pixels";
  } catch (err) {
    return `cannot be decoded (${String(err?.message ?? err).split("\n")[0].slice(0, 120)})`;
  }
}

/** Whether `candidate` is a smaller, valid WebP that decodes to exactly the RGBA of `bytes`. */
async function isExactAlternate(path, bytes, candidate) {
  if (candidate.length >= bytes.length || findMediaFileProblems(path, candidate).length) return false;
  const { default: sharp } = await import("sharp");
  const [before, after] = await Promise.all([bytes, candidate].map((b) => sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  return before.info.width === after.info.width && before.info.height === after.info.height
    && before.info.channels === after.info.channels && before.data.equals(after.data);
}

/**
 * Runtime-only alternate; originals remain the emblem builder's source book.
 * Compare the complete decoded RGBA buffer (including alpha and hidden RGB),
 * preserve colour/orientation metadata, and keep the source unless WebP wins.
 */
export async function losslessLogo(logoPath, bytes) {
  if (!/\.(?:png|jpe?g|webp)$/i.test(logoPath)) return null;
  const { default: sharp } = await import("sharp");
  const metadata = await sharp(bytes).metadata();
  if ((metadata.pages ?? 1) > 1) return null;
  const candidate = await sharp(bytes).keepMetadata().webp({ lossless: true, exact: true, effort: 6 }).toBuffer();
  const path = `${logoPath}${LOSSLESS_SUFFIX}`;
  return await isExactAlternate(path, bytes, candidate) ? { path, bytes: candidate } : null;
}

/**
 * @param {{ root: string, source: string, registry: Array<Record<string, any>>, redirects: Record<string, string>, payloadCoins: Array<{id: string, symbol?: string, name?: string, geckoId?: string}> | null, rasterHashes: Record<string, string> }} o
 * @returns {Promise<{ before: Record<string, string>, logos: Record<string, string>, writes: Map<string, Buffer>, deletes: string[], rasterHashes: Record<string, string>, missingInSource: string[], rejected: string[], payloadMissing: string[], payloadCovered: string }>}
 */
export async function planLogos({ root, source, registry, redirects, payloadCoins, rasterHashes }) {
  const own = await readJson(join(root, "data/logos.json"));
  const src = await readJson(join(source, "data/logos.json"));
  const srcFiles = (await readdir(join(source, "public/logos"), { withFileTypes: true }))
    .filter((e) => e.isFile() && IMAGE.test(e.name)).map((e) => e.name).sort();
  const deadRaw = await readJson(join(source, "shared/data/dead-stablecoins.json")).catch(() => []);
  const deadRows = (Array.isArray(deadRaw) ? deadRaw : []).filter((r) => r && typeof r.logo === "string");

  const graveMarks = new Set(Object.values(await readJson(join(root, "src/harbour/model/cemetery-logos.json"))).filter(topLevel));

  const merged = { ...own };
  const writes = new Map();
  const raster = { ...rasterHashes };
  const missingInSource = [];
  const rejected = [];
  const srcRoot = join(source, "public");
  const srcPublic = (p) => safeSubpath(srcRoot, p);
  const ownPublic = (p) => join(root, "public", p);

  /** Whether new `bytes` for `target`, taken from the source's `logoPath`, would blank a grave; records the refusal. */
  async function blanksGrave(target, bytes, logoPath) {
    const problem = graveMarks.has(target) ? await blankImageProblem(bytes) : null;
    if (problem) rejected.push(`${logoPath}: ${problem}, and a grave shares ${target}`);
    return problem !== null;
  }

  /**
   * Materialise a source file as the local logo `logoPath`; returns the local path (`.png` when rasterised), or null.
   * A source file the media validator rejects (truncated, mislabelled) is refused, so the entry keeps what it had; so is
   * a blank or undecodable replacement for a mark a grave shares.
   */
  async function take(fromAbs, logoPath) {
    if (!fromAbs) return null;
    // a symlink in the source checkout must not lead out of its public/ either
    const [real, base] = await Promise.all([fromAbs, srcRoot].map((p) => realpath(p).catch(() => null)));
    if (!real || !real.startsWith(base + sep)) {
      if (real) rejected.push(`${logoPath}: source file resolves outside public/`);
      return null;
    }
    const buf = await readOrNull(real);
    if (!buf) return null;
    const broken = needsRaster(logoPath, buf) ? [] : findMediaFileProblems(logoPath, buf);
    if (broken.length) { rejected.push(`${logoPath}: ${broken[0]}`); return null; }
    if (needsRaster(logoPath, buf)) {
      const png = logoPath.replace(/\.svg$/i, ".png");
      const h = sha12(buf);
      const cur = writes.get(png) ?? await readOrNull(ownPublic(png));
      // only a recorded hash proves the .png on disk came from this .svg; otherwise render it and compare
      if (!cur || raster[png] !== h) {
        let rendered;
        try { rendered = await rasterise(buf); } catch (err) {
          rejected.push(`${logoPath}: cannot be rasterised (${String(err?.message ?? err).split("\n")[0].slice(0, 120)})`);
          return null;
        }
        if (!cur?.equals(rendered)) {
          if (await blanksGrave(png, rendered, logoPath)) return null;
          writes.set(png, rendered);
        }
      }
      raster[png] = h;
      return png;
    }
    const cur = writes.get(logoPath) ?? await readOrNull(ownPublic(logoPath));
    if (!cur?.equals(buf)) {
      if (await blanksGrave(logoPath, buf, logoPath)) return null;
      writes.set(logoPath, buf);
    }
    delete raster[logoPath]; // a source image of its own, no longer (or never) rasterised from an .svg
    return logoPath;
  }

  // 1. the source's own book, slug by slug
  const remap = new Map();
  for (const id of Object.keys(src).sort()) {
    const p = src[id];
    if (!topLevel(p)) continue;
    const local = await take(srcPublic(p), p);
    if (!local) { if (!rejected.some((r) => r.startsWith(`${p}:`))) missingInSource.push(`${id} → ${p}`); continue; }
    if (own[id] && own[id] !== local) remap.set(own[id], local);
    merged[id] = local;
  }

  // 2. everything else this repo carries: follow a moved file, else refresh the bytes from the same-named source file
  for (const id of Object.keys(merged)) {
    if (id in src && topLevel(src[id])) continue;
    const p = merged[id];
    if (remap.has(p)) { merged[id] = remap.get(p); continue; }
    if (!topLevel(p)) continue;
    const name = basename(p);
    if (srcFiles.includes(name)) { merged[id] = (await take(srcPublic(p), p)) ?? p; continue; }
    const m = name.match(/^(\d+)-(.+)$/);
    if (m && m[1] === id) merged[id] = (await take(srcPublic(`/logos/cemetery/${m[2]}`), p)) ?? p;
  }

  // 3. payload coins that have no logo yet
  /** Same symbol and the same name (or one name containing the other, ≥ 4 letters): "Revolut Euro" ↔ "Revolut Euro", "GRAI" ↔ "Gravita GRAI". */
  const sameCoin = (c, r) => norm(c.symbol) === norm(r.symbol) && (() => {
    const [x, y] = [norm(c.name), norm(r.name)].sort((p, q) => p.length - q.length);
    return x === y || (x.length >= 4 && y.includes(x));
  })();
  /** A cemetery coin's logo, copied to the top level as `<id>-<file>`. */
  function deadHit(d, id) {
    const rel = d.logo.startsWith("/") ? d.logo : `/logos/cemetery/${d.logo}`;
    if (!IMAGE.test(rel)) return null;
    const from = srcPublic(rel);
    if (!from) { rejected.push(`${d.logo}: cemetery logo is outside the source's public/`); return null; }
    const logo = rel.startsWith("/logos/cemetery/") ? `/logos/${id}-${basename(rel)}` : rel;
    return topLevel(logo) ? { from, logo } : null;
  }
  const hit = (p) => (topLevel(p) ? { from: srcPublic(p), logo: p } : null);
  /**
   * Matching by identity and name (P7 polish): the coin's llama id or gecko id on a registry/cemetery row, then the exact
   * same name ("Legacy BOLD"), then, for a coin whose name is only its symbol ("XAI"), the one row with that symbol.
   * A row that carries a different llama id or gecko id is another coin and never matches.
   */
  function byName(c) {
    const rows = [
      ...registry.filter((r) => r && topLevel(src[r.id])).map((r) => ({ r, hit: () => hit(src[r.id]) })),
      ...deadRows.map((r) => ({ r, hit: () => deadHit(r, c.id) })),
    ].filter(({ r }) => (r.llamaId == null || String(r.llamaId) === c.id) && (!r.geckoId || !c.geckoId || r.geckoId === c.geckoId));
    const pick = (test) => rows.find(({ r }) => test(r))?.hit() ?? null;
    const name = norm(c.name), sym = norm(c.symbol);
    const sameSymbol = rows.filter(({ r }) => norm(r.symbol) === sym);
    return pick((r) => r.llamaId != null)
      ?? (c.geckoId ? pick((r) => r.geckoId === c.geckoId) : null)
      ?? (name.length >= 4 ? pick((r) => norm(r.name) === name) : null)
      ?? (name === sym && sameSymbol.length === 1 ? sameSymbol[0].hit() : null);
  }
  function sourceLogo(c) {
    const id = c.id;
    if (src[id]) return hit(src[id]);
    if (!/^\d+$/.test(id)) return null;
    // DefiLlama-only coins: the llama id is the payload id
    const f = srcFiles.find((n) => n.startsWith(`${id}-`));
    if (f) return hit(`/logos/${f}`);
    // a registry coin (pre-launch or tracked) DefiLlama already lists under its llama id
    const byLlama = registry.find((r) => r && r.llamaId != null && String(r.llamaId) === id && topLevel(src[r.id]));
    if (byLlama) return hit(src[byLlama.id]);
    const slug = typeof redirects[id] === "string" ? redirects[id].match(/^\/stablecoin\/([^/]+)\/?$/)?.[1] : null;
    if (slug && src[slug]) return hit(src[slug]);
    // the same coin under its registry slug, then a retired `<symbol>-<issuer>` slug, then the cemetery
    const reg = registry.find((r) => r && src[r.id] && sameCoin(c, r));
    if (reg) return hit(src[reg.id]);
    const sym = norm(c.symbol), named = `${norm(c.name)} ${norm(c.geckoId)}`;
    const slugHit = [...new Set([...Object.keys(src), ...Object.keys(merged)])].sort().find((k) => {
      const [head, ...rest] = k.split("-");
      const issuer = norm(rest.join(""));
      return norm(head) === sym && issuer.length >= 3 && named.includes(issuer);
    });
    if (slugHit) return topLevel(merged[slugHit]) ? { from: null, logo: merged[slugHit] } : hit(src[slugHit]);
    const d = deadRows.find((r) => sameCoin(c, r));
    if (d) return deadHit(d, id);
    return byName(c);
  }

  const payloadMissing = [];
  let payloadCovered = "skipped";
  if (payloadCoins) {
    for (const c of payloadCoins) {
      const have = merged[c.id];
      if (have && (writes.has(have) || await exists(ownPublic(have)))) continue;
      const found = sourceLogo(c);
      const local = found && (found.from === null ? found.logo : await take(found.from, found.logo));
      if (!local) { payloadMissing.push(`${c.id} ${c.symbol ?? ""}`.trim()); continue; }
      merged[c.id] = local;
    }
    payloadCovered = `${payloadCoins.filter((c) => merged[c.id]).length}/${payloadCoins.length}`;
  }

  // files this run orphaned (an old .svg whose entries all moved to the source's .png)
  const kept = new Set([...Object.values(merged), ...graveMarks]);
  const orphans = Object.values(own).filter((p) => topLevel(p) && !kept.has(p));

  // The URL map is a runtime projection, not a mutation of the synced source
  // book; build-emblems continues to read the exact original source files.
  const previous = await readJson(ownPublic(LOSSLESS_MAP)).catch(() => null) ?? {};
  const originals = [...kept].filter(topLevel).sort();
  const alternates = new Array(originals.length).fill(null);
  let next = 0;
  await Promise.all(Array.from({ length: LOSSLESS_WORKERS }, async () => {
    while (next < originals.length) {
      const i = next++, p = originals[i];
      const bytes = writes.get(p) ?? await readOrNull(ownPublic(p));
      if (!bytes) continue;
      const path = `${p}${LOSSLESS_SUFFIX}`;
      const current = await readOrNull(ownPublic(path));
      // an unchanged original keeps the alternate it has, once that still proves exact: encoding is the slow part
      if (!writes.has(p) && previous[p] === path && current && await isExactAlternate(path, bytes, current).catch(() => false)) {
        alternates[i] = { path, bytes: current, current };
        continue;
      }
      const alternate = await losslessLogo(p, bytes);
      if (alternate) alternates[i] = { ...alternate, current };
    }
  }));
  const optimized = {};
  const alternateWrites = new Map();
  for (const [i, alternate] of alternates.entries()) {
    if (!alternate) continue;
    optimized[originals[i]] = alternate.path;
    if (!alternate.current?.equals(alternate.bytes)) alternateWrites.set(alternate.path, alternate.bytes);
  }
  const mapBytes = Buffer.from(`${JSON.stringify(optimized, null, 2)}\n`);
  const currentMap = await readOrNull(ownPublic(LOSSLESS_MAP));
  if (!currentMap?.equals(mapBytes)) alternateWrites.set(LOSSLESS_MAP, mapBytes);
  // Originals go last: a sync interrupted among the media still sees them as changed and redoes their alternates.
  const orderedWrites = new Map([...alternateWrites, ...writes]);

  // lossless.json may only retire alternates; whatever else it names (a live logo, a path outside public/logos) stays
  const live = new Set([...kept, ...Object.values(optimized), ...orderedWrites.keys()]);
  const retired = Object.values(previous).filter((p) => topLevel(p) && p.endsWith(LOSSLESS_SUFFIX));
  const deletes = [...new Set([...orphans, ...retired])].filter((p) => !live.has(p)).sort();

  return { before: own, logos: merged, writes: orderedWrites, deletes, rasterHashes: raster, missingInSource, rejected: [...new Set(rejected)], payloadMissing, payloadCovered };
}
