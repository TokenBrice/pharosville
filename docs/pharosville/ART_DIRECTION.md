# The Harbour in PharosVille

Last updated: 2026-12-12

The scene is a working Ptolemaic port seen in miniature. From the opening
view a ship should pass between two recognizable silhouettes, the Pharos
and the terraced town. Keep the curved piers, the gap and the open water
that tells the eye where to follow a vessel. Inspecting a ship should feel
like placing a finger on a chart and opening its paper record.

## What the picture promises

| Look for | Read it as |
| --- | --- |
| Beam | Pharos Stability Index. Keep its passage clear of roofs and readable in fog. |
| Pale reef, distressed sails, list, checked flags | The Shoals hold observed depegs. Keep limestone quays visibly distinct from this water. |
| Swell | Off-peg share of tracked supply. Breaks are at 0.5%, 2% and 10%. |
| Weather, mast signals | Stress. The five highest eligible warnings use a cone, drum or both. A warning alone does not prove a depeg. |
| Fog and timestamp | Stale readings. Preserve nearby silhouettes and a continuous bank over distant water at every zoom. |
| Hull class, berth, sailing circuit | Size class, current location, simulated itinerary. A fallback berth implies no reported chain amount. Keep percentages of supply separate from approximate time alongside. |
| Linen-covered ships off the Bonded Warehouse | Tokenized funds in Reserve Anchorage, outside core totals. |
| Wreck Cove | The historical register. A missing observation never establishes a collapse. |

Use the dated record and ledger to resolve ambiguity, including missing and
partial observations. Keep the current and next stop legible without motion.
Leave the ship's rig clear when its record is open. Preserve focus indication
and a hover label for independent exploration. Recheck the keyboard path from
selection through the guide and back again. The shared wording lives in
`src/harbour/ui/facts.ts`.

## How to paint the day

- At noon save the palest turquoise for the Shoals. Keep the bottom visible
  in clear coves. Darker teal under masonry gives light hulls a clean edge.
- At 18:30 let direct sunlight warm limestone and tile. Keep reflected sky
  cool on shaded faces. The small green sail at the bend is a useful test of
  color separation. Look through dusk for sudden changes between keys.
- At night the beacon leads. Moonlight reveals canvas. Leave quiet intervals
  of dark water between occupied windows and lanterns. A reflection should
  never be easier to pick out than its ship.
- At dawn protect the peach disk and long blue shadows. Reserve the low
  angle for a postcard. Keep the opening camera high enough to locate the
  Shoals, separate the piers and register the poster. Start at the local hour.
- Time, seasons, ordinary sail movement and passing sunbreaks are decorative.
  Keep the sea, sky, shadow and stone in phase. Watch the foam and the last
  line of wet stone across several waves before adding any spray.

## Repeat the review

Use the local dev server and the hardware capture process in [TESTING.md](./TESTING.md).
The script runs the same headless GPU harness, pins the cloud seed, uses reduced
motion and verifies the postprocessing camera range at every viewpoint.

```bash
node scripts/harbour/review-scenes.mjs --out outputs/review-summer
node scripts/harbour/review-scenes.mjs --quality low --season winter --out outputs/review-winter
```

For a controlled comparison pass the same local golden API recording with
`--snapshot FILE` to both runs. A live fleet can change between captures.
Use `--only light` or `--only stale` to isolate one sweep. Review full frames
first, then the same scale crops. Keep captures and provenance in `outputs/`.

| Files in capture order | View |
| --- | --- |
| light, light-00 | Summer or winter noon, heart and overview |
| light-01, light-02 | 18:30 quay below the colonnade at 214 m, 22:00 heart |
| light-03, light-04, light-05 | 06:30 heart, 18:30 heart, 22:00 quay |
| stale, stale-00, stale-01, stale-02 | Forced stale at 22:00, beacon held at 200°, 1,000 → 150 → 650 → 1,000 m |

Also check motion at normal speed, the selected ship in shallow water, and
both 720×600 and 600×720 layouts. Run a separate quiet ten-minute watch.
Five-second recognition and comfort need human observation. Pixel error alone
cannot answer either question. Use [PRODUCT.md](../../PRODUCT.md) for the
questions and [CONTRACTS.md](./CONTRACTS.md) for the limits.

## Authorship

Keep the architecture, individually designed ships, terrain and contact
shading in the offline generators. Bake placement, paths and lamp anchors
together. Keep light, changing water, atmospheric depth and the fleet's
response to live readings in the browser. Check a single street at the
opening distance before extending a treatment to the whole town.

The first 12 parcels sit below the Ethereum colonnade. Keep both the
foreground awnings and the view through the roofs to the pine court.
Check that the walls meet the water, the stair stays clear and window
light lands on occupied buildings. The next district should have its own
roofline. Avoid repeating this court along the quay. Use the
[staged island build](../../scripts/harbour/blender/island/BUILD.md)
to check the meshes and regenerate the matching simulation cache.

The registered day and night references are [the golden-hour poster](../../public/harbour/poster-1600.webp)
and [the night poster](../../public/harbour/poster-night-1600.webp). Both use
the heart view. The night arrival deliberately precedes the decorative lamp
wave. Regenerate with `node scripts/harbour/render-posters.mjs --base http://localhost:5173`
after checking the camera, sky and lighting together. See [GITHUB_MEDIA.md](./GITHUB_MEDIA.md)
for provenance. The illustrated readings in these posters are pinned.
