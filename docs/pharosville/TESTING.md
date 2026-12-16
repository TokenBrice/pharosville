# PharosVille Testing and Visual Review

Last updated: 2026-12-16

Use the smallest check that proves the contract you changed. The production
world is The Harbour (`src/harbour/`), one three.js WebGL2 Engine; if WebGL2
cannot start, the first-paint poster and guide stay up. See the [art brief](./ART_DIRECTION.md)
for repeatable camera sweeps, day and night checks, and interpretation.

## Choose a lane

| Change | First check | Add when needed |
| --- | --- | --- |
| Harbour data, model, sim, readings | `npx vitest run src/harbour` | focused scenario test |
| Engine, systems, shaders, fleet, UI | `npx vitest run src/harbour` | `npm run preview` (real GPU) |
| Archipelago compiler, world cells | `npx vitest run --config scripts/harbour/archipelago/vitest.config.ts` | `npm run world:check` |
| Script tooling (`scripts/`) | `node --test scripts/*.test.mjs scripts/harbour/*.test.mjs scripts/perf/*.test.mjs` | the script's own `--help` |
| Shell, viewport gate, first paint | `npm test -- src/client.test.tsx` | `npm run check:viewport-gate`, `npm run test:visual` |
| Runtime GLB, texture, poster, logo | `npm run check:runtime-media` | `npm run preview` |
| Bundle weight | `npm run build && npm run check:bundle-size` | a measured re-baseline in `scripts/bundle-budgets.mjs` |
| Docs only | `npm run validate:docs` | `git diff --check` |
| Mixed or uncertain scope | `npm run validate:changed` | relevant browser lane |

## Test inventory

| Suite | Command | Covers |
| --- | --- | --- |
| Vitest app suite | `npm test` | `src/**`, `functions/**`, `shared/**` and `tests/qa/**` tests, including `woodblock-renderer.test.ts` and the 700-hull pose budget |
| Vitest compiler suite | `npx vitest run --config scripts/harbour/archipelago/vitest.config.ts` | `scripts/harbour/archipelago/*.test.ts`: world compiler and botany (slow: compiles whole worlds, several minutes) |
| Node script tests | `node --test scripts/*.test.mjs scripts/harbour/*.test.mjs scripts/perf/*.test.mjs` | guard, request-classifier, scenario-replay, smoke-live, capture and byte-ledger tooling |
| Playwright DOM contract | `npm run test:visual` | `tests/visual/harbour-dom.spec.ts` |
| Playwright accessibility | `npm run test:visual:dist` | `tests/visual/overlay-accessibility.spec.ts` beside the DOM contract |
| Playwright subject links | `npx playwright test tests/visual/subject-links.spec.ts` | Back/Forward and durable `?sel=` subjects (`@hardware-required`) |

**GLSL compile check.** `src/harbour/world/woodblock-renderer.test.ts` compiles
every woodblock program variant with `glslangValidator` (GLSL ES 3.00). The
block is skipped when the binary is not on `PATH`, so install `glslang`
locally; CI must provide `glslangValidator`, and a skipped block there means
the check did not run, not that it passed.

