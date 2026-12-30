/**
 * What `npm run sync:pharos-watch` reads from a pharos-watch checkout, from AUTHORED, tracked files only: the
 * registry's coins.generated.json and legacy-llama-redirects.generated.json are gitignored build output upstream
 * (absent from any fresh clone), so both are rebuilt here the way pharos-watch builds them, for the fields we use:
 *   registry  = shared/data/stablecoins/coins/*.json in file-name order, `flags.pegCurrency` defaulting to "USD"
 *               (its zod default, so only when absent: an explicit null reaches the schema gate; the domain sidecars
 *               carry none of the fields the sync reads)
 *   redirects = legacy-route-redirects.json + every registry llama id → its slug + public/_redirects' /stablecoin/ 301s
 * A local checkout and the workflow's sparse checkout therefore produce identical output.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** Paths the sync reads: the only list (sync-pharos-watch.mjs and the workflow's sparse checkout take it from here). */
export const SOURCE_PATHS = [
  "data/logos.json",
  "public/logos",
  "public/_redirects",
  "shared/data/dead-stablecoins.json",
  "shared/data/stablecoins/canonical-order.json",
  "shared/data/stablecoins/coins",
  "shared/data/stablecoins/domains/reserves",
  "shared/data/stablecoins/legacy-route-redirects.json",
  "shared/data/stablecoins/listing-decisions.json",
];

export async function loadCanonicalOrder(source) {
  return JSON.parse(await readFile(join(source, "shared/data/stablecoins/canonical-order.json"), "utf8"));
}

export async function loadListingDecisions(source) {
  return JSON.parse(await readFile(join(source, "shared/data/stablecoins/listing-decisions.json"), "utf8"));
}

/** One file per coin id: a second claim is an authoring mistake upstream, never two rows (or a silent last-wins). */
function claimId(fileOf, id, file) {
  if (fileOf.has(id)) throw new Error(`Duplicate stablecoin id "${id}" in ${fileOf.get(id)} and ${file}`);
  fileOf.set(id, file);
}

export async function loadReservesDomain(source) {
  const dir = join(source, "shared/data/stablecoins/domains/reserves");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const byId = new Map(), fileOf = new Map();
  for (const f of files) {
    const parsed = JSON.parse(await readFile(join(dir, f), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const id = typeof parsed.id === "string" && parsed.id ? parsed.id : f.slice(0, -".json".length);
      claimId(fileOf, id, `domains/reserves/${f}`);
      byId.set(id, parsed);
    }
  }
  return byId;
}

/** Upstream's zod default for an absent pegCurrency. A supplied null or malformed value stays as it is, for the gates to refuse. */
export function withDefaultPeg(flags) {
  if (flags === undefined) return { pegCurrency: "USD" };
  if (!flags || typeof flags !== "object" || Array.isArray(flags)) return flags;
  return flags.pegCurrency === undefined ? { ...flags, pegCurrency: "USD" } : flags;
}

export async function loadRegistry(source) {
  const dir = join(source, "shared/data/stablecoins/coins");
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rows = [], fileOf = new Map();
  for (const f of files) {
    const coin = JSON.parse(await readFile(join(dir, f), "utf8"));
    if (!coin || typeof coin !== "object") continue;
    if (coin.id !== undefined) claimId(fileOf, coin.id, `coins/${f}`);
    rows.push({ ...coin, flags: withDefaultPeg(coin.flags) });
  }
  return rows;
}

export async function loadRedirects(source, registry) {
  const out = JSON.parse(await readFile(join(source, "shared/data/stablecoins/legacy-route-redirects.json"), "utf8").catch(() => "{}"));
  for (const c of registry) if (typeof c.llamaId === "string" && c.llamaId) out[c.llamaId] = `/stablecoin/${c.id}/`;
  const pages = await readFile(join(source, "public/_redirects"), "utf8").catch(() => "");
  for (const line of pages.split("\n")) {
    const m = line.match(/^\/stablecoin\/([^/*]+)\/?\s+(\S+)\s+301\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
