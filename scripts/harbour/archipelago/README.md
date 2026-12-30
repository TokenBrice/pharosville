# Archipelago v3

Run from the repository root with the locked Node dependencies installed.

```sh
npm run world:build -- --out outputs/archipelago-preview
npm run world:check -- --stage outputs/archipelago-preview
npx vitest run --project archipelago
npm run test:world
npx tsc --noEmit
```

Use a new, empty directory for each build. The root `vitest.config.ts` includes
the `archipelago` project (run by `npm test` against the committed world);
`npm run test:world` (`--project world-compile`) runs the full fresh compile,
manifest equality, tamper rejection, and install/rollback checks.
The preview mirrors the install paths. The PNG source lives under
`assets/harbour/` for the existing compression check. The lossless WebP,
three GLBs and gzip siblings, the instanced flora and ground-cover tables,
fairways and BVH live under `public/harbour/`. Layout and simulation seeds live under `src/harbour/data/`.
PNG row zero faces south. The simulator reads flipped rows from the north.
Fairways store distance divided by 48 m, contour phase repeating every
12 m, squared falloff and harbour coverage. Preserve RGB at zero alpha.

## Cells, BVH and civic seats

Each cell GLB (`archipelago-west`, `-east`, `-outer`) holds up to seven
single-primitive meshes, one node each, named `${cell}_terrain`, `_arch`,
`_foliage`, `_lantern_emissive`, `_ornament`, `_window_emissive` and `_relief`;
mesh and node extras carry `{ woodblock: kind }` for `classifyWoodblockMesh`
(`_ornament` is kind `arch`, `_relief` kind `terrain` but outside the BVH (Wreck
Cove's submerged shelf and drowned skirts: the runtime ground service still
reads it), `_window_emissive` kind `emissive`, which the
renderer's name match gives the "window" role, at most 0.35 on the Night
Luminance Ladder). Attributes are POSITION,
NORMAL, linear `COLOR_0` (alpha = baked AO in [0.30, 1]) and `_OBJECTID`, a raw
unnormalized UNSIGNED_BYTE constant per authored object in [8, 179] (180-249 are
the fleet's). The
lantern primitive's emissive factor is `#ffe7ab`. The pipeline is `weld()`,
`quantize()` (16-bit positions, 10-bit colour) and `meshopt()` with every
extension registered; the three GLBs together stay at least `GLB_HEADROOM`
(120,000 B) under `GLB_BUDGET` (900 KiB) and pass gltf-validator with zero
errors, and each `.glb.gz` round-trips exactly.

AO is a horizon bake on ONE global 1 m height grid of all solid triangles,
indices clamped to [0, n - 1], so the Heptastadion shades both shores, times a
short-range contact pass (`bakeAO`'s `near` soup and `AOContact` discs): a 0.5 m
grid of the terrain, arch, relief and ornament surfaces plus every flora trunk
darkens a vertex by up to 34% where stone, a wall, a stair or a trunk rises
0.5-2.5 m beside it (wall feet, inner stair corners, boulder crevices, the turf
round trunks); a 0.45 m rise allowance keeps gentle slopes and open lawns at 1.

Smooth skin, coarse core. Coasts, terrace rims, the Crag's skirts and the outer
islands' crowns are resampled on chord-scaled Hermite splines (`splineRings`,
~4.2-4.4 m stations, the Stroll Garden's summit octagon included) and the
mesher averages vertex normals across folds under `SMOOTH_CREASE` (0.92 rad)
per `_OBJECTID` (`smoothNormals`), so coping lips, risers and treads stay
crisp. The visible fine surface goes to `_relief` (outside the BVH): the rolling
Steiner lawns (`Mesher.lawn`, `LAWN_PITCH` 5.6 m, 0.25-0.6 m mounds and swales
faded level 0.8-8 m from paths, curbs, stairs, lamps, boulders, the pavilion
and the waterfall), the outer islands' beaches, skirts and slopes, the Koi
Lagoon's feathered moss/gravel rim and Wreck Cove's dense skin, each over a
flat or coarse collision core in `_terrain` a few centimetres below. Each outer
island's slope skin is the barycentric subdivision (`subdivide`, 1-3 cuts by
band width) of its own core triangles with per-vertex archetype tone (green,
stone or toe by steepness and shore distance, never per-triangle flips), its
interior heights clamped to `OUTER_DROP` (0.12 m, the core's drop) below and
`OUTER_BUMP` (0.55 m) above the core plane and its straight edges on it, so no
crack opens and no core pokes through; masonry, risers and quay paving keep
crisp per-face pigments. Steep natural quads (rise / run over `CLEAVE.steep`,
the sea cliffs) subdivide at least twice and cleave into flat facets: their new
stations stand on oblique cleavage planes 0.04-0.55 m over the core (`CLEAVE`,
biased up into ledges), so the skin never sinks under the core. Ortygia's
obsidian cliffs are natural ground too, climbing to a narrow bench at ring
`ORTYGIA_BENCH.cliff` (0.925) under the parapets; Samothrace's cone breaks above
its first tread into flat treads behind riser pairs (`POLY_TERRACE`, at most
2.4 m), each tread level with the summit plaza's embankment at its inner lip so
the embankment never rounds it off, alternate riser quads a Hellenistic
polygonal-masonry face of two rusticated blocks on a bent joint `POLY_PROUD`
proud of the core (never ishigaki), the rest crisp two-stone ashlar. A 3 m
processional stair (`plazaStair`, `PLAZA_STAIR`: one sawtooth ribbon, risers at
most 0.45 m, treads draped on the skin) climbs from every outer office to its
monument's top course, Hyperliquid's included. Under every toe the solid shore is the beach fan 0.12 m
lower and, where the toe stands a metre or more over the sea, the skirt's face
above the sea (`Mesher.clipTri`); the Stroll Garden's beach and lagoon rim
carry their own solid courses under the skin. Each monument plaza steps into
its hillside in up to three battered 1.1 m courses over a battered glacis
(`plazaFill` grades the slope rings up to it). `Ground.seat` (the visible skin
over bare, unbuilt terrain) seats trees, houses, lanterns and contact AO;
`Ground.bare` only gates. The BVH keeps only the core: 16,143 solid triangles,
372,514 B (quantised v2), under the median-split BVH's 16,384-triangle node step (4,095 nodes).
The Stroll Garden's retaining walls are
battered ishigaki (`tierPlan`/`tierDraw`: the dressed foot stands 0.6-1.1 m
proud of the lip, natural runs lean less) under a bevelled moss shoulder and a
projecting limestone coping curb (`_ornament`), clipped clear of every flight
landing and closed by end caps; its flights vary tread widths and stones with
stone cheeks capped at the top. Stratified `iwakura` outcrops (1-3 split
slabs of `IWAKURA_FACETS` sides, `_ornament`, after `slab()` in
world/garden/grove.ts) anchor the terrace corners, flight cheeks, the
dressed-to-basalt wall transitions and each outer island's headland, and stand
in groups where the garden gathers: the waterfall's shoulders on its lip
(`FALL_SHOULDER`), its flanks and plunge pool, and the Koi Lagoon's north bank
(each stone with a low companion slab).
`occlusion.bvh` holds only the solid `_terrain` and `_arch` triangles
(foliage, lanterns, ornament, windows and relief never steal picks), at least
`BVH_HEADROOM` (100,000 B) under its 550 KiB budget. It is the quantised v2
layout (`src/harbour/engine/bvh.ts`, FORMAT_VERSION 2): a 40 B header (magic,
version, node and triangle counts, float32 frame origin and per-axis step,
step = span / 65535), 20 B nodes (u16 min floored and max ceiled from the
unsnapped source bounds in decoded float32 space, so every decoded node box
contains its exact source box with no inward shrink; i32 child-or-first, u16
count) and 18 B triangles (9 rounded u16). A decoded grid line is its own floor
and ceiling, so a decoded v2 BVH re-encodes to identical bytes; v1 (float32)
files still decode. `deserializeOcclusionBVH` validates both versions before
returning: finite ordered boxes and triangle corners, positive finite v2 steps,
in-range child pairs and leaf triangle ranges, and a single-parent acyclic tree
reaching every node.
Fine carving (balustrades, voussoirs, corbels, cages, mullions) goes to
`_ornament` so it renders as stone and lacquer without paying BVH bytes. The checker compares it with the
decoded render triangles, probes the 40 m crown, the piers, the open span and
all 20 Shoals sightlines, and converts linear `COLOR_0` to sRGB before the
Rule of One Scarlet test. Separately, `checkSkinParity` holds the visible
ground (terrain + relief + arch) against the BVH: on a 1.9 m grid every land
point above `PARITY_WATER` (0.8 m) has solid ground under it, at most
`PARITY_SINK` (0.9 m) below the skin and at most `PARITY_POKE` (0.25 m) through
it, and oblique rays aimed at every island's coast from 8 bearings meet solid
ground within `PARITY_OBLIQUE` (1.6 m) of the visible hit (wall edges, creases
and slope-grazing sight lines exempt).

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

## Wreck Cove

`cove.ts` authors Wreck Cove as pure geometry the mesher and the layout share.
It is a dark-basalt horseshoe headland in archipelago-west, centred on
(-480, -55), with its bay (100 m waterline radius) opening east. The
headland's visible skin is a dense `_relief` heightfield (`skinGrid`, 118
columns by 11 rings with a crag line between the memorial ridge and the crest,
horn tips rounded, sand grading to basalt per vertex) over a coarse solid
`_terrain` core (`coreColumns`: every third column and the horn tips, plus any
column whose absence lets the core poke through the skin or sink more than
`CORE_SINK` (0.8 m) under it, ~68 of 118; `CORE_DROP` 0.4 m under the skin and
never below the waterline), running from the waterline through the strand, the
wrack line, the memorial ridge (2.3-2.65 m), the irregular crag breaks and the
~9.5 m crest down to the outer cliff toe. The crescent leans (`COVE_LEAN`: a
first and a phased second harmonic of the bearing on its waterline, width and
crest, zero on the bay's axis), the north arm a little fuller, broader and
higher. Fourteen solid basalt outcrops (`COVE_BOULDERS`) break the crag line,
crown the two bluff jaws and mark the two rocky pine pockets at the crag foot
(`COVE_PINE_POCKETS`: `POCKET_PINES` wind-bent pines each, the only cove trees
under the crest). The
six sea stacks (`COVE_STACKS`, 7-13 m) are solid `_terrain` from the toe at the
waterline up (one two-tone wall band and a fanned crest cap each, ~126
triangles, ~7 KB of BVH), so camera collision and picking meet them; the
submerged sand shelf (-1.5 m) under the bay and every drowned skirt (headland
and stacks) are `_relief`. `CoveGround` reads that same triangle soup (solid and
relief), so the layout's heights are the mesh's. The zone polygon (`coveZone`)
runs 10 m off the outer cliff toe and swells round the two stacks off the
western cliffs, (-612, -149) and (-629, 4), so every stack lies in it; those two
keep their charted water whatever the lean (`coveStackCentre`).

`composeCove` lays out the cove's contents:

- `COVE_SLOTS` (135) ranked wreck slots for the merged cemetery register
  (92 dead + 43 frozen), ranks 1-5 being its $1B+ heroes as great hulks
  (BUSD, UST, MIM, FEI, USDN), with the first two on the strand and the rest
  in the shallows.
- The mid ranks on the strand and the inner shelf.
- The tail in four boneyards: the north and south strand ends, the drowned bar
  on the south shelf, and a ring of six rib cages half-sunk mid-shelf; the
  overflow anywhere on the shelf out to the jaws. In the 25 added ranks past
  110, the 2-mod-6 mast-stump slot becomes a `wreck_dinghy` at 0.58 so ranks
  134-135 fit clear of every neighbour.
- The 20-post memorial arc on the ridge.
- Fourteen `wreck_cove_*` props, including the warden's hut and the lifeboat
  station, both lit.

Every slot keeps `COVE_GAP` (0.6 m) clear of every other across every form its
coin may take: cause family, the hero rule and the largest spread, using the
measured kit plans `KIT_PLAN` in `src/harbour/fleet/wreck-forms.ts`. Past the
memorial ranks every wreck wears its own epitaph post (the kit's `epitaph`
node, origin per kit in `public/harbour/kit/manifest.json`; its 1.1 x 0.34 m
board at 1.12-1.52 m and its lantern at `epitaph_light`). The composer poses
that post as the runtime does (`pieceY`, `epitaphPose`: rest height, kit +x
along the heading, scaled) for every form and spread and refuses a candidate
whose board edges come within `BOARD_CLEAR` (0.05 m) or lantern within
`LAMP_CLEAR` (0.15 m) of the ground; a sand position may try the post turned
square to the bay before it moves on. `checkWreckCove` proves the rest:

- the gaps between slots;
- every sand wreck's runtime resting height is at least -1 m;
- every water wreck lies on the shelf: centre and footprint corners all on the
  cove's mesh (never `-Infinity`), at most -0.5 / -0.3 m and above
  `SHELF_FLOOR` (-6 m, the composer's own bound);
- every slot's own post clears the ground in every form, and the shipped
  register as the runtime stages it (`registerPosts`, mirroring
  `wreck-cove.ts` `authoredCove`: rank, hero / cause form, tier spread) has all
  135 boards and lanterns above it (reported as `boardLow` / `lampLow`);
- the posts stand at 1.2 m or higher;
- the lifeboat slip reaches the sea;
- the register fits the layout's assumptions (at most `HERO_SLOTS` heroes, no
  decree coin in the tail outside the merged peak-cap `DECREE_RANKS`);
- the headland, its stacks and every slot stay clear of the fairways, the
  other islands and the Shoals' sightlines (`ringGap` returns 0 for any two
  crossing edges, so an X with every endpoint far off still fails).

The cove is not grove ground: canopy coverage skips it, and a few pines hold
its crest.

## Ground cover

`groundcover.ts` writes `archipelago-groundcover.bin` (HBGC v1, the runtime's
`decodeGroundCover` format: 32 B header,
7 x 4 u16 cumulative strata, 12 B/anchor planar delta streams, Morton order per
stratum). It reads the finished ground: a 0.5 m top-surface grid of every
terrain and relief triangle (height, smooth normal, `COLOR_0` and its baked AO;
built and carved buckets stamped as blockers). Features first: karikomi maquis
mounds along the battered wall feet (the build fails under 50% of wall-foot
stations hugged) and round every boulder and iwakura, fern pockets round trunks
and stair cheeks, scree at wall corners and path edges, iris/reeds round the
Koi Lagoon; then a jittered 2.1 m fill classed by the ground's colour (sward,
moss included: grass and sparse flowers; earth: maquis, scree, grass; sand, a
mid-grey shingle and the first 6 m above every strand: coastal rosettes;
basalt: scree), weighted towards the Stroll Garden and capped per archetype
(`GC_CAPS`). No wildflowers grow in Wreck Cove, and the Stroll Garden's strands
stay raked sand: their coastal tufts only on the turf verge above them. Clusters only spread where
the ground stays on the anchor's tangent plane. Flowers use only the broom,
rockrose and thyme variants (`FLOWER_VARIANTS`, never the runtime's poppy band:
Rule of One Scarlet). `checkGroundCover` parses the file with the runtime
decoder and keeps every expanded instance on land, off civic plots and
monument plazas, within `GROUNDCOVER_SEAT` of the visible ground and free of
scarlet. Today: 6,210 anchors (10,020 instances), 74,608 B.

