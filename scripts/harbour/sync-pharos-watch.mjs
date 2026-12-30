#!/usr/bin/env node
/**
 * ONE SYNC FOR EVERYTHING VENDORED FROM PHAROS-WATCH, so it stops drifting:
 *
 *   npm run sync:pharos-watch -- --source /path/to/pharos-watch            (a local checkout, read-only)
 *   npm run sync:pharos-watch -- --repo <git url> [--ref main]             (shallow, sparse clone into a temp dir)
 *       [--payload <url | file.json | none>]   live payload for logo discovery (default: the public PharosVille
 *                                               /api/stablecoins; a failed fetch only skips that step)
 *       [--recompute <id,...|all>]             derive these brand colours again (after an override was removed)
 *
 * In order: logos (public/logos + data/logos.json, scripts/harbour/sync-logos.mjs) → brand colours
 * (data/brand-colors.json, sync-brand-colors.mjs) → the yard's order book (src/harbour/data/prelaunch.json,
 * sync-prelaunch.mjs) → the cemetery (shared/data/dead-stablecoins.json: Wreck Cove's names, causes, epitaphs and
 * obituaries, projected onto shared/'s strict schema; schema-gated by sync-schema.mjs) → the synced Policy 2.0
 * catalogs (shared/data/stablecoins/{listing-policy,runtime-active-ids,runtime-slim,social-cards}.json derived
 * directly from upstream coins, canonical order, listing decisions and reserves; sync-check.mjs enforces every invariant).
 * Everything is planned and
 * validated in memory first: on any schema violation it prints them, writes NOTHING and exits 1.
 * Writes are staged beside their targets and renamed: media, then the JSON books that name them, then the retired files
 * are deleted, then the stamp. An interrupted sync leaves no truncated file and no book naming a missing logo; run it again.
 * Deterministic and idempotent: a second run against the same source changes no byte. The stamp
 * data/pharos-watch-sync.json (source commit, sync date) is rewritten only when data changed.
 * It never reads or sends a secret: the source is a path, or a clone URL you supply.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { findMediaFileProblems } from "../pharosville/validate-runtime-media.mjs";
import { BRAND_ENTRY, planBrandColors } from "./sync-brand-colors.mjs";
import { validateSyncedCatalogs } from "./sync-check.mjs";
import { logoTarget, planLogos, safeSubpath } from "./sync-logos.mjs";
import { buildPrelaunchBook } from "./sync-prelaunch.mjs";
import { buildListingPolicy, buildSocialCards, LISTING_POLICY_PATH, SOCIAL_CARDS_PATH } from "./sync-listing-policy.mjs";
import { buildRuntimeSlim, RUNTIME_SLIM, buildRuntimeActiveIds, RUNTIME_ACTIVE_IDS } from "./sync-runtime.mjs";
import { loadCanonicalOrder, loadListingDecisions, loadRedirects, loadRegistry, loadReservesDomain, SOURCE_PATHS } from "./sync-source.mjs";

const run = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const { values: args } = parseArgs({ options: {
  source: { type: "string" }, repo: { type: "string" }, ref: { type: "string", default: "main" },
  payload: { type: "string", default: "https://pharosville.pharos.watch/api/stablecoins" }, recompute: { type: "string" },
} });
const STAMP = "data/pharos-watch-sync.json";
const FILES = {
  logos: "data/logos.json",
  brand: "data/brand-colors.json",
  prelaunch: "src/harbour/data/prelaunch.json",
  dead: "shared/data/dead-stablecoins.json",
  listingPolicy: LISTING_POLICY_PATH,
  slim: RUNTIME_SLIM,
  activeIds: RUNTIME_ACTIVE_IDS,
  socialCards: SOCIAL_CARDS_PATH,
};
/** shared/'s DeadStablecoinAssetSchema is strict: the source's extra fields (logo, mechanismArchetype, recordedAt, …) are dropped. */
const DEAD_KEYS = new Set(["id", "name", "symbol", "llamaId", "pegCurrency", "causeOfDeath", "deathDate", "peakMcap", "epitaph", "obituary", "sourceUrl", "sourceLabel", "contracts"]);

