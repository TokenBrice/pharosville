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

## Cells, BVH and civic seats

Each cell GLB (`archipelago-west`, `-east`, `-outer`) holds up to six
single-primitive meshes, one node each, named `${cell}_terrain`, `_arch`,
`_foliage`, `_lantern_emissive`, `_ornament` and `_window_emissive`; mesh and
node extras carry `{ woodblock: kind }` for `classifyWoodblockMesh`
(`_ornament` is kind `arch`, `_window_emissive` kind `emissive`, which the
renderer's name match gives the "window" role, at most 0.35 on the Night
Luminance Ladder). Attributes are POSITION,
NORMAL, linear `COLOR_0` (alpha = baked AO in [0.30, 1]) and `_OBJECTID`, a raw
unnormalized UNSIGNED_BYTE constant per authored object in [8, 250]. The
lantern primitive's emissive factor is `#ffe7ab`. The pipeline is `weld()`,
`quantize()` (16-bit positions, 10-bit colour) and `meshopt()` with every
extension registered; the three GLBs together stay under 900 KiB and pass
gltf-validator with zero errors, and each `.glb.gz` round-trips exactly.

AO is a horizon bake on ONE global 1 m height grid of all solid triangles,
indices clamped to [0, n - 1], so the Heptastadion shades both shores.
`occlusion.bvh` holds only the solid `_terrain` and `_arch` triangles
(foliage, lanterns, ornament and windows never steal picks), under 550 KiB.
Fine carving (balustrades, voussoirs, corbels, cages, mullions) goes to
`_ornament` so it renders as stone and lacquer without paying BVH bytes. The checker compares it with the
decoded render triangles, probes the 40 m crown, the piers, the open span and
all 20 Shoals sightlines, and converts linear `COLOR_0` to sRGB before the
Rule of One Scarlet test.

Civic GLBs load 1:1 with local +Z as the front. Every plot carries the exact
`public/harbour/civic/manifest.json` footprint and sits flush on a stepped
ashlar plinth on its Acropolis tier (crown 34, upper 21, lower 11, quay 2.4),
its own Keeperslog shelf (14) or its outer-island office terrace (4.4); no
footprint overlaps another or the water. The Pharos crag rises in graded
basalt cleavage cliffs to a stepped, chamfered limestone crown flat at 26 m
across its 52 m seat (`platformSize` 52) for the 46.4 m Pharos v3 plinth
(51.2 m over its buttresses); a stone stair descends to the Keeper's Log
ledge. Below the unchanged plateau and coast perimeter the crag steps down in
three columnar basalt benches (`CRAG_BENCHES`, 6-8 m apart on the tall faces)
with fluted step-backs and buttresses, a dark sea-notch on the south-west face
(`SEA_NOTCH`) and a stepped limestone jetty with a bollard (`CRAG_JETTY`).

The Acropolis reads as inhabited: a battered, banded pylon gateway (`PYLON`)
before the grand stair, blind arcades with cedar shoji bays on every long west-
and south-facing cliff (some lit on `_window_emissive`, the rest dark slate),
a papyrus-capital stoa (`STOA`) and 2-3 cedar stilt pavilions
(`STILT_PAVILIONS`) over the Red Passage's eastern quay. The compiler builds no lighthouse or civic duplicates.

## Landscape, flora and the waterline frame

The Stroll Garden climbs in curving mossy tiers (2.5, 6, 11 and 15 m) with
limestone curbs on their open edges, basalt overhangs around the Koi Lagoon,
a stepped basin rim, a dark basalt waterfall ledge, gravel paths
(`GARDEN_PATHS`: pavilion to pond to the bridge stair), a curved cedar
footbridge with Bengara rails, a lantern walk and a waterside pavilion.

The Heptastadion is a two-tier Ptolemaic aqueduct arcade of seven arches:
three shore bays (`ARCADE`) each side of the certified 80 m main span (40 m
crown, `ARCH_RIBS` and the seven `LANTERN_STATIONS` unchanged) with upper-tier
openings, limestone and ochre voussoirs, spandrel medallions, battered
faceted cutwater piers on salt-dark stepped toes, string courses and lotus
corbels, deeper cedar coffers, entrance pylons, a 2.2 m Bengara balustrade
(`BALUSTRADE`: double handrails, posts every ~2.2 m, brass caps) on both
sides and 1.35 m scalloped brass lantern cages (`LANTERN_CAGE`) around
emissive glass. Niwaki pines, almonds, cypresses and autumn clusters (all
`_foliage`, never in the BVH, planted by `emitFoliage`, the hook later seats
replace) must shade at least 36% of the raw island ground (`CANOPY_MIN`):
open lawns, paths and courts are left bare on purpose.

Hero niwaki (`HERO_BEARINGS`, 1.4-1.85x a common pine's spread) lean seaward
off the Pharos crag's east and north ledges, the Stroll Garden promontories and
each outer island's headland, tiered needle shelves reaching over the cliff
walls, each with an almond in blossom behind it; the lattice keeps clear of
their trunks. The Acropolis forum (`FORUM`) dresses the open upper terrace
east of the Customs crown: three stepped ashlar courses (ochre and limestone
bands), a sunken reflecting basin under stepped limestone coping, low garden
parapets, a stoa, a Mint-side lawn parterre and 12 olive/cypress planters;
`checkForum` keeps all of it at least 1 m off every civic plinth.

The Shoals rim carries nine low basalt reef stacks (`REEF_STACKS`, 1.8-4.8 m)
on its far arc only. They are land in the coast SDF (swash-lapped) and solid
terrain in the BVH; `checkReefStacks` keeps each 6 m beyond every Shoals hull's
swing envelope and every fairway edge, and under every passage sightline.

`checkWaterline` certifies the `waterline` preset at 16:10: the whole Pharos
(seat to statue) projects inside NDC x in [-0.82, 0.82], y in [-0.85, 0.56]
from a boat's eye 2-12 m above the water, the arch crown frames the top of the
frame right of centre (NDC y 0.78-0.95), the soffit rib keeps at least
`WATERLINE_HEADROOM` (12% of the frame height) of open sky above the statue's
zenith ray, the lower-right quarter is open water, the eye sees the tower,
lantern and Red Passage water unobstructed, and the rig's 3 m boom sweep is
clear. The arch soffit's limestone ribs and cedar coffers are framed by carved
Bengara trim bands (margins and coffer reveals).

Niwaki pads are domed `NIWAKI_DOME` (1.6x) deep with a shaded hanging belly
(`NIWAKI_BELLY`) that shares the crown's rim vertices, on trunks `NIWAKI_TRUNK`
(1.35x) sturdier; pines over 8.5 m add an overlapping lower skirt tier. The
cell GLBs stay at least 120,000 B under `GLB_BUDGET` (900 KiB), headroom
reserved for the botany seat.

The Far Ports anchor in three coves (`FAR_COVES`: west, centre and east,
staggered in depth) packed centre-out on swing disks (`farRadius`), with a
gated approach and convex-hull zones. `checkFarPorts` requires each cove to
hold at least a fifth of the hulls and at least 35% of the horizon arc seen
from the passage to stay open water (`FAR_OPEN_MIN`).

Arbitrum's inner finger keeps a 46 m run and its cove sits 12 m further
south-west, so neither the finger nor its hulls reach the 600x720 portrait
landing frame (the offline suite checks it).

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
