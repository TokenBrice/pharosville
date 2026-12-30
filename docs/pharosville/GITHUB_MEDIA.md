# PharosVille GitHub Media

Last updated: 2026-12-30

Use this file to keep GitHub, README and social-preview media consistent.

## Current assets

| Asset | File | Made by |
| --- | --- | --- |
| OG card, README brand preview, GitHub social preview | `public/og-card.png` (1200×630) | `scripts/harbour/render-og-card.mjs`: a crop of `public/harbour/poster-1600.webp` with the corner mark's paper plaque, top left |
| First-paint poster, golden hour | `public/harbour/poster-{960,1600}.{avif,webp}` | `scripts/harbour/render-posters.mjs` at `t=18.85` |
| First-paint poster, night (named by `functions/_poster.ts` when the visitor's own hour is night) | `public/harbour/poster-night-{960,1600}.{avif,webp}` | the same script at `t=22` |
| README product screenshot | `docs/pharosville/media/pharosville-desktop-shell.png` (1600×1000) | `npm run preview`, below |

## Regenerate the posters and the OG card

After a change to the island, lighting or camera, render the posters first: the
card is cropped from them. Both scripts use the shared real-GPU capture.

```bash
node scripts/harbour/render-posters.mjs --base http://localhost:5173
node scripts/harbour/render-og-card.mjs --base http://localhost:5173
```

The poster script fixes the framing (the arrival registers the poster onto the
live first frame through the same preset) and the encoder settings; it needs
`avifenc`, `cwebp` and `magick`. The card script needs `pngquant` and `oxipng`.
Pass `--snapshot` with a local recording to the poster script to keep the fleet
and moon consistent between the two views. Check both masters at full size
against the live heart view, including the unlit quay before the night arrival,
and check every encode against `scripts/perf/budgets.json`.

## Repository social preview

Upload `public/og-card.png` by hand in the repository's Settings → Social
preview; there is no stable public REST API for it. `index.html` already
references the same file in its Open Graph and Twitter metadata.

## README product screenshot

Capture it on the real GPU, never from a Playwright browser
([TESTING.md](./TESTING.md#looks-and-frame-time-real-gpu-only)):

```bash
npm run preview -- --url "http://localhost:5173/?t=18.85" --width 1600 --height 1000 --out outputs/media/harbour.png
pngquant --force --strip --output docs/pharosville/media/pharosville-desktop-shell.png outputs/media/harbour.png
```

Keep the corner mark in the shot; it is a product screenshot.

## Provenance rules

- Key art is a real-GPU capture of the current build with the DOM overlay hidden.
- Never bake numerical readings, token names, chain names or analytical labels
  into promotional art. Keep the alt text saying "Illustration, not live readings".
- Do not use generated remote URLs at runtime.
- Capture into `outputs/`; do not commit scratch captures or test output.
- Prefer small, inspectable PNG/WebP assets.

Validate media-only documentation changes with `npm run validate:docs`, and
app-shell or metadata changes with `npm run validate:changed`.