const readJson = async (p) => JSON.parse(await readFile(p, "utf8"));
const git = async (cwd, ...a) => (await run("git", a, { cwd, maxBuffer: 1 << 26 })).stdout.trim();

async function resolveSource() {
  const { repo, ref, source } = args;
  if (!repo) {
    if (!source) throw new Error("Supply --source <pharos-watch checkout> or --repo <git url>.");
    return { dir: resolve(source), cleanup: async () => {} };
  }
  // git would read either as an option
  for (const [flag, value] of [["--repo", repo], ["--ref", ref]]) if (!value || value.startsWith("-")) throw new Error(`Invalid ${flag}: ${value}`);
  const dir = await mkdtemp(join(tmpdir(), "pharos-watch-"));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    await git(dir, "init", "--quiet");
    await git(dir, "remote", "add", "--", "origin", repo);
    await git(dir, "sparse-checkout", "set", "--no-cone", ...SOURCE_PATHS);
    await git(dir, "fetch", "--quiet", "--depth", "1", "--filter=blob:none", "--", "origin", ref);
    await git(dir, "checkout", "--quiet", "FETCH_HEAD");
  } catch (err) {
    await cleanup();
    throw err;
  }
  return { dir, cleanup };
}

/** Stage every [path, contents] beside its target, then rename them into place in order. A failure leaves whole files only. */
async function commitFiles(files) {
  const staged = files.map(([path, data]) => ({ path, data, tmp: join(dirname(path), `.${basename(path)}.${process.pid}.tmp`) }));
  try {
    for (const { tmp, data } of staged) await writeFile(tmp, data);
    for (const { tmp, path } of staged) await rename(tmp, path);
  } finally {
    for (const { tmp } of staged) await rm(tmp, { force: true });
  }
}

async function sourceCommit(dir) {
  try {
    const sha = await git(dir, "rev-parse", "HEAD");
    const date = await git(dir, "show", "-s", "--format=%cs", "HEAD");
    const dirty = await git(dir, "status", "--porcelain", "--", ...SOURCE_PATHS);
    return { commit: dirty ? `${sha}+dirty` : sha, commitDate: date };
  } catch {
    return { commit: null, commitDate: null };
  }
}

async function loadPayload() {
  const where = args.payload;
  if (where === "none") return null;
  try {
    const payload = /^https?:/.test(where)
      ? await fetch(where, { signal: AbortSignal.timeout(30_000) }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      : await readJson(resolve(where));
    const coins = (payload.peggedAssets ?? []).filter((c) => c && typeof c.id === "string");
    if (!coins.length) throw new Error("no peggedAssets");
    return coins.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  } catch (err) {
    console.warn(`[sync] payload ${where} unavailable (${err instanceof Error ? err.message : err}): live-coin logo discovery skipped`);
    return null;
  }
}

/** `+a -b ~c` id deltas between two id → value maps. */
function idDelta(before, after) {
  const add = Object.keys(after).filter((k) => !(k in before));
  const del = Object.keys(before).filter((k) => !(k in after));
  const mod = Object.keys(after).filter((k) => k in before && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return { add, del, mod };
}
const fmt = ({ add, del, mod }, show = 6) => {
  const list = (xs) => (xs.length ? ` (${xs.slice(0, show).join(", ")}${xs.length > show ? `, …${xs.length - show} more` : ""})` : "");
  return `+${add.length}${list(add)} -${del.length}${list(del)} ~${mod.length}${list(mod)}`;
};
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));

