# PharosVille Operations

Last updated: 2026-12-30

This runbook covers deploys, recovery, routine checks, key rotation and data sync
for the standalone Cloudflare Pages app at `https://pharosville.pharos.watch/`.
Monitoring, incidents, `/_log` reports and KV live in
[OBSERVABILITY.md](./OBSERVABILITY.md).

## Service boundary

- Pages project: `pharosville`; production branch: `main`; build output: `dist`.
- `wrangler.toml` sets the public `PHAROS_API_BASE` and governs the project's
  bindings, including the `CLIENT_ERROR_KV` namespace (`pharosville-client-errors`,
  30-day TTL); the dashboard shows them read-only. See the
  [KV binding notes](#bind-client_error_kv-once).
- `functions/api/[[path]].ts` proxies allowlisted reads and holds the
  server-side `PHAROS_API_KEY` binding.
- `functions/index.ts` serves `/`: it rewrites the social-card text for a
  recognised `?sel=` or friendly alias (`?coin=`, `?ship=`, `?chain=`,
  `?place=`), and names the night key art when the visitor's hour is night. It
  takes no binding and makes no upstream call.
- `public/_headers` governs static responses; the Function owns API headers.

Initial Pages setup:

```bash
npx wrangler pages project create pharosville --production-branch main
npx wrangler pages secret put PHAROS_API_KEY --project-name pharosville
```

Never put the key in `VITE_*`, browser code, URLs, logs, docs, fixtures, or
committed environment files.

## Local work

```bash
npm ci
npm run setup:local-api-key
npm run onboard:agent
npm run dev
npm run smoke:api-local
npm run smoke:dev-proxy
```

Vite is the fast UI lane. Its `/api/*` proxy can resolve the ignored local key
from the process environment, current or main-worktree `.env.local`, or the
shared `.git/pharosville.env.local` file. For local Functions behavior:

```bash
npm run build
npx wrangler pages dev dist
```

Keep Wrangler bindings in ignored local files. Do not debug missing ships until
the local API and proxy smokes pass.

## Deploy and recovery

Normal production changes deploy from protected `main`. A direct deploy is
only for explicitly authorized operational recovery; it is not a versioned
release and must never be paired with a manually created tag or GitHub Release.

```bash
git status --short
npm run build
node scripts/harbour/retain-assets.mjs dist https://pharosville.pharos.watch
npm run deploy
npm run smoke:live -- --url https://pharosville.pharos.watch
```

Never skip the retention step (below). Prefer fixing forward through the
protected release path over rolling back.

### Immutable media and the two-release window

Production builds emit `/asset-registry.json` and immutable content-hashed assets
under `/harbour/_immutable/<24-char SHA-256>/...`, including pre-compressed
`.glb.br`, `.pack.br` and `.bin.br` served with `Content-Encoding: br`. Asset and
pack inventories are in [ARCHITECTURE.md](./ARCHITECTURE.md#assets-and-delivery).

`retain-assets.mjs` runs immediately before every Pages upload. It downloads the
live registry without cache, copies that release's raw hashed objects (verifying
SHA-256 and byte size) and records it as `previous`, so production keeps only the
current and immediately preceding release. Without it, tabs still open on the live
release lose their not-yet-fetched lazy assets, such as `kit-full.pack` or the
port monuments. Redeploying an unchanged asset generation carries the live
release's own `previous` forward. Malformed registries, missing objects or hash
mismatches fail the deploy. Only on the first deployment to a new origin, pass
`--allow-initial` to `retain-assets.mjs` to accept a missing live registry (404
or the Pages HTML fallback).

For an authorized asset-changing rollback that keeps both generations, rebuild the
target release, run `retain-assets.mjs` against the live release and publish. A
dashboard rollback selects an older immutable deployment and does not retain the
newer release's lazy hashes; use it only with that limitation accepted. Preview
deployments are not production recovery targets.

Targeted asset checks (no frame-time or visual claim):

```bash
node scripts/harbour/verify-asset-registry.mjs dist
node scripts/harbour/check-asset-delivery.mjs dist https://YOUR-PREVIEW.pharosville.pages.dev --http
node scripts/harbour/check-asset-delivery.mjs dist https://YOUR-PREVIEW.pharosville.pages.dev
```

The first checks every stored hash, shipped GLB, pack bounds, pruned `dist/` and
a bounded two-release/rollback fixture (A→B→B). The second is pure Node and starts
no browser: it checks every object's status, content encoding, type, one-year
immutable caching and decoded bytes, trying failed objects up to three times. The
production deploy workflow runs this `--http` mode against the live origin. The
third fetches every object in the shared Chrome with `DecompressionStream` removed,
so it also proves native browser decoding. Neither delivery check substitutes for
Firefox/Safari or live rollback checks.

## Pre-push hook

Install the repository hook once per clone (worktrees share it):

```bash
npm run hooks:install
```

This runs `git config core.hooksPath .githooks`. `.githooks/pre-push` then runs
`npm run validate:deploy-gate` before any push to `main`, and
`npm run validate:changed -- --pre-push` (scoped to the pushed commits) before pushes to other
branches. The hook refuses a `main` push whose commit is not the checked-out `HEAD` or whose tracked
files are modified, and refuses manual release tags. Fix a failure rather than bypassing the hook.

## Routine checks

```bash
npm run validate:deploy-gate
npm run check:branch-protection
npm run check:security-headers
npm run smoke:live -- --url https://pharosville.pharos.watch
```

`npm run check:release-admin` verifies branch protection and release
credentials. `npm run check:release-readiness` adds the heavier browser and
live checks for human production sign-off. Versioned releases follow
[RELEASES.md](./RELEASES.md) after a green `main` deployment.

## Monitoring and incidents

[OBSERVABILITY.md](./OBSERVABILITY.md) owns outcome logs and incident steps, the
[external uptime monitor settings](./OBSERVABILITY.md#external-monitoring),
client error reports, and KV durability with its canary readback.

### Bind `CLIENT_ERROR_KV` once

`wrangler.toml` binds `CLIENT_ERROR_KV` to the `pharosville-client-errors`
namespace (30-day TTL). To replace or re-provision it:

1. Run `npx wrangler kv namespace create pharosville-client-errors` and note the id.
2. Update the `[[kv_namespaces]]` `id` in `wrangler.toml` and merge it to `main`.
   The active `wrangler.toml` makes dashboard bindings read-only, so the binding
   cannot be changed there. Never commit a placeholder id: `wrangler pages deploy`
   would fail.
3. Keep the repository secrets `CF_KV_READ_TOKEN`, `CLIENT_ERROR_KV_NAMESPACE_ID`
   and `CLOUDFLARE_READBACK_ACCOUNT_ID` aligned with that namespace, then dispatch
   the canary.

[OBSERVABILITY.md](./OBSERVABILITY.md#operator-action--bind-kv-for-durability)
has the token scope, verification and read commands.

## Per-selection social cards

`functions/index.ts` rewrites the `og:*`, `twitter:*`, `description` and `<title>`
text when the query names a recognised entity, so a link to one ship unfurls as
that ship. `og:image` stays the single static `og-card.png`. The route fetches
nothing, holds no credential and writes no cache entry. The link parameters are
specified in [CONTRACTS.md](./CONTRACTS.md#subject-links).

The edge also fills `#pv-shared-subject` in the welcome template with the validated
static identity, making no claim about readings or position. Known active ships,
chain keys, fixed panel places and bundled pre-launch records get named text;
wrecks, live-only yard records and unknown subjects keep the generic card.

When the visitor's hour, from the edge's `cf.timezone` or a pinned `?t=`, falls on
the harbour's night (night share ≥ 0.5, `functions/_poster.ts`), the same route
names `poster-night-*` and marks the root `data-pv-hour="night"` before first
paint. An unknown zone keeps the day poster. On `/`, `GET` and `HEAD` select the
same representation, ETag and conditional status. `HEAD` omits the body. Social
cards append `-card-<digest>` to the asset ETag. Night adds a final `-night`.
Rewrites drop `Last-Modified`. Unpinned HTML, including a plain day visit, uses
`Cache-Control: private, max-age=0, must-revalidate` because the visitor's zone
and hour can change the response. Pinned rewrites use `public` with the same
revalidation requirement.

Check it after a deploy that touches this route:

```bash
npm run check:security-headers
curl -s 'https://pharosville.pharos.watch/?t=22' | grep -o 'data-pv-hour="night"'
curl -s 'https://pharosville.pharos.watch/?sel=ship.usdc-circle' | grep 'og:title'
curl -s 'https://pharosville.pharos.watch/?coin=usdc-circle' | grep 'og:title'
curl -sI 'https://pharosville.pharos.watch/?t=22' | grep -i 'etag\|content-security-policy'
curl -sI 'https://pharosville.pharos.watch/?sel=ship.usdc-circle' | grep -i 'content-security-policy\|x-frame-options\|permissions-policy'
```

Expect the same night ETag from `curl -sI` and `curl -s -D - -o /dev/null` for
`?t=22`. A matching `If-None-Match` should return 304 for either method.

The Permissions-Policy must show `fullscreen=(self)` and `screen-wake-lock=(self)`,
reserved for a Stay mode the Harbour has not ported yet
([SECURITY_HEADERS.md](./SECURITY_HEADERS.md)).

## Rotate `PHAROS_API_KEY`

1. Obtain a replacement key from the upstream owner.
2. Store it without printing it:

   ```bash
   npx wrangler pages secret put PHAROS_API_KEY --project-name pharosville
   ```

3. Deploy and smoke the canonical URL.
4. Revoke the old upstream key only after verification.
5. Remove any ignored local copy that was used during rotation.

## Sync pharos-watch data

The pre-launch book (`src/harbour/data/prelaunch.json`), the logo book
(`public/logos/` + `data/logos.json`), brand colours (`data/brand-colors.json`),
the cemetery behind Wreck Cove (`shared/data/dead-stablecoins.json`), and the
Listing Policy 2.0 runtime catalogs (`shared/data/stablecoins/listing-policy.json`,
`runtime-active-ids.json`, `runtime-slim.json`, `social-cards.json`) are vendored from
`TokenBrice/pharos-watch`. One command refreshes all of them:

```bash
npm run sync:pharos-watch -- --source /path/to/pharos-watch
npm run sync:pharos-watch -- --repo git@github.com:TokenBrice/pharos-watch.git --ref main
```

It reads authored, tracked upstream files only, plans everything in memory,
and on any schema violation (shared/'s strict cemetery schema, a broken
logo, a malformed launch date) writes nothing and exits 1. A second run
changes no byte. It prints a per-file summary; when logo files or
the listing policy changed, rebuild the sail atlas with `node scripts/harbour/build-emblems.mjs`.
`data/pharos-watch-sync.json` stamps the source commit; `npm run
check:pharos-watch-sync` (in `validate:docs`) fails on missing referenced
files and warns once the stamp is older than 30 days.

`.github/workflows/sync-pharos-data.yml` runs it weekly (and on demand) and
opens or refreshes one pull request from `sync/pharos-watch`. It never
deploys or pushes to `main`. Operator setup, once:

1. Create a fine-grained personal access token: resource owner TokenBrice,
   repository access only `pharos-watch`, permission Contents: Read-only.
2. Store it as the repository secret `PHAROS_WATCH_READ_TOKEN`:
   `gh secret set PHAROS_WATCH_READ_TOKEN --repo TokenBrice/pharosville`.
3. Settings → Actions → General → Workflow permissions: enable "Allow GitHub
   Actions to create and approve pull requests".

Because pull requests opened with `GITHUB_TOKEN` do not emit `pull_request`
events, `sync-pharos-data.yml` automatically triggers `deploy-cloudflare.yml`
via `workflow_dispatch` on the `sync/pharos-watch` branch whenever a sync PR is
opened or updated (and skips the rebuild/PR when no synced files changed).

Changes to compiler inputs trigger `world:build`, `world:check` and `world:publish`.
If that step fails, the workflow still opens or updates the data PR with a
failure banner and dispatches validation, then the job exits 1. Before merging,
fix the build and republish the world on the sync branch. Review generated
changes on every sync PR. If `src/harbour/data/layout.json` changed, verify the
layout, update the pinned digests in `scripts/audio/v3-snapshots.mts` by hand
and run `npm run audio:snapshot` and `npm run audio:gate`.

## References

- https://developers.cloudflare.com/pages/
- https://developers.cloudflare.com/pages/functions/local-development/
- https://developers.cloudflare.com/pages/functions/bindings/
- https://developers.cloudflare.com/pages/functions/debugging-and-logging/
- https://developers.cloudflare.com/pages/configuration/rollbacks/