**Pre-push hook.** `npm run hooks:install` (`git config core.hooksPath .githooks`)
enables `.githooks/pre-push`: `npm run validate:deploy-gate` before pushing
`main`, `npm run validate:changed` for other branches. See
[OPERATIONS.md](./OPERATIONS.md#pre-push-hook).

The 700-hull simulation benchmark runs first in its own Vitest group so that
other workers do not compete for CPU during the measurement. To run it alone,
use `npm test -- src/harbour/sim/pose-budget.test.ts`. After 200 warm-up steps
the mean wall time across 600 updates must stay below 1.5 ms per update.

## Required browser contracts

`npm run test:visual` (`tests/visual/harbour-dom.spec.ts`) asserts DOM state
only, never pixels:

- the first paint carries the title, the poster, the guide and the links;
- a blocked viewport (screen or window too small; size tests, never
  orientation) gets the welcome page and requests no `/api/*`, GLB or Harbour
  chunk;
- an admitted desktop viewport mounts the world canvas, or, without WebGL2,
  keeps the poster with an honest failure message and the links.

`npm run test:visual:cross-browser` runs the accessibility subset in Chromium
and Firefox.

## Looks and frame time: real GPU only

Never judge how the Harbour looks or how fast it runs through a Playwright
browser: the bundled Chromium and `channel: "chrome"` both fall back to
SwiftShader and report fiction. Use `npm run preview`, which runs
`scripts/harbour/shot.mjs`. Every capture goes through
`scripts/harbour/shared-browser.mjs`: ONE persistent **headless** Chrome per
profile, started through the operator's wrapper on the real GPU (ANGLE/Vulkan
on Linux). Each capture opens a tab in it under a shared lock, so captures are
serialised and no window ever opens on the operator's desktop. Never
`chromium.launch`, run headed Playwright or start `google-chrome` yourself;
`node scripts/harbour/shared-browser.mjs stop` stops the shared browsers.
`shot.mjs` refuses to report a software frame, saves a PNG and prints the GPU
identity, frame-time p50/p95/max and `window.__harbourStats` (draws,
triangles, first frame, pixel ratio, GPU ms):

```bash
npm run preview -- --url "http://localhost:5173/?t=18.5" --out outputs/harbour/x.png --seconds 4
```

`?t=<hour>` pins the time of day; `?view=heart|overview` picks the camera.
LOOK at every PNG before claiming anything about the picture. `--uncapped`
lifts vsync so p50 is the true frame cost; any other GPU load on the machine
(another browser, a Blender export) skews it, so quote numbers from a quiet run.

Desktop gate on the real browser: `--log-requests` adds `apiRequests` and every
request to the report. The gate is the sorted `720×600` size profile on both
screen and window — never `(orientation: portrait)`. A blocked window (here
700×500, below the profile) must mount no canvas and show `apiRequests: []`;
an admitted one mounts:

```bash
npm run preview -- --url http://localhost:5173/ --width 700 --height 500 --no-world --log-requests --eval '!!document.querySelector("canvas")'
npm run preview -- --url http://localhost:5173/ --width 1600 --height 1000 --log-requests --eval '!!document.querySelector("canvas")'
```

### The CI visual lane renders no world

Reproduced in `mcr.microsoft.com/playwright:v1.59.1-noble`, the CI image at the
time (`deploy-cloudflare.yml` has since moved to `v1.63.0-noble`; the finding
has not been re-measured there):

- **Firefox gets no WebGL context at all** — not with `webgl.force-enabled`,
  `webgl.disabled`, `webgl.forbid-software`, `LIBGL_ALWAYS_SOFTWARE`,
  `GALLIUM_DRIVER=llvmpipe` or `MOZ_ENABLE_WEBRENDER`. Locally Firefox is fine
  both on the GPU and forced to software GL, so this is the container.
  The Firefox half therefore proves the intentional graphics-denied contract.
  It does not prove a rendered fleet.
- **Default Chromium can reach SwiftShader and block DOM assertions** —
  omitting hardware flags does not prevent software WebGL. The original motion
  lane timed out on `locator.screenshot` at 180s; the expanded dense-data DOM
  cases also stalled while their correct caveat ledger was already present.

**How it is resolved.** CI gates on `@visual-dom` in
`tests/visual/harbour-dom.spec.ts`: the contract a visitor whose browser cannot
render the world is owed, which is precisely what a GPU-less runner is. Under CI
Chromium launches with `--disable-webgl` unless `PHAROSVILLE_VISUAL_GPU=1`, so
the Harbour's boot fails deterministically and the lane proves the poster, the
arrival guide, the failure message and the links stay useful, and that a
blocked viewport requests nothing.

The hardware startup cases are tagged `@hardware-required`: they require a real
renderer identity, the current matching prepared/rendered revision, the replay's
exact boat count (including valid zero), no poster/arrival card, and no unexpected
page or console errors. They are explicit skips in the GPU-less lane, never an
alternative “canvas or failure” pass. Boundary cases cover 719×600, 720×599,
720×600 and 600×720, plus denial/readmission and a small physical screen.

