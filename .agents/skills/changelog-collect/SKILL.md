---
name: changelog-collect
description: Use Git history to write PharosVille changelog entries, release notes, or version summaries. Follow the protected release.yml workflow for versioned releases.
---

# Collect changelog notes

## Choose the range

Check the working tree, the newest entry in `CHANGELOG.md` and the release
history before editing.

```bash
git status --short
git tag --sort=-creatordate | head -40
git log --date=short --pretty=format:'%h%x09%ad%x09%s' <range>
git show --stat --find-renames --format=fuller <hash>
```

Use the requested range first. Otherwise start after the last recorded changelog
boundary or the latest applicable release tag and end at `HEAD`. If neither
exists, state which recent commits you chose and why. Read the diffs behind
ambiguous or risky claims.

## Write the entry

Treat `CHANGELOG.md` as authoritative. Use `## Unreleased - Title` until a
version and date are confirmed. Never invent either.

- Lead with a one-sentence summary and cite the commit range or representative hashes.
- Group changes by theme in three to six bullets. Describe what readers can see
  or do, including improvements to accessibility, performance or reliability.
- Omit routine asset, lint, planning and formatting changes. Label test-only
  work as validation when it matters to release confidence.

## Prepare and check a version

For a release PR, use `## vX.Y.Z - YYYY-MM-DD - Title` in newest-first order.
Register the version and update `PHAROSVILLE_LATEST_VERSION` in
`src/content/pharosville-version.ts`. Run `npm run check:release-contract`,
then `npm run docs:runtime-facts`. Review the generated changes to
`docs/pharosville/RUNTIME_FACTS.md` and commit all three files together.
Run `npm run typecheck` for TypeScript changes.

Check every edit with `git diff --check` and the smallest relevant tests.
Follow `docs/pharosville/RELEASES.md` for `npm run validate:release` and
publication. Only `.github/workflows/release.yml` creates the semantic tag
and GitHub Release after a successful `main` deploy. Never create either
manually or report draft notes as published.
