# PharosVille GitHub Media

Last updated: 2026-12-12

Use this file to keep GitHub, README, and social-preview media consistent.

## Current Assets

- OG card / README brand preview: `public/og-card.png` (1200×630), cropped from the Harbour key art (golden hour, the default heart framing) with a discreet PharosVille wordmark lockup (the corner mark's paper plaque, top left; U6). No other text, no readings or live numbers, no token or chain names. Regenerate it after the key art changes with `node scripts/harbour/render-og-card.mjs --base <dev server>` (the shared real-GPU capture; its byte ceiling is `scripts/perf/budgets.json` `media["/og-card.png"]`).
- First-paint poster and small-screen illustration: `public/harbour/poster-{960,1600}.{avif,webp}` (golden hour) and
  its night variant `public/harbour/poster-night-{960,1600}.{avif,webp}`, which the `/` Function names instead before
  first paint when the visitor's own hour is night (`functions/_poster.ts`).
- README product screenshot: `docs/pharosville/media/pharosville-desktop-shell.png` (1200px-wide Harbour view)
- Canonical app URL: `https://pharosville.pharos.watch/`
- Repository URL: `https://github.com/TokenBrice/pharosville`

## Repository Social Preview

Use `public/og-card.png` as the GitHub repository social preview. It is 1200x630 and already referenced by `index.html` Open Graph and Twitter metadata.

GitHub repository social previews are configured in the repository web UI:

1. Open repository Settings.
2. Open Social preview.
3. Upload `public/og-card.png`.
4. Save the change.

There is no stable public REST API for setting the repository social preview.

## README Product Screenshot

Capture it on the real GPU, never from a Playwright browser (`TESTING.md`):

```bash
npm run preview -- --url "http://localhost:5173/?t=18.5" --out outputs/media/harbour.png
magick outputs/media/harbour.png -resize 1200x -strip \
  docs/pharosville/media/pharosville-desktop-shell.png
```

Keep the corner mark in the shot; it is a product screenshot. Use `outputs/`
for scratch captures before promoting anything into docs.

## Provenance Rules

The key art is a real-GPU runtime capture of the classical harbour
(the original October 2026 capture used `shot.mjs` on the
heart view, `?t=18.5&season=summer&dews=CALM`, with the DOM overlay hidden so
only the canvas shows). The OG card is an offline crop and encode of it
(ImageMagick, pngquant). The posters, day and night, are rendered from the
current build and encoded by one script, which also fixes their framing (the
arrival registers the poster onto the live first frame through the same
preset) and encoder settings:

```bash
node scripts/harbour/render-posters.mjs --base http://localhost:5173
```

Regenerate both sizes after a change to the island, lighting or camera.
Use `--snapshot` with a local recording to keep the fleet and moon consistent
between the two views. Check both masters at full size against the live heart
view, including the unlit quay before the night arrival. Check all eight
encodes against `scripts/perf/budgets.json` and regenerate the OG card. Never bake numerical readings, token names
or chain names into promotional art, and keep the alt text saying
"Illustration, not live readings".

- Do not commit `test-results/`, `playwright-report/`, `dist/`, local env files, or scratch captures.
- Do not use generated remote URLs at runtime.
- Do not bake token names, chain names, or analytical labels into promotional
  world art.
- Prefer small, inspectable PNG/WebP assets for GitHub media.

## Validation

For media-only documentation changes:

```bash
npm run validate:docs
```

For app-shell or metadata changes:

```bash
npm run validate:changed
```
