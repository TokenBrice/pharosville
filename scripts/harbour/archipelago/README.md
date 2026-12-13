# Archipelago v3

Run from the repository root with the locked Node dependencies installed.

```sh
npm run world:build -- --out outputs/archipelago-preview
npm run world:check -- --stage outputs/archipelago-preview
npx vitest run --config scripts/harbour/archipelago/vitest.config.ts
npx tsc --noEmit
```

Use a new, empty directory for each build. The local Vitest config includes
this offline suite because the application projects exclude scripts.
The preview mirrors the install paths. The PNG source lives under
`assets/harbour/` for the existing compression check. The lossless WebP,
three GLBs and gzip siblings, light pools, fairways and BVH live under
`public/harbour/`. Layout and simulation seeds live under `src/harbour/data/`.
PNG row zero faces south. The simulator reads flipped rows from the north.
Fairways store distance divided by 48 m, contour phase repeating every
12 m, squared falloff and harbour coverage. Preserve RGB at zero alpha.

The content digest covers the layout, simulation answers, algorithm metadata
and all asset hashes with the digest and derived seed key blanked to avoid
recursion. The install manifest also hashes the final serialized files.
Elapsed times stay out of both hashes.

## Phase 1C cutover

Keep the preview for rollback. Stop parallel writers and readers during
cutover. Each file switches by atomic rename and the manifest switches
last. Multiple directories cannot switch in one filesystem operation.

```sh
npm run world:publish -- --stage outputs/archipelago-preview
# To revert that publication before making subsequent edits
npm run world:rollback -- --stage outputs/archipelago-preview
```

Publication revalidates the build, verifies the original installed hashes,
and preserves prior bytes in `previous/`. Rollback verifies the backup and
refuses to replace intervening edits. Use a fresh preview after rollback.
