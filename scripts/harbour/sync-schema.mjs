/**
 * The cemetery's schema gate for `npm run sync:pharos-watch`, run as
 * `node --import tsx scripts/harbour/sync-schema.mjs <dead.json> [--frozen <frozen-ids.json>]`
 * so it can load the TypeScript contract itself: the candidate dead-stablecoins.json must pass shared/'s strict zod
 * schema (parseDeadStablecoinAssets), carry unique ids, and collide with none of the frozen registry coins
 * (shared/lib/cemetery-runtime.ts throws at runtime on such a collision). Prints each violation; exits 1 on any.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDeadStablecoinAssets, parseFrozenStablecoinAssets } from "../../shared/lib/stablecoins/dead-schema.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const file = args[0];
const frozenFlag = args.indexOf("--frozen");
const frozenFile = frozenFlag >= 0 ? args[frozenFlag + 1] : null;
const problems = [];
try {
  const rows = parseDeadStablecoinAssets(JSON.parse(readFileSync(file, "utf8")), "dead-stablecoins.json (synced)");
  // The sync caller supplies candidate frozen IDs only. Check the full frozen rows available on disk.
  const slim = JSON.parse(readFileSync(join(ROOT, "shared/data/stablecoins/runtime-slim.json"), "utf8"));
  parseFrozenStablecoinAssets(slim.filter((row) => row.status === "frozen"), "runtime-slim.json (frozen)");
  const seen = new Set();
  const frozenIds = frozenFile
    ? JSON.parse(readFileSync(frozenFile, "utf8"))
    : JSON.parse(readFileSync(join(ROOT, "shared/data/stablecoins/listing-policy.json"), "utf8")).frozenIds;
  if (!Array.isArray(frozenIds)) throw new Error("--frozen file must contain a JSON array of ids");
  const frozen = new Set(frozenIds);
  for (const r of rows) {
    if (seen.has(r.id)) problems.push(`dead id ${r.id} appears twice`);
    if (frozen.has(r.id)) problems.push(`dead id ${r.id} is also a frozen coin in shared/data/stablecoins (the cemetery would throw)`);
    seen.add(r.id);
  }
} catch (err) {
  problems.push(err instanceof Error ? err.message : String(err));
}
for (const p of problems) console.error(`[sync:schema] ${p}`);
process.exit(problems.length ? 1 : 0);
