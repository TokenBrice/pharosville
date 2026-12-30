# Stablecoin Data Agent Notes

Applies to `shared/data/stablecoins/**`.

## Read First

- `shared/AGENTS.md`
- `shared/lib/stablecoins/dead-schema.ts`, the schema for dead and frozen rows

## Rules

- This directory is copied shared data for standalone PharosVille. Do not treat host-repo authoring docs or generation scripts as executable here unless they are present in this repository.
- Do not correct data here. Fix it in the upstream `pharos-watch` workflow, then sync.
- The full upstream registry (per-coin files and canonical order) is not copied here. The sync reads it from the `pharos-watch` checkout.
- Treat the four synced Listing Policy 2.0 runtime catalogs as generated; never edit them by hand:
  - `listing-policy.json`: fund, variant, review-hold, excluded and frozen ids, with fund and variant metadata.
  - `runtime-active-ids.json`: the active ids.
  - `runtime-slim.json`: the frozen entries the cemetery buries, without contracts. Pre-launch entries live only in `src/harbour/data/prelaunch.json`.
  - `social-cards.json`: symbol and name per id for the edge social cards.
- Refresh those four together with `npm run sync:pharos-watch` ([sync runbook](../../../docs/pharosville/OPERATIONS.md#sync-pharos-watch-data)). `scripts/harbour/sync-check.mjs` (`npm run check:pharos-watch-sync`, in `validate:docs`) fails on structural or cross-file violations.
- The same sync refreshes `shared/data/dead-stablecoins.json`, the cemetery's retired coins, one level up.
- Do not add manual, on-chain, CMC, or DEX supply overrides. Primary supply is DefiLlama with the existing fallback path only.
- DefiLlama list endpoint `circulating` values are already USD-denominated; do not multiply them by price.
- If adding a data source, classification rule, or methodology semantic, coordinate with the host-repo source of truth before copying changes into this standalone app.

## Common Checks

- `npm run typecheck`
- `npm run build`
- `npm run check:pharos-watch-sync` when a synced catalog changes.
- `npm test`, which includes `shared/**/*.test.ts`. Shared tests must not depend on host-repo scripts, docs, generated files, or runtime services that are absent here.
