# PharosVille Testing and Visual Review

Last updated: 2026-12-30

Use the smallest check that proves the contract you changed. The production
world is The Harbour (`src/harbour/`), one three.js WebGL2 Engine; if WebGL2
cannot start, the first-paint poster and guide stay up. See the [art brief](./ART_DIRECTION.md)
for repeatable camera sweeps, day and night checks, and interpretation.

## Choose a lane

| Change | First check | Add when needed |
| --- | --- | --- |
| Harbour data, model, sim, readings | `npx vitest run src/harbour` | focused scenario test |
| Engine, systems, shaders, fleet, UI | `npx vitest run src/harbour` | `npm run preview` (real GPU) |
| Archipelago compiler, world cells | `npx vitest run --project archipelago` | `npm run test:world`, `npm run world:check -- --stage .` |
| Script tooling (`scripts/`) | `npm run test:script-tests` | the script's own `--help` |
| Shell, viewport gate, first paint | `npm test -- src/client.test.tsx` | `npm run check:viewport-gate`, `npm run test:visual` |
| Runtime GLB, texture, poster, logo | `npm run check:runtime-media` | `npm run preview` |
| Bundle weight | `npm run build && npm run check:bundle-size` | a measured re-baseline in `scripts/bundle-budgets.mjs` |
| Docs only | `npm run validate:docs` | `git diff --check` |
| Mixed or uncertain scope | `npm run validate:changed` | relevant browser lane |

## Test inventory

| Suite | Command | Covers |
| --- | --- | --- |
| Vitest suite (`pose-budget`, `suite`, `archipelago`) | `npm test` | `src/**`, `functions/**`, `shared/**`, `tests/qa/**`, and `scripts/harbour/archipelago/{archipelago,botany}.test.ts` (including `woodblock-renderer.test.ts` and the 700-hull pose budget) |
| Archipelago world compile (`world-compile`) | `npm run test:world` | Full archipelago compiler suite, `scripts/harbour/archipelago/compile.test.ts` (run on affected PRs and before deploy in CI `world` job) |
| Node script tests | `npm run test:script-tests` | request-classifier, scenario-replay, smoke-live, capture and byte-ledger tooling (guards live in `npm run test:guard-scripts`; static checks run in parallel via `scripts/run-static-checks.mjs` inside `npm run validate:verify`) |
| Playwright DOM contract | `npm run test:visual` | `tests/visual/harbour-dom.spec.ts` |
| Playwright dist suite | `npm run test:visual:dist` | built `dist/` visual specs (Chromium by default) |
| Playwright dist CI lane | `npm run test:visual:dist:ci` | `harbour-dom.spec.ts` and `overlay-accessibility.spec.ts` in Chromium and Firefox (CI `visual` job; list the current tests with `npm run test:visual:dist:ci -- --list`). `subject-links.spec.ts` is `@hardware-required`: local hardware coverage only |
| Playwright dist accessibility (Firefox) | `npm run test:visual:dist:accessibility:firefox` | Firefox `@visual-accessibility` run in the local deploy gate |

**GLSL compile check.** `src/harbour/world/woodblock-renderer.test.ts` compiles
every woodblock program variant with `glslangValidator` (GLSL ES 3.00). The
Ubuntu CI `validate` job installs `glslang-tools`, and the test fails hard when
`CI=true` and `glslangValidator` is missing. Install `glslang` locally so local
runs exercise the same check.