## Landscape, flora and the waterline frame

The Stroll Garden climbs in curving mossy tiers (2.5, 6, 11 and 15 m) with
limestone curbs on their open edges, basalt overhangs around the Koi Lagoon,
a stepped basin rim on 56 segments (`KOI_SEGMENTS`), a dark basalt waterfall
ledge, gravel paths (`GARDEN_PATHS`: the main walk resampled on a Catmull-Rom
spline from pavilion to pond to the bridge stair, `openSpline`, and a branch
leaving it tangent with its corners blended into the main strip), a low
ishibashi slab bridge (`ISHIBASHI`: five straight cedar-decked slabs on four
quiet limestone piers, no lacquer), a lantern walk and a waterside cedar
pavilion with a small warm paper lantern hung inside under its straight eaves
(`PAVILION_LANTERN`). No Bengara touches the garden or the causeway.

The Heptastadion is a two-tier Ptolemaic aqueduct arcade of seven arches:
three shore bays (`ARCADE`) each side of the certified 80 m main span (40 m
crown, `ARCH_RIBS` and the seven `LANTERN_STATIONS` unchanged) with upper-tier
openings, limestone and ochre voussoirs stepped +-`VOUSSOIR_STEP` (0.06 m) so
their radial joints read, an extrados held `ARCHIVOLT_CAP` under the deck,
spandrel medallions, battered faceted cutwater piers on salt-dark stepped toes,
a 0.28 m projecting limestone belt course under the parapet (`BELT`), string
courses and lotus corbels, deeper cedar coffers, entrance pylons, a 2.2 m cedar
balustrade (`BALUSTRADE`: double handrails, posts every ~2.2 m, every third a
solid limestone newel under a bronze pigna finial, `NEWEL_EVERY`) on both sides
and 1.35 m scalloped brass lantern cages (`LANTERN_CAGE`) around emissive glass,
each hung on a 0.10 m rod (`LANTERN_ROD`) from a cedar-braced corbel. The lattice of niwaki pines, almonds, cypresses, olives and
autumn fig/pomegranate (`TREE_SPACING` 10 m, planted by `emitFoliage`) is NOT
baked: each tree becomes one HBVG v1 record in `archipelago-flora.bin` (16 B
header + 20 B records, the runtime's `parseVegetationInstances` format) over
the 18 shared `public/harbour/flora/vegetation.glb` prototypes. `floraInstance`
picks, per species (`FLORA_SPECIES`), the prototype whose height and crown reach
(`FLORA_PROTOTYPE_DIMS`) need the least stretching, and stores its exact ground
Y, byte-quantised scaleXZ / scaleY (`floraScales`: the aspect scaleXZ / scaleY
held in `FLORA_ASPECT` 0.75..1.35 by growing the short side, never shrinking the
plan reach, and almonds, olives and autumn trees at least `FLORA_MIN_SCALE_Y`
0.9 tall), yaw, seed, sway gain (`FLORA_SWAY`) and the horizon-baked ground AO
in its luma byte. `checkFlora` parses the file with the runtime parser and
keeps every record on land, off every civic footprint and monument plaza
(checked first, before any edge allowance), inside `FLORA_ASPECT`, and seated
within `FLORA_SEAT` (0.3 m) of the first visible surface (terrain + relief +
arch, `visibleBVH`: a trunk sunk into the lawn fails); a record on a terrace edge's
quantised wall (at most 1% of records) must still sit within `FLORA_SEAT` of a
ground sample on one face of the edge. The runtime prints them on
the woodblock press (hb_wb_foliage WB_VEG) once the decorations frontier opens.
Palms, the Koi Lagoon lotus and papyrus and the hero niwaki stay baked in
`_foliage` (never in the BVH). Baked and instanced canopies together must shade
at least 36% of the raw island ground (`CANOPY_MIN`): open lawns, paths and
courts are left bare on purpose.

Hero niwaki (`HERO_BEARINGS`, 1.4-1.85x a common pine's spread) lean seaward
off the Pharos crag's east and north ledges, the Stroll Garden promontories and
each outer island's headland, tiered needle shelves reaching over the cliff
walls, each with an almond in blossom behind it; the lattice keeps clear of
their trunks. The Acropolis forum (`FORUM`) dresses the open upper terrace
east of the Customs crown: three stepped ashlar courses (ochre and limestone
bands), a sunken reflecting basin under stepped limestone coping, low garden
parapets, a stoa, a Mint-side lawn parterre and 12 olive/cypress planters;
`checkForum` keeps all of it at least 1 m off every civic plinth. The western
forecourt (`FORECOURT`, carved ornament) runs a dark basalt processional runner
from the lower stair's head to the Pylon's axis and through its gate, and south
of the Pylon sets a square limestone reflecting basin round Eratosthenes'
bronze gnomon on its dial island between two low moss parterres, the court at
least 65% open paving.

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
ochre trim bands and deep ashlar coffer reveals.

Niwaki pads are domed `NIWAKI_DOME` (1.6x) deep with a shaded hanging belly
(`NIWAKI_BELLY`) that shares the crown's rim vertices, on trunks `NIWAKI_TRUNK`
(1.35x) sturdier; pines over 8.5 m add an overlapping lower skirt tier. Hero
niwaki are billowing scalloped cloud pads (`scallopedPad`: 8-10 drooping rim
vertices, an offset shoulder ring and a crown, ruffled skirt and belly; normals
blend each lobe's own radial with the pad's macro dome by `DOME_BLEND`) on
6-sided S-curved trunks with a forked secondary limb, 300-460 triangles each
(`HERO_TRIANGLES`).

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

## Publish and roll back

Keep the preview for rollback. Stop parallel writers and readers during
publication: each file switches by atomic rename and the manifest switches last,
but multiple directories cannot switch in one filesystem operation.

```sh
npm run world:publish -- --stage outputs/archipelago-preview
# To revert that publication before making subsequent edits
npm run world:rollback -- --stage outputs/archipelago-preview
```

The 15 targets are switched, and rolled back, together:

| Directory | Targets |
| --- | --- |
| `public/harbour/` | `archipelago-west.glb`, `archipelago-east.glb`, `archipelago-outer.glb`, their three `.glb.gz` siblings, `occlusion.bvh`, `archipelago-flora.bin`, `archipelago-groundcover.bin`, `sea-sdf.webp`, `fairways.png` |
| `assets/harbour/` | `sea-sdf.png`, `archipelago-manifest.json` (hashes the other 14; last) |
| `src/harbour/data/` | `sim-seeds.json`, `layout.json` |

Publication revalidates the build, verifies the original installed hashes,
and preserves prior bytes in `previous/`. Rollback verifies the backup and
refuses to replace intervening edits. Use a fresh preview after rollback.

## Recover an interrupted publish

A publish that throws restores the installed files and removes its lock itself.
One that is killed (SIGKILL, power loss) can leave the
`.archipelago-publish.lock` directory in the repository root, `*.<uuid>.tmp`
siblings beside the targets, and a mix of old and new targets. Later publishes
then fail on the lock, and rollback refuses the mixed files. There is no
`--recover` command yet; recover by hand:

1. Confirm no publisher is still running (`pgrep -af archipelago`). The lock
   records no PID.
2. Remove the lock: `rmdir .archipelago-publish.lock`.
3. List leftovers with `git status --short` and delete only the `*.<uuid>.tmp`
   siblings of the 15 targets.
4. Restore the 15 targets. If the installed world was committed, use
   `git restore -- <the 15 targets>`; if it held uncommitted work, copy them from
   the preview's `previous/`, which is complete before the first target switches.
5. Run `npm run world:check -- --stage .`, then publish from a fresh preview.

A publish that fails before switching anything can leave `previous/` in the
preview, which blocks a retry from it. Build a fresh preview.