`tests/visual/overlay-accessibility.spec.ts` bundles a test-only StoreContext
harness in memory, using actual overlay components and canonical data projections;
it stands in for the renderer by publishing each model's fleet as fully drawn.
It runs axe WCAG 2.2 A/AA checks on search, every ledger tab, coin/landmark
details, sound choices, stale/outage details, existing recovery content, the help
and controls sheet with its preferences and the native postcard dialog, with
keyboard, Escape and focus-return assertions, and checks that search and the
sheet fit 600×720, 720×600 and 1100×640 in normal and reduced motion. It works
against either dev or dist and adds no production route. `test:visual:dist`,
`test:visual:dist:dom` and `test:visual:dist:dom:firefox` run it beside
`harbour-dom.spec.ts`, so CI's visual job runs it in Chromium and Firefox and
the deploy gate in Chromium. The small jsdom harness test proves only
component/store wiring.

`tests/fixtures/scenarios/` holds shared `{epoch, steps:[{atMs,responses}]}`
replays for current, valid-empty, pending, storm, two-poll depeg/recovery,
unknown/stale/outage and malformed→good data. The shared helper in
`tests/helpers/scenario.ts` preserves response headers and bodies, permits bounded
failure/delay injection (at most five seconds), and advances its clock explicitly.
Golden accepts the same files via `--snapshot FILE --at-ms MS`; soak accepts
`--snapshot FILE` and advances five minutes per refresh. Legacy single snapshots
with `{epoch,responses}` remain supported. Pure checks run through
`node scripts/check-request-classifier.test.mjs`,
`node scripts/check-scenario-replay.test.mjs` and the unit suite.

**Known cost, stated plainly:** CI cannot catch GPU-only regressions. Before
release, manually run `validate:deploy-gate` on the operator's real GPU: its
Harbour tripwire starts the production-faithful origin from the build, runs
three cold fast4g loads at 1600×1000/DPR1, and fails if the first-fleet median
exceeds `scripts/perf/baselines/branch-load.json` by more than **15%**. The static
byte gate runs too, including in CI. CI records `SKIP_PERF_CI`; unavailable or
software-only GPU records `SKIP_PERF_NO_GPU` (exit78), never a GPU PASS. The
full gate preserves `PASS_PERF_SKIPPED` when GPU measurement is skipped.
To exercise only this socket against a separate production build, run
`node scripts/pharosville/validate-deploy-gate.mjs --perf-only --dist /tmp/nfs-t1 --port 4195`;
JSON evidence is written under `outputs/perf/deploy-gate/`. The origin is
stopped afterward and needs the same server-side API configuration as
`perf:origin`. The persisted baseline is **contended reference evidence**:
this tolerant short regression check is not quiet-machine release confidence
or a frame-time/visual-equivalence check. Keep the other manual GPU lanes.

## Performance harness

Maintained tooling is in `scripts/perf/`; see its [usage and measurement
caveats](../../scripts/perf/README.md). Every entry point accepts `--help`.
The harness never changes the runtime scenery, simulation, fade or quality.

```bash
npm run perf:origin -- --dist dist --port 4180
npm run perf:load -- --url 'http://127.0.0.1:4180/?t=12&view=heart&intro=0' --runs 5 --config fast4g --arm both --out outputs/perf/load/summary.json
npm run perf:bytes -- --dist dist --json outputs/perf/bytes.json
```

Build separately before starting an origin. Unlike `vite preview`, the origin
applies `public/_headers`, compression and validators and runs the real Pages
API proxy with Vite's server-side environment loading; the key is never printed.
It is HTTP/1.1 without Cloudflare edge caching, not a substitute for live CDN
transport/cache checks.