**Pre-push hook.** `npm run hooks:install` enables `.githooks/pre-push`; its
checks and refusals are in [OPERATIONS.md](./OPERATIONS.md#pre-push-hook).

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

## Looks and frame time: real GPU only

Never judge how the Harbour looks or how fast it runs through a Playwright
browser: the bundled Chromium and `channel: "chrome"` both fall back to
SwiftShader and report fiction. Use `npm run preview`, which runs
`scripts/harbour/shot.mjs`. Every capture goes through
`scripts/harbour/shared-browser.mjs`: ONE persistent **headless** Chrome per
profile on the real GPU (ANGLE/Vulkan on Linux), launched directly from the
fixed `CHROME_PATH` binary in `scripts/harbour/chrome-path.mjs`. Each capture
opens a tab under a shared lock, so captures are serialised and no window opens
on the operator's desktop. Never `chromium.launch`, run headed Playwright or
start `google-chrome` yourself; `node scripts/harbour/shared-browser.mjs stop`
stops the shared browsers.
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

CI runners have no GPU: Firefox exposes no WebGL context in the container, and
default Chromium can reach SwiftShader and stall on DOM assertions (see
`tests/helpers/playwright-config.ts`). CI therefore gates on the GPU-less
contract via `npm run test:visual:dist:ci` (`--grep-invert @hardware-required`).
Under CI Chromium launches with `--disable-webgl` unless
`PHAROSVILLE_VISUAL_GPU=1`, so the Harbour's boot fails deterministically and
the lane proves the poster, the arrival guide, the failure message and the links
stay useful, and that a blocked viewport requests nothing.

The hardware startup cases are tagged `@hardware-required`: they require a real
renderer identity, the current matching prepared/rendered revision, the replay's
exact boat count (including valid zero), no poster/arrival card, and no unexpected
page or console errors. They are explicit skips in the GPU-less lane, never an
alternative “canvas or failure” pass. Boundary cases cover 719×600, 720×599,
720×600 and 600×720, plus denial/readmission and a small physical screen.

`tests/visual/overlay-accessibility.spec.ts` bundles a test-only StoreContext
harness, cached in the temp directory by input hash, using actual overlay
components and canonical data projections; it stands in for the renderer by publishing each model's fleet as fully drawn.
It runs axe WCAG 2.2 A/AA checks on search, every ledger tab, coin/landmark
details, sound choices, stale/outage details, existing recovery content, the help
and controls sheet with its preferences and the native postcard dialog, with
keyboard, Escape and focus-return assertions, and checks that search and the
sheet fit 600×720, 720×600 and 1100×640 in normal and reduced motion. It works
against either dev or dist and adds no production route.

`tests/fixtures/scenarios/` holds shared `{epoch, steps:[{atMs,responses}]}`
replays for current, valid-empty, pending, two-poll depeg/recovery,
unknown/stale/outage and malformed→good data (`storm` is derived from `current`
in `src/qa-scenarios.test.ts`). The shared helper in
`tests/helpers/scenario.ts` preserves response headers and bodies, permits bounded
failure/delay injection (at most five seconds), and advances its clock explicitly.
Golden accepts the same files via `--snapshot FILE --at-ms MS`; soak accepts
`--snapshot FILE` and advances five minutes per refresh. Legacy single snapshots
with `{epoch,responses}` remain supported. Pure checks run through
`node scripts/check-request-classifier.test.mjs`,
`node scripts/check-scenario-replay.test.mjs` and the unit suite.

### Local deploy gate

CI cannot catch GPU-only regressions. Before release, run
`npm run validate:deploy-gate` on the operator's real GPU. Its load tripwire
serves the build through the production-faithful origin, runs three cold fast4g
loads at 1600×1000/DPR1, and fails if the first-fleet median exceeds
`scripts/perf/baselines/branch-load.json` by more than **15%**. That baseline is a
quiet, uncontended n=5 receipt, so run the gate on a quiet machine. It is a short
regression check, not frame-time or visual-equivalence evidence.

| Situation | Result |
| --- | --- |
| `CI=true` | static byte check only, then `SKIP_PERF_CI`, exit 78 before any audio or GPU arm |
| No real GPU | `SKIP_PERF_NO_GPU`, exit 78, never a GPU PASS |
| Perf child skipped | the full gate continues and reports `PHAROSVILLE_DEPLOY_GATE: PASS_PERF_SKIPPED` with a warning, not a measured pass |

To run only this arm against a separate production build:
`node scripts/pharosville/validate-deploy-gate.mjs --perf-only --dist /tmp/nfs-t1 --port 4195`.
JSON evidence goes to `outputs/perf/deploy-gate/`. The origin needs the same
server-side API configuration as `perf:origin` and is stopped afterward.

## Audio QA

The audio harness renders the real ambience and music graphs offline inside
the shared headless Chrome (`connectShared` + `captureLock`; no speaker is ever
opened) and keeps JSON/WAV/spectrogram evidence under `outputs/audio/`:

| Command | Purpose |
| --- | --- |
| `npm run audio:snapshot` | verify the v3 layout snapshot digest and print it (`--json` for machine output); writes no file |
| `npm run audio:capture` | run `scripts/audio/mix-report.mjs` (`--stage`, `--scenes`, `--wav`, `--audit`; `--snapshot` also writes `v3-snapshot-receipt.json`) |
| `npm run audio:report` | render fixed-scale `summary.png`, spectrogram/band heatmap, `normalized.json` and `index.md` from a report |
| `npm run audio:sim` | full 4 seeds × 8 h pure-Node score simulation (`scripts/audio/score-sim.mts`) |
| `npm run audio:gate` | full 29-scene `p4-garden` gate with snapshot verification (procedural by default; pass `-- --hybrid` for the shipped score) |
| `npm run audio:audit` | `p4-garden` hybrid audit with 32-bit float WAVs under `outputs/audio-review/audit` |
| `npm run audio:csp` | `scripts/audio/check-worklet-csp.mjs`: build a throwaway `?worker&url` worklet page and verify production headers/CSP |

The offline probe renders through `OfflineAudioContext(10)`: five stereo pairs
(master, music, ambience, cue, air) split and merged by `wireStemProbe` so each
stem's loudness, correlation and separation is measured without touching a
device. The `p4-garden` stage renders all 29 scenes of `scripts/audio/mix-scenes.ts`
and requires `limiterMode === "worklet"` on every scene, plus the honest
unavailable veil gates such as `unavailable-differs-from-calm` (≥ 1.5 LU or
≥ 25 Hz centroid against `music-on`). The diagnostic `--allow-native-limiter`
only bypasses the early abort so the full report completes; `mixTargets` still
fails native-limiter renders and `mix-report.mjs` still exits 1.

`--scenes` narrows the required scenes to that subset and skips cross-scene
targets whose prerequisite scenes are not selected, so a subset pass is not a
full-gate pass. `--hybrid` renders the shipped Option C score and is the release
authority; a procedural pass covers the fallback score only.

The score laws run two ways: Vitest drives `runScoreSim({ fast: true })`
(2 seeds × 4 h; the plan budget is `< 2 s` isolated locally and `< 8 s` in CI,
with no wall-clock assertion) in `src/harbour/audio/mix-report.test.ts`,
while `npm run audio:sim` runs the full 4 seeds × 8 h simulation in Node.

**Deploy-gate audio arm.** `scripts/pharosville/validate-deploy-gate.mjs` runs
the worklet CSP check, then a one-seed `mix-report.mjs --stage p4-garden --hybrid`
over 12 scenes, writing `outputs/perf/deploy-gate/audio-gate.json`. It runs only
when audio changed against `origin/main`/`main` or in the working tree (failing
closed to true when neither base ref exists).

| Situation | Result |
| --- | --- |
| Audio unchanged | `SKIP_AUDIO_UNCHANGED`; a green perf run stays green |
| `--audio` (with `--perf-only`) / `--audio-only` | forces the arm / runs it alone |
| Audio changed, no operator Chrome | `SKIP_AUDIO_NO_CHROME`, exit 78 |
| CI | `SKIP_AUDIO_CI`, exit 78 before starting a browser |

The audio checks in PR CI are pure Node and never launch a browser.

## Performance harness and shader matrix

Maintained tooling is in `scripts/perf/`; see its [README](../../scripts/perf/README.md)
for full origin, load, frame, golden, soak, comparison and measurement-caveat
details. Every entry point accepts `--help` and never alters runtime scenery,
simulation, fade or quality.

```bash
npm run perf:origin -- --dist dist --port 4180
npm run perf:bytes -- --dist dist --json outputs/perf/bytes.json
npm run perf:load -- --url 'http://127.0.0.1:4180/?t=12&view=heart&intro=0' --runs 5 --config fast4g --arm both --out outputs/perf/load/summary.json
```

`perf:bytes` is the **CI-safe** static byte ledger: it tracks built HTML hints,
eager manifest/scenery/shell assets, `public/harbour/` media and
`public/og-card.png` against `scripts/perf/budgets.json` (measured +5%, failing
closed on regressions, unbudgeted files or missing budget keys). It runs in
`validate:build` immediately after `check:bundle-size` and requires no
browser, GPU or API key.

`perf:frame`, `perf:golden`, `perf:soak` and `perf:compare` run manual real-GPU
lanes through `scripts/harbour/shot.mjs` and its shared lock; unavailable
hardware or CI reports **SKIP (exit 78), never PASS**. For real-driver
GLSL ES 3.00 compile/link checks beyond `glslangValidator`, run the shader
matrix harness against a running Vite dev server:

```bash
node scripts/harbour/shader-matrix.mjs --url http://localhost:5173/
```

It opens a blank document at the dev origin in the shared real-GPU browser and
exits `0` (PASS), `1` (FAIL), or `78` (no real GPU).

## Release confidence

```bash
npm run validate:release
npm run smoke:live -- --url https://pharosville.pharos.watch
```

Report the checks actually run and anything intentionally skipped. A green
local run does not authorize a manual tag or GitHub Release; follow
[RELEASES.md](./RELEASES.md).
