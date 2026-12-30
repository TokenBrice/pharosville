#!/usr/bin/env node
/**
 * Staleness guard for the vendored pharos-watch data (`npm run check:pharos-watch-sync`, part of validate:docs).
 * FAILS when the order book, the logo book or the cemetery register points at a file that is not in public/ (or a yard
 * logo is not in data/logos.json). WARNS, never fails, when the sync stamp (data/pharos-watch-sync.json) is missing or older than
 * 30 days: run `npm run sync:pharos-watch -- --source <pharos-watch checkout>` (docs/pharosville/OPERATIONS.md).
 * Also FAILS when the synced Listing Policy 2.0 catalogs (`listing-policy.json`, `runtime-active-ids.json`,
 * `runtime-slim.json`, `social-cards.json`, `prelaunch.json`) violate structural or cross-file invariants.
 * The sync runs the same rules (validateSyncedCatalogs) over its planned files before it writes any of them.
 * The cemetery's TypeScript schema (sync-schema.mjs) needs tsx. `--docs` (validate:docs, which must run before any
 * install) skips it, with a notice, only when tsx is not installed and this is not CI; every other run fails without it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { LISTING_POLICY_PATH, SOCIAL_CARDS_PATH } from "./sync-listing-policy.mjs";
import { safeHttpsUrl } from "./sync-prelaunch.mjs";
import { RUNTIME_ACTIVE_IDS, RUNTIME_SLIM } from "./sync-runtime.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PUBLIC_DIR = resolve(ROOT, "public");
const MAX_AGE_DAYS = 30;
const SYNC_COMMAND = "`npm run sync:pharos-watch -- --source <pharos-watch checkout>`";
const readRepoJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), "utf8"));
/** Whether a root-relative URL names a file inside public/; `..` may not climb out of it. */
const onDisk = (p) => {
  if (typeof p !== "string" || !p.startsWith("/")) return false;
  const file = resolve(PUBLIC_DIR, `.${p}`);
  return file.startsWith(PUBLIC_DIR + sep) && existsSync(file);
};
const SLUG_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function checkUniqueSlugArray(value, label, errors) {
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array`);
    return new Set();
  }
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== "string" || !SLUG_ID.test(item)) errors.push(`${label} contains invalid slug id: ${JSON.stringify(item)}`);
    else if (seen.has(item)) errors.push(`${label} contains duplicate id: ${item}`);
    else seen.add(item);
  }
  return seen;
}

/**
 * Every structural and cross-file rule for the vendored files.
 * @param {{ readJson: (rel: string) => any, hasFile: (url: string) => boolean }} o where the files come from: the checkout,
 *   or a sync's plan laid over it
 * @returns {{ errors: string[], logos: Record<string, string>, book: any, activeIds: string[], policy: any }}
 */
export function validateSyncedCatalogs({ readJson, hasFile }) {
  const errors = [];
  const logos = readJson("data/logos.json");
  for (const [id, p] of Object.entries(logos)) if (!hasFile(p)) errors.push(`data/logos.json ${id} → ${p} does not exist in public/`);
  for (const [id, p] of Object.entries(readJson("src/harbour/model/cemetery-logos.json"))) {
    if (!hasFile(p)) errors.push(`src/harbour/model/cemetery-logos.json ${id} → ${p} does not exist in public/`);
  }
  const book = readJson("src/harbour/data/prelaunch.json");
  const listed = new Set(Object.values(logos));
  for (const c of book.coins ?? []) {
    if (c.logo == null) continue;
    if (!hasFile(c.logo)) errors.push(`src/harbour/data/prelaunch.json ${c.id} → ${c.logo} does not exist in public/`);
    else if (!listed.has(c.logo)) errors.push(`src/harbour/data/prelaunch.json ${c.id} → ${c.logo} is not registered in data/logos.json`);
  }
  if (book.count !== (book.coins ?? []).length) errors.push(`src/harbour/data/prelaunch.json count ${book.count} ≠ ${(book.coins ?? []).length} coins`);
  const phases = {};
  for (const c of book.coins ?? []) phases[c.launchPhase ?? "null"] = (phases[c.launchPhase ?? "null"] ?? 0) + 1;
  for (const phase of new Set([...Object.keys(phases), ...Object.keys(book.phases ?? {})])) {
    if (book.phases?.[phase] !== phases[phase]) {
      errors.push(`src/harbour/data/prelaunch.json phases.${phase} is ${book.phases?.[phase] ?? "missing"}, but ${phases[phase] ?? 0} coins are in that phase`);
    }
  }

  // Validate Listing Policy 2.0 catalog
  let policy = null;
  try { policy = readJson(LISTING_POLICY_PATH); } catch { errors.push(`${LISTING_POLICY_PATH} is missing or unreadable: run ${SYNC_COMMAND}`); }
  let activeIdSet = new Set();
  let activeIds = [];
  try {
    activeIds = readJson(RUNTIME_ACTIVE_IDS);
    activeIdSet = checkUniqueSlugArray(activeIds, RUNTIME_ACTIVE_IDS, errors);
    if (activeIdSet.size === 0) errors.push(`${RUNTIME_ACTIVE_IDS} must be non-empty`);
  } catch {
    errors.push(`${RUNTIME_ACTIVE_IDS} is missing or invalid JSON: run ${SYNC_COMMAND}`);
  }

  let fundSet = new Set();
  let reviewHoldSet = new Set();
  let variantSet = new Set();
  let excludedSet = new Set();
  let frozenSet = new Set();
  let activeCoreSet = new Set();
  if (policy && typeof policy === "object" && !Array.isArray(policy)) {
    if (policy.policyVersion !== "2.0") errors.push(`${LISTING_POLICY_PATH} policyVersion must be "2.0"`);
    fundSet = checkUniqueSlugArray(policy.fundIds, `${LISTING_POLICY_PATH}.fundIds`, errors);
    reviewHoldSet = checkUniqueSlugArray(policy.reviewHoldIds, `${LISTING_POLICY_PATH}.reviewHoldIds`, errors);
    variantSet = checkUniqueSlugArray(policy.variantIds, `${LISTING_POLICY_PATH}.variantIds`, errors);
    excludedSet = checkUniqueSlugArray(policy.excludedIds, `${LISTING_POLICY_PATH}.excludedIds`, errors);
    frozenSet = checkUniqueSlugArray(policy.frozenIds, `${LISTING_POLICY_PATH}.frozenIds`, errors);
    activeCoreSet = new Set([...activeIdSet].filter((id) => !fundSet.has(id) && !variantSet.has(id) && !reviewHoldSet.has(id)));

    const allBuckets = [
      ["fundIds", fundSet],
      ["reviewHoldIds", reviewHoldSet],
      ["variantIds", variantSet],
      ["excludedIds", excludedSet],
      ["frozenIds", frozenSet],
    ];
    for (let i = 0; i < allBuckets.length; i += 1) {
      const [nameA, setA] = allBuckets[i];
      for (let j = i + 1; j < allBuckets.length; j += 1) {
        const [nameB, setB] = allBuckets[j];
        for (const id of setA) if (setB.has(id)) errors.push(`${LISTING_POLICY_PATH}: ${id} appears in both ${nameA} and ${nameB}`);
      }
    }
    for (const [name, set] of [["fundIds", fundSet], ["reviewHoldIds", reviewHoldSet], ["variantIds", variantSet]]) {
      for (const id of set) {
        if (activeIdSet.size > 0 && !activeIdSet.has(id)) errors.push(`${LISTING_POLICY_PATH}: ${name} entry ${id} is missing from ${RUNTIME_ACTIVE_IDS}`);
      }
    }

    if (!policy.funds || typeof policy.funds !== "object" || Array.isArray(policy.funds)) {
      errors.push(`${LISTING_POLICY_PATH}.funds must be an object`);
    } else {
      for (const fid of fundSet) {
        const meta = policy.funds[fid];
        if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
          errors.push(`${LISTING_POLICY_PATH}.funds is missing metadata for ${fid}`);
          continue;
        }
        if (typeof meta.navToken !== "boolean") errors.push(`${LISTING_POLICY_PATH}.funds.${fid}.navToken must be a boolean`);
        if (typeof meta.pegCurrency !== "string" || !meta.pegCurrency) errors.push(`${LISTING_POLICY_PATH}.funds.${fid}.pegCurrency must be a string`);
        if (meta.archetype !== null && typeof meta.archetype !== "string") errors.push(`${LISTING_POLICY_PATH}.funds.${fid}.archetype must be a string or null`);
        const backedSet = checkUniqueSlugArray(meta.backedIds, `${LISTING_POLICY_PATH}.funds.${fid}.backedIds`, errors);
        for (const bid of backedSet) {
          if (activeCoreSet.size > 0 && !activeCoreSet.has(bid)) errors.push(`${LISTING_POLICY_PATH}.funds.${fid}.backedIds entry ${bid} is not an active core stablecoin`);
        }
        if (meta.liveAdapterBackedIds !== undefined) {
          const liveSet = checkUniqueSlugArray(meta.liveAdapterBackedIds, `${LISTING_POLICY_PATH}.funds.${fid}.liveAdapterBackedIds`, errors);
          for (const lid of liveSet) {
            if (!backedSet.has(lid)) errors.push(`${LISTING_POLICY_PATH}.funds.${fid}.liveAdapterBackedIds entry ${lid} is missing from backedIds`);
          }
        }
      }
      for (const key of Object.keys(policy.funds)) {
        if (!fundSet.has(key)) errors.push(`${LISTING_POLICY_PATH}.funds.${key} is not listed in fundIds`);
      }
    }
    if (!policy.variantsByParent || typeof policy.variantsByParent !== "object" || Array.isArray(policy.variantsByParent)) {
      errors.push(`${LISTING_POLICY_PATH}.variantsByParent must be an object`);
    } else {
      const seenChildVariants = new Set();
      for (const [parentId, list] of Object.entries(policy.variantsByParent)) {
        if (!SLUG_ID.test(parentId) || (activeCoreSet.size > 0 && !activeCoreSet.has(parentId))) {
          errors.push(`${LISTING_POLICY_PATH}.variantsByParent parent ${parentId} is not an active core stablecoin`);
        }
        if (!Array.isArray(list)) {
          errors.push(`${LISTING_POLICY_PATH}.variantsByParent.${parentId} must be an array`);
          continue;
        }
        for (const v of list) {
          if (!v || typeof v !== "object" || Array.isArray(v) || typeof v.id !== "string" || !SLUG_ID.test(v.id)) {
            errors.push(`${LISTING_POLICY_PATH}.variantsByParent.${parentId} contains invalid entry`);
            continue;
          }
          if (!variantSet.has(v.id)) errors.push(`${LISTING_POLICY_PATH}.variantsByParent.${parentId} child ${v.id} is missing from variantIds`);
          if (seenChildVariants.has(v.id)) errors.push(`${LISTING_POLICY_PATH}.variantsByParent contains duplicate child ${v.id}`);
          seenChildVariants.add(v.id);
          if (typeof v.symbol !== "string" || !v.symbol) errors.push(`${LISTING_POLICY_PATH}.variantsByParent.${parentId}.${v.id} missing symbol`);
          if (typeof v.name !== "string" || !v.name) errors.push(`${LISTING_POLICY_PATH}.variantsByParent.${parentId}.${v.id} missing name`);
          if (typeof v.kind !== "string" || !v.kind) errors.push(`${LISTING_POLICY_PATH}.variantsByParent.${parentId}.${v.id} missing kind`);
        }
      }
    }
  } else if (policy !== null) {
    errors.push(`${LISTING_POLICY_PATH} must be a JSON object`);
  }

  for (const id of activeIdSet) {
    if (excludedSet.has(id)) errors.push(`${RUNTIME_ACTIVE_IDS} contains excluded id ${id}`);
    if (frozenSet.has(id)) errors.push(`${RUNTIME_ACTIVE_IDS} contains frozen id ${id}`);
  }

  // Validate prelaunch.json exclusions, disjointness and milestone sourceUrls
  const prelaunchIds = new Set();
  for (const c of book.coins ?? []) {
    if (typeof c.id !== "string" || !SLUG_ID.test(c.id)) {
      errors.push(`src/harbour/data/prelaunch.json contains invalid id: ${JSON.stringify(c.id)}`);
      continue;
    }
    if (prelaunchIds.has(c.id)) errors.push(`src/harbour/data/prelaunch.json contains duplicate id: ${c.id}`);
    prelaunchIds.add(c.id);
    if (excludedSet.has(c.id)) errors.push(`src/harbour/data/prelaunch.json entry ${c.id} is excluded in ${LISTING_POLICY_PATH}`);
    if (activeIdSet.has(c.id)) errors.push(`src/harbour/data/prelaunch.json entry ${c.id} also appears in ${RUNTIME_ACTIVE_IDS}`);
    if (frozenSet.has(c.id)) errors.push(`src/harbour/data/prelaunch.json entry ${c.id} also appears in ${LISTING_POLICY_PATH}.frozenIds`);
    for (const m of Array.isArray(c.milestones) ? c.milestones : []) {
      if (m?.sourceUrl !== undefined && safeHttpsUrl(m.sourceUrl) === null) {
        errors.push(`src/harbour/data/prelaunch.json ${c.id} milestone has unsafe sourceUrl: ${JSON.stringify(m.sourceUrl)}`);
      }
    }
  }

  const deadIds = new Set((readJson("shared/data/dead-stablecoins.json") ?? []).map((d) => d.id));

  // Validate runtime-slim.json: the frozen cemetery rows only (pre-launch coins live in prelaunch.json alone)
  try {
    const slim = readJson(RUNTIME_SLIM);
    if (!Array.isArray(slim)) {
      errors.push(`${RUNTIME_SLIM} must be a JSON array`);
    } else {
      const seenSlim = new Set();
      for (const row of slim) {
        if (!row || typeof row !== "object" || Array.isArray(row) || typeof row.id !== "string" || !SLUG_ID.test(row.id)) {
          errors.push(`${RUNTIME_SLIM} contains invalid row: ${JSON.stringify(row).slice(0, 80)}`);
          continue;
        }
        if (seenSlim.has(row.id)) errors.push(`${RUNTIME_SLIM} contains duplicate id: ${row.id}`);
        seenSlim.add(row.id);
        if (row.status === "frozen") {
          if (!row.obituary) errors.push(`${RUNTIME_SLIM} frozen entry ${row.id} is missing obituary`);
          if (!frozenSet.has(row.id)) errors.push(`${RUNTIME_SLIM} frozen entry ${row.id} is missing from ${LISTING_POLICY_PATH}.frozenIds`);
          if (deadIds.has(row.id)) errors.push(`${RUNTIME_SLIM} frozen entry ${row.id} collides with shared/data/dead-stablecoins.json`);
        } else {
          errors.push(`${RUNTIME_SLIM} entry ${row.id} has unexpected status ${JSON.stringify(row.status)}`);
        }
        if (activeIdSet.has(row.id)) errors.push(`${RUNTIME_SLIM} entry ${row.id} also appears in ${RUNTIME_ACTIVE_IDS}`);
      }
    }
  } catch {
    errors.push(`${RUNTIME_SLIM} is missing or invalid JSON: run ${SYNC_COMMAND}`);
  }

  // Validate social-cards.json (edge identity table for functions/index.ts)
  try {
    const cards = readJson(SOCIAL_CARDS_PATH);
    if (!cards || typeof cards !== "object" || Array.isArray(cards)) {
      errors.push(`${SOCIAL_CARDS_PATH} must be a JSON object`);
    } else {
      const checkMap = (map, label, expectedSet) => {
        if (!map || typeof map !== "object" || Array.isArray(map)) {
          errors.push(`${SOCIAL_CARDS_PATH}.${label} must be an object`);
          return;
        }
        const keys = new Set(Object.keys(map));
        for (const [id, pair] of Object.entries(map)) {
          if (!SLUG_ID.test(id)) errors.push(`${SOCIAL_CARDS_PATH}.${label} invalid slug id: ${id}`);
          if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || !pair[0] || typeof pair[1] !== "string" || !pair[1]) {
            errors.push(`${SOCIAL_CARDS_PATH}.${label}.${id} must be [symbol, name]`);
          }
        }
        for (const id of expectedSet) if (!keys.has(id)) errors.push(`${SOCIAL_CARDS_PATH}.${label} missing ${id}`);
        for (const id of keys) if (!expectedSet.has(id)) errors.push(`${SOCIAL_CARDS_PATH}.${label} unexpected entry ${id}`);
      };
      checkMap(cards.core, "core", activeCoreSet);
      checkMap(cards.funds, "funds", fundSet);
      checkMap(cards.yard, "yard", prelaunchIds);
    }
  } catch {
    errors.push(`${SOCIAL_CARDS_PATH} is missing or invalid JSON: run ${SYNC_COMMAND}`);
  }

  return { errors, logos, book, activeIds, policy };
}

function tsxMissing() {
  try { import.meta.resolve("tsx"); return false; } catch (error) { return error.code === "ERR_MODULE_NOT_FOUND"; }
}

function main() {
  const { values: { docs } } = parseArgs({ options: { docs: { type: "boolean", default: false } } });
  const { errors, logos, book, activeIds, policy } = validateSyncedCatalogs({ readJson: readRepoJson, hasFile: onDisk });

  // Run the same TypeScript contract as sync against the installed books.
  if (docs && !process.env.CI && tsxMissing()) {
    console.log("NOTICE cemetery schema check skipped: tsx is not installed (npm ci); the full static checks and CI always run it");
  } else {
    const schema = spawnSync(process.execPath, ["--import", "tsx", "scripts/harbour/sync-schema.mjs", "shared/data/dead-stablecoins.json"],
      { cwd: ROOT, encoding: "utf8" });
    if (schema.status !== 0) errors.push(schema.error?.message || schema.stderr.trim() || "Cemetery schema check failed");
  }

  let stamp = null;
  try { stamp = readRepoJson("data/pharos-watch-sync.json"); } catch { /* reported below */ }
  const age = stamp?.syncedAt ? Math.floor((Date.now() - Date.parse(`${stamp.syncedAt}T00:00:00Z`)) / 86_400_000) : null;
  if (age === null || Number.isNaN(age)) {
    console.warn(`WARN pharos-watch sync stamp missing: run ${SYNC_COMMAND}`);
  } else if (age > MAX_AGE_DAYS) {
    console.warn(`WARN pharos-watch data last changed by a sync ${age} days ago (${stamp.syncedAt}, source ${String(stamp.commit).slice(0, 12)}): run ${SYNC_COMMAND} (no diff simply means it is still current)`);
  }

  if (errors.length) {
    console.error("pharos-watch vendored data check failed:");
    for (const e of errors) console.error(`- ${e}`);
    process.exit(1);
  }
  console.log(`pharos-watch vendored data ok: ${Object.keys(logos).length} logos, ${book.coins?.length ?? 0} yard coins, ${activeIds.length} active ids, ${policy?.fundIds?.length ?? 0} funds${age === null || Number.isNaN(age) ? "" : `, synced ${age} day(s) ago`}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