`perf:load` interleaves `--url` and optional `--compare-url` A/B arms, with
`none|cable|fast4g|fast4g+cpu4|igpu` configurations. Cold and repeat are distinct;
repeat seeds and revisits inside the same shared capture lock. It reports
poster image load, the first engine frame, the first frame with any boats,
and the first complete, prepared nonempty fleet matching the current revision.
It also records the first enabled chart control after reveal, permission to
load decorations, crossfade start, poster removal, completed same-origin
wire bytes, requests, true network 304s and boot phases. Image load does
not establish paint time. Control availability does not measure input delay.
Decoration requests can start while a slow feed is pending. A missing
milestone stays null. JSON summaries include
medians/min/max, per-run load averages and a `contended` flag; `--baseline FILE`
adds median deltas against reviewed summaries in `scripts/perf/baselines/`.
Require quiet-machine n≥5 cold fast4g and n≥3 other arms before attributing wins.
Completed-before-frame responses omit partial bodies and can move across the
observation boundary: they are not the immutable first-frame dependency ledger.

`perf:bytes` is the **CI-safe** static ledger: built HTML hints plus eager
manifest files, layout, core scenery, slot metadata, shell/poster/fonts, and a
separate full Harbour media inventory. Budgets in `scripts/perf/budgets.json`
start at measured bytes +5%; regressions and unbudgeted media fail. It runs in
`validate` immediately after `check:bundle-size` and requires no browser/GPU/key.
Text compression estimates are labeled estimates, not measured CDN wire bytes.

`perf:frame`, `perf:golden`, `perf:soak` and `perf:compare` expose the manual
frame/resource, deterministic still/motion, lifecycle and comparison lanes.
Use their `--help`; all GPU captures go through `shot.mjs` and the shared lock.
Inspect every image/filmstrip pair: a numerical pass cannot approve scenery
or motion changes. Record GPU/driver/browser, viewport/DPR, quality,
thermal/battery state and contention alongside evidence.

Use `?prof=gpu` for completed, frame/state-tagged per-pass GPU queries.
For ordinary governor measurements, `timing.governorTail` records the queue
at the end of the window. The harness waits for those submissions to retire
and reports the remaining count in `governorDrain.pendingQueries`. Later
frames keep drawing and can have their own outstanding queries. A disjoint
sample, a timeout or a missing GPU timer leaves the GPU cost unverified.
Report the browser's frame timestamps and callback intervals separately
from GPU time. Neither measures physical display scanout.

Exercise the timer-unavailable lane separately. Tier/weather/seasonal
preparation needs both KHR-present and KHR-absent runs: the latter remains
correct but synchronous driver compilation can block, so report observed
transition maxima rather than claiming a non-blocking guarantee.
Exercise cancellation and the 30 s preparation deadline separately: the
deadline warns and retains an active partial batch so scenery is not lost,
but a successful reveal is not proof all first-use shader work finished.

Arrival acceptance is separate from a successful load timing: exercise slow,
failed and valid zero-boat data, worker startup/planning failure, refreshes
with changed IDs, delayed/failed imports, and denied→admitted→denied→readmitted.
The pending-data hold is 2 s from the first composer-completed world frame;
if it expires, distinguish that empty-world reveal from the later first
complete fleet frame. A rendered model revision must carry a complete
fleet-frame report before boats count as arrived. Inspect normal-motion
filmstrips for the approved empty-world and deferred people/gulls/labels
trials; neither an earlier empty frame nor a settled still proves arrival
equivalence. Seasonal comparisons also cover offscreen shadows and live
leaf↔bare changes, not just the initial summer view.

**CI has no GPU.** Only static byte budgets run there. GPU lanes are manual
real-hardware checks and report **SKIP (exit 78), never PASS**, when unavailable
or in CI. A static/DOM pass or `PASS_PERF_SKIPPED` is not GPU performance
confidence; release confidence still requires the appropriate manual lanes.

## Release confidence

```bash
npm run validate:release
npm run smoke:live -- --url https://pharosville.pharos.watch
```

Report the checks actually run and anything intentionally skipped. A green
local run does not authorize a manual tag or GitHub Release; follow
`RELEASES.md`.
