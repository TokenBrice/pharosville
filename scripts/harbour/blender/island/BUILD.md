# Offline island build

Run from the repository root on Linux or macOS. Install the locked Node development dependencies with `npm ci` before going offline. The build uses Python 3 with NumPy, SciPy and Pillow, Blender with Cycles and those Python modules available to its interpreter, Node, gzip and cwebp. The existing compressor prefers zopfli when installed. It never runs a package installer. The offline build takes several minutes.

```sh
npm run island:test
npm run island:build -- --threads 2
# Substitute the build name printed at completion.
npm run island:check -- build-abcdefgh
```

Every preview starts in a new `outputs/island-builds/build-*` directory. It copies only the declared generator sources and data. The approved capacity input captures the per-class pier needs and Far Ports mooring counts from aac11854. The reserve input preserves the independently authored Reserve Anchorage polygon, label and slots from that layout. Changes to either input deserve a fleet and label review. The shipyard slip origins come from the tracked civic manifest.

The build composes a fresh layout, exports raw wreck props, then builds land, town, dressing, geometry, walkway anchors and lights in one Blender scene. Before adding dressing, it checks the waterfront panes, court stair and retaining walls on the actual meshes. It keeps the four harbour lights when binding the Blender lights. It builds vegetation prototypes, groundcover, terrain maps with structural AO from the raw island, and the sea distance field. It uses the locked meshopt libraries and existing development gzip and exact WebP transport. Production packing remains part of the regular application build.

The geometry pass derives the 12 waterfront parcels from stable addresses in `waterfront.py`. The first six front the promenade. The last of those six opens into a pine court. The second row frames the court. Review this stretch at 214 m in summer and winter using [the fixed scenes](../../../../docs/pharosville/ART_DIRECTION.md).

Each build also runs the simulation seed generator against the staged layout and coast. The cache has its own source digest and ships and rolls back with the geometry. Validation regenerates the answers in memory and rejects any difference. This matters even for window-only changes because the worker checks the full layout. For independent simulator edits, `node scripts/harbour/build-sim-seeds.mjs` still updates only the installed cache.

Review `assets/harbour/island-manifest.json` inside the preview for tool versions, source and intermediate hashes, counts and the exact output allowlist. The guard decodes both models with the runtime Three.js loader and checks the transport siblings, binary records, map pixels, navigation capacity, lights and walkways. The manifest stays outside the public tree.

## Publication

After reviewing the staged files, stop other writers and builds that could observe a partial update. Keep the preview directory for rollback.

```sh
npm run island:publish -- build-abcdefgh
npm run island:check
# To undo that exact publication, before further edits
npm run island:rollback -- build-abcdefgh
```

Publication locks out competing publishers, checks that the preview, dependencies and target hashes are still current, and verifies copies before replacing any file. Each rename is atomic. The manifest is installed last and a failed update restores the previous files. The files span multiple directories, so concurrent readers cannot assume a single atomic directory switch. Rollback uses the preview's `previous/` backup and refuses to overwrite subsequent edits. Generate a new preview after rollback or a failed publication. Never commit the preview directory.

## Build verification

The two-thread build was exercised from a checkout without `outputs/harbour` using Blender 5.3.0. On the original aac11854 town, the rebuilt walkways, topography and sea distance field matched the tracked bytes. Terrain-derived elevations changed for 30 wreck slots and five props, including the lifeboat station. Their horizontal coordinates stayed fixed. The regenerated model, vegetation, groundcover and terrain splat can differ from earlier exports. Review the combined scene and run the usual release checks before shipping. Two independent waterfront builds with 53 houses and 55 window groups had the same triangle positions, normals, counts, placements and lights. The initial street bake contained 231,950 triangles. In the combined scene the original lifeboat slip ended above the sea. The final island has 232,002 triangles after extending the shed foundation and adding a second run of rails and piles. The imported slip foot must be offshore and 0.45 m below mean water level, within 5 cm. The vegetation file places 871 plants including 70 almonds and 54 rows of vines. One opaque mesh differed in triangle order and vertex colours. Compare the hashes of the reviewed preview before publication because byte identity across runs is not guaranteed.
