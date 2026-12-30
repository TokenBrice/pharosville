# The Harbour in PharosVille

Last updated: 2026-12-30

The Harbour is printed as a **woodblock**: an Edo-style colour print of the
Middle Sea, with the Pharos of Alexandria at its centre. The v3 world is the
**Eight Ports of the Middle Sea** — Ethereum's home harbour under the Pharos and
seven outer chain islands (Tron, Solana, Base, Arbitrum, BSC, Polygon,
Hyperliquid), each with its own Blender port monument — joined by the
Heptastadion and the open water of the Red Passage. From the opening view a
ship should pass between two recognizable silhouettes, the Pharos and the
terraced home port. Inspecting a ship should feel like placing a finger on a
chart and opening its paper record.

## The press

Every solid is cut and inked by the same press (see
[ARCHITECTURE.md](./ARCHITECTURE.md#woodblock-mrt-press)): flat pigment planes,
Prussian-ink keylines that swell in shadow and break into gold on sunlit
crests, washi tooth over the whole sheet. Keep the press unified:

- **Secondary solids are MRT writers.** People, props, civic details and
  harbour furniture use `mats.kit()`, `chainedKitMaterial()` or
  `woodblockSolid()` so they get the same pigment, ink and keylines as the
  cells. A solid that misses the press reads as a pasted-on render.
- **Light is a Pass-B overlay.** Fire, lamp glows, wakes and lettering are
  additive or transparent overlays printed over the inked plate, never keylined.
- **Palette and moods.** `WOODBLOCK_MOODS` in
  `src/harbour/world/woodblock-palette.ts` holds the seven keys — dawn, noon,
  dusk, blueHour, night, storm, stale — for ink shadow, cool shadow, sun plane, paper
  highlight, sky zenith and horizon, sea deep and mid, contour cream. Change
  pigment there, not per material.
- **One horizon.** The sky is one dome with one unified horizon haze; the sea,
  cells and monuments fade into the same band. No legacy cloud cards or
  per-object fog.
- **One Scarlet.** The scarlet alarm band (350°–30°, saturation ≥ 0.55) is
  reserved for distress: the Shoals' flags and danger cues. Liveries, flora and
  decoration stay outside its guard band (`src/harbour/fleet/livery.ts`);
  chroma lifts that would cross it are refused.

## What the picture promises

| Look for | Read it as |
| --- | --- |
| Beam and the Pharos lens | Pharos Stability Index. The PSI glass stays legible below the beacon; the beam fades continuously with the score and keeps its passage clear in fog. |
| Pale reef, distressed sails, list, scarlet flags | The Shoals hold observed depegs. |
| Swell | Off-peg share of tracked supply. Breaks are at 0.5%, 2% and 10%. |
| Weather, mast signals | Stress. The five highest eligible warnings use a cone, drum or both. A warning alone does not prove a depeg. |
| Lightning | DEWS Warning/Danger only: one synchronized strike — bolt, cloud flash, world flash and thunder — with at most one re-strike, none under reduced motion. |
| Sumi fog and timestamp | Stale readings. Fog flattens into bokashi planes; the Pharos and the PSI beam stay clear. |
| Hull class, berth, sailing circuit | Size class, current location, simulated itinerary. A fallback berth implies no reported chain amount. |
| Linen-covered ships in Reserve Anchorage | Tokenized funds, outside core totals. |
| Wreck Cove | The historical register: 135 wrecks (92 dead coins, 43 frozen). Each wreck's form follows its cause family — spiral, exploit, counterparty, run, wind-down, decree. A missing observation never establishes a collapse. |

Use the dated record and ledger to resolve ambiguity, including missing and
partial observations. Keep the current and next stop legible without motion.
Leave the ship's rig clear when its record is open. Preserve focus indication
and a hover label for independent exploration. The shared wording lives in
`src/harbour/ui/facts.ts`.

## How to paint the day

- **Noon.** Save the palest turquoise for the Shoals. Darker teal under masonry
  gives light hulls a clean edge.
- **Dusk.** Let the apricot sun set in the saddle and run liquid gold down the
  Red Passage. Keep shaded faces cool. Watch for sudden changes between keys.
- **Night.** The beacon leads. Moonlight reveals canvas. Leave quiet intervals
  of dark water between lit windows and lanterns.
- **Dawn.** Protect the peach disk and long blue shadows.
- **Shadows.** The key light's shadow map is capped to the close view and
  fades out with distance, so far water and islands stay flat print rather than
  aliased shadow.
- **Reflections.** Sail reflections are smeared woodblock bars under each hull
  that ride the same swell as the sea surface; a reflection must never be easier
  to pick out than its ship, and a hidden hull leaves none.
- Time, seasons, ordinary sail movement and passing sunbreaks are decorative.
  Keep the sea, sky, shadow and stone in phase.

## Arrival

The registered poster is the first image a visitor sees. It crossfades into
the live world over **500 ms**, registered against the world frame beneath it,
so the print appears to settle rather than swap. The night arrival deliberately
precedes the decorative lamp wave. Flora, ground cover and port monuments may
join after the fleet; they must never change the opening composition.

The registered day and night references are [the golden-hour poster](../../public/harbour/poster-1600.webp)
and [the night poster](../../public/harbour/poster-night-1600.webp). Both use
the heart view. Regenerate with
`node scripts/harbour/render-posters.mjs --base http://localhost:5173` after
checking camera, sky and lighting together. See [GITHUB_MEDIA.md](./GITHUB_MEDIA.md)
for provenance. The illustrated readings in these posters are pinned.

## Repeat the review

Use the local dev server and the real-GPU capture process in
[TESTING.md](./TESTING.md); never judge the picture from a Playwright browser.
`scripts/harbour/review-scenes.mjs` runs fixed viewpoints through the same
headless GPU harness:

```bash
node scripts/harbour/review-scenes.mjs --out outputs/review-summer
node scripts/harbour/review-scenes.mjs --only light --season winter --out outputs/review-winter
node scripts/harbour/review-scenes.mjs --quality low --only stale --out outputs/review-stale
```

For a controlled comparison pass the same golden API recording with
`--snapshot FILE` to both runs. Review full frames first, then same-scale crops.
Also check motion at normal speed, both 720×600 and 600×720 layouts, and a quiet
ten-minute watch. Five-second recognition and comfort need human observation.
Use [PRODUCT.md](../../PRODUCT.md) for the questions and
[CONTRACTS.md](./CONTRACTS.md) for the limits.

## Authorship

The archipelago compiler (`scripts/harbour/archipelago/`) owns the three world
cells, fairways, flora, ground cover, occlusion BVH and port plazas. The Blender
sources under `scripts/harbour/blender/` own the Pharos, civic kit, hulls,
wrecks and port monuments. Preserve their manifests and the authored collision
envelopes.