const { dir: SOURCE, cleanup } = await resolveSource();
try {
  const problems = [];
  const stampPath = join(ROOT, STAMP);
  const stamp = await readJson(stampPath).catch(() => ({}));
  const payloadCoins = await loadPayload();

  const registry = await loadRegistry(SOURCE);
  const redirects = await loadRedirects(SOURCE, registry);
  const canonicalOrder = await loadCanonicalOrder(SOURCE);
  const listingDecisions = await loadListingDecisions(SOURCE);
  const reservesById = await loadReservesDomain(SOURCE);

  // 1. logos
  const L = await planLogos({ root: ROOT, source: SOURCE, registry, redirects, payloadCoins, rasterHashes: stamp.rasterized ?? {} });
  for (const [p, buf] of L.writes) for (const why of findMediaFileProblems(p, buf)) problems.push(`logo ${p}: ${why}`);
  for (const p of [...L.writes.keys(), ...L.deletes]) if (!logoTarget(ROOT, p)) problems.push(`logo ${p}: not a file the sync may write or delete`);
  for (const [id, p] of Object.entries(L.logos)) {
    if (typeof p !== "string" || !p.startsWith("/logos/") || p.slice(7).includes("/")) problems.push(`logos.json ${id}: not a top-level /logos/ path: ${p}`);
  }

  // 2. brand colours
  const B = await planBrandColors({ root: ROOT, before: L.before, logos: L.logos, writes: L.writes,
    recompute: args.recompute === "all" ? "all" : args.recompute?.split(",").filter(Boolean) });
  for (const [id, v] of Object.entries(B.colors)) if (!BRAND_ENTRY.test(v)) problems.push(`brand-colors ${id}: ${v} is not "#rrggbb|#rrggbb"`);

  // 3. the yard's order book
  const P = buildPrelaunchBook(registry, L.logos, B.colors, listingDecisions?.listingClassById ?? {});
  problems.push(...P.problems);
  const prelaunchBefore = await readJson(join(ROOT, FILES.prelaunch)).catch(() => ({ coins: [] }));

  // 4. Listing Policy 2.0 catalog, edge social-card table & runtime registry cuts
  const LP = buildListingPolicy({ registry, listingDecisions, reservesById });
  problems.push(...LP.problems);
  const slimText = buildRuntimeSlim(registry, canonicalOrder, listingDecisions);
  const activeIdsText = buildRuntimeActiveIds(registry, canonicalOrder, listingDecisions);
  const socialCardsText = `${JSON.stringify(buildSocialCards({ registry, listingDecisions }), null, 1)}\n`;

  // 5. the cemetery, projected onto shared/'s schema and gated by it
  const deadSrc = await readJson(join(SOURCE, "shared/data/dead-stablecoins.json"));
  if (!Array.isArray(deadSrc)) problems.push("source dead-stablecoins.json is not an array");
  const dead = (Array.isArray(deadSrc) ? deadSrc : []).map((r) => Object.fromEntries(Object.entries(r ?? {}).filter(([k]) => DEAD_KEYS.has(k))));
  const deadText = `${JSON.stringify(dead, null, 2)}\n`;
  const deadBeforeText = await readFile(join(ROOT, FILES.dead), "utf8");
  const tmp = await mkdtemp(join(tmpdir(), "pharos-watch-dead-"));
  try {
    await writeFile(join(tmp, "dead.json"), deadText);
    const slimPath = join(tmp, "runtime-slim.json");
    await writeFile(slimPath, slimText);
    const frozenPath = join(tmp, "frozen-ids.json");
    await writeFile(frozenPath, `${JSON.stringify(LP.policy?.frozenIds ?? [])}\n`);
    await run(process.execPath, ["--import", "tsx", join(ROOT, "scripts/harbour/sync-schema.mjs"), join(tmp, "dead.json"), "--frozen", frozenPath, "--slim", slimPath], { cwd: ROOT });
  } catch (err) {
    problems.push(...String(err.stderr || err.message).trim().split("\n").filter(Boolean));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }

  const outputs = [
    [FILES.logos, `${JSON.stringify(L.logos, null, 2)}\n`],
    [FILES.brand, `${JSON.stringify(B.colors, null, 1)}\n`],
    [FILES.prelaunch, `${JSON.stringify(P.book, null, 1)}\n`],
    [FILES.dead, deadText],
    [FILES.listingPolicy, `${JSON.stringify(LP.policy, null, 2)}\n`],
    [FILES.slim, slimText],
    [FILES.activeIds, activeIdsText],
    [FILES.socialCards, socialCardsText],
  ];

  // 6. the plan as a whole, laid over the checkout, against the rules sync-check.mjs enforces on the result
  if (!problems.length) {
    const planned = new Map(outputs);
    const gone = new Set(L.deletes);
    problems.push(...validateSyncedCatalogs({
      readJson: (rel) => JSON.parse(planned.get(rel) ?? readFileSync(join(ROOT, rel), "utf8")),
      hasFile: (p) => L.writes.has(p) || (!gone.has(p) && existsSync(safeSubpath(join(ROOT, "public"), p) ?? "")),
    }).errors);
  }

  if (problems.length) {
    console.error(`[sync] ${problems.length} schema violation(s); nothing written:`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exitCode = 1;
  } else {
    // write: only what changed, so a no-op sync leaves every byte (and the stamp) alone
    const changed = [], books = [];
    for (const [rel, text] of outputs) {
      const cur = await readFile(join(ROOT, rel), "utf8").catch(() => null);
      if (cur !== text) { books.push([join(ROOT, rel), text]); changed.push(rel); }
    }
    await commitFiles([...[...L.writes].map(([p, buf]) => [logoTarget(ROOT, p), buf]), ...books]);
    for (const p of L.deletes) await unlink(logoTarget(ROOT, p)).catch((err) => { if (err.code !== "ENOENT") throw err; });
    const rasterChanged = JSON.stringify(L.rasterHashes) !== JSON.stringify(stamp.rasterized ?? {});
    const anything = changed.length || L.writes.size || L.deletes.length || rasterChanged;
    const src = await sourceCommit(SOURCE);
    if (anything) {
      const rasterized = Object.fromEntries(Object.keys(L.rasterHashes).sort().map((k) => [k, L.rasterHashes[k]]));
      const next = { source: "TokenBrice/pharos-watch", commit: src.commit, commitDate: src.commitDate, syncedAt: new Date().toISOString().slice(0, 10), rasterized };
      await commitFiles([[stampPath, `${JSON.stringify(next, null, 2)}\n`]]);
    }

    // summary diff
    const deadBefore = JSON.parse(deadBeforeText);
    const preAfter = P.book.coins;
    const activeIdsCount = JSON.parse(activeIdsText).length;
    console.log(`[sync] source ${SOURCE} @ ${src.commit ?? "(not a git checkout)"}${src.commitDate ? ` (${src.commitDate})` : ""}`);
    console.log(`[sync] logos.json   ${fmt(idDelta(L.before, L.logos))}; files: ${L.writes.size} written, ${L.deletes.length} deleted; live payload covered ${L.payloadCovered}`);
    if (L.rejected.length) console.log(`[sync]   refused broken source logos (entries keep their current file): ${L.rejected.join("; ")}`);
    if (L.missingInSource.length) console.log(`[sync]   source logos.json names files it does not have: ${L.missingInSource.join(", ")}`);
    if (L.payloadMissing.length) console.log(`[sync]   live coins with no Pharos logo (monogram sail): ${L.payloadMissing.length}`);
    console.log(`[sync] brand-colors ${fmt(idDelta(B.before, B.colors))}; derived ${B.derived.length}${B.skipped.length ? `; skipped ${B.skipped.join(", ")}` : ""}`);
    console.log(`[sync] prelaunch    ${P.book.count} coins ${JSON.stringify(P.book.phases)}; ${fmt(idDelta(byId(prelaunchBefore.coins ?? []), byId(preAfter)))}`);
    console.log(`[sync] dead coins   ${dead.length} (was ${deadBefore.length}); ${fmt(idDelta(byId(deadBefore), byId(dead)))}`);
    console.log(`[sync] policy 2.0   active=${activeIdsCount}, funds=${LP.policy.fundIds.length}, variants=${LP.policy.variantIds.length}, reviewHold=${LP.policy.reviewHoldIds.length}, frozen=${LP.policy.frozenIds.length}, excluded=${LP.policy.excludedIds.length}`);
    if (anything) {
      const stat = await git(ROOT, "diff", "--shortstat", "--", ...Object.values(FILES), "public/logos").catch(() => "");
      console.log(`[sync] changed: ${changed.join(", ") || "logo files only"}${stat ? ` (${stat})` : ""}`);
      if (L.writes.size || L.deletes.length || changed.includes(FILES.logos) || changed.includes(FILES.listingPolicy)) console.log("[sync] logos or listing policy changed: rebuild the sail atlas with `node scripts/harbour/build-emblems.mjs` (the sync workflow does it for you)");
    } else {
      console.log("[sync] already in sync: nothing written");
    }
  }
} finally {
  await cleanup();
}
