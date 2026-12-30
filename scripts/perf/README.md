# Performance harness

These tools observe the existing world; they never change scenery, routes, fade
timing or quality. GPU lanes use `scripts/harbour/shot.mjs` and its shared
browser/capture lock, never a second browser launcher. Flags are in `--help`;
this file holds what the numbers mean.

| Need | Command | Lane |
| --- | --- | --- |
| Serve a production build like Pages | `npm run perf:origin -- --dist dist --port 4180` | any |
| Static byte gate | `npm run perf:bytes -- --dist dist --json outputs/perf/bytes.json` | CI-safe |
| Cold/repeat arrival timing | `npm run perf:load -- --url 'http://127.0.0.1:4180/?t=12&view=heart&intro=0' --runs 5 --config fast4g --arm both --out outputs/perf/load/summary.json` | GPU |
| Steady frame time | `npm run perf:frame -- --assert --machine quiet --profiles standard --runs 3 --seconds 30 --snapshot "outputs/perf/{weather}.json"` | GPU |
| Deterministic stills and motion | `npm run perf:golden -- --snapshot FILE` | GPU |
| Compare two golden sets | `npm run perf:compare -- --help` | any |
| Leak and recovery soak | `npm run perf:soak -- --assert --snapshot FILE --out DIR` | GPU |
| Art contact sheet | `node scripts/harbour/contact-sheet.mjs --snapshot FILE --origin URL --out DIR` | GPU |
| Arrival readiness smoke | `node scripts/harbour/arrival-smoke.mjs --url http://127.0.0.1:4180/` | GPU |
| Live receipt after deploy | `npm run smoke:live -- --url https://pharosville.pharos.watch --sha FULL_COMMIT_SHA --receipt outputs/perf/canonical.json` | any |

The steady assertion replays pinned fixtures. Before running `--assert`, record
matching `CALM` and `DANGER` data as `outputs/perf/CALM.json` and
`outputs/perf/DANGER.json` ([snapshots](#snapshots-goldens-and-baselines));
without a pinned fixture the verdict is UNVERIFIED.

GPU lanes exit `0` PASS, `1` FAIL or **`78` SKIP/UNVERIFIED** (no real GPU,
unknown GPU identity, CI, or missing evidence), never a false PASS. CI runs only
`perf:bytes`, inside `validate:build`.

## Origin and load

Build separately; the harness never writes `dist/`. For A/B, start a second
origin with its own `--dist` and `--port` and pass `--compare-url`; A and B are
interleaved, reversing order each round. Runs are serial.

| Config | Network |
| --- | --- |
| `none` / `igpu` | unthrottled / integrated-GPU profile |
| `cable` | 20 Mbps, 20 ms |
| `fast4g`, `fast4g+cpu4` | 9 Mbps, 40 ms; optionally CPU ÷4 |
| `3g` | 1.6 Mbps down, 0.75 Mbps up, 400 ms |

A repeat sample clears cache and storage **before its seed**, then seeds and
revisits under the **same lock**. `--repeat-delay 65000` gives a distinct
over-60-seconds arm. An immediate repeat is not evidence for cross-deploy or
rollback behaviour; change the deployed build between visits for that.

The origin loads `PHAROS_API_*` through Vite's development environment, bundles
the real Pages Function in memory, forwards validators and never prints the key.
It serves `public/_headers`, static validators and text compression. **It is not
a CDN emulator:** HTTP/1.1, no Cloudflare edge cache, no edge latency. Confirm
compression, caching and MIME on live Pages; never publish localhost cache
timings as CDN truth.

Every valid load sample requires `pv:first-frame`, **`pv:first-fleet-frame`**, a
rendered model revision with boats, crossfade start (`data-pv-live`) and poster
removal. A missing mark is a failure, never an earlier empty-frame win. Wire
counters exclude in-flight partial bodies and unattached worker traffic; moving
the observation boundary is not a byte saving.

`os.loadavg()` is captured around each sample; any value above `--max-load`
(default min(4, 75% of logical CPUs)) marks it `contended`. This is a heuristic,
not GPU or thermal isolation. Use a quiet machine, n≥5 for cold fast4g and n≥3
for other arms. HTTP-cold does not clear GPU-driver shader caches. PASS means the
capture contract completed, not that a timing budget passed or a speedup exists.

## Static byte gate

The ledger reads built HTML entry, modulepreload and fetch-preload URLs
(including inert `data-pv-preload` hints), then the eager hull, prop and civic
files from their manifests, plus layout, sea, cells, lighthouse, emblem metadata,
shell, fonts and poster. It is a conservative eager frontier: `hull-stages`
counts even where it is not awaited. Decorations, `wreck_kit.items` and live API
bodies are excluded. It reports stored bytes and deterministic gzip/Brotli
estimates, not promised CDN wire sizes.

`budgets.json` holds measured sizes **+5%**. Totals, categories and individual
media ceilings fail closed, and unbudgeted media fails. The gate compares against
`legacyTotals`/`legacyCategories`, the frontier those budgets were measured on;
the complete `totals` are reported but not yet budgeted. There is no
auto-rebaseline: review the ledger, record why the size changed, then set the new
measured +5%. A transport or hash cutover migrates media keys; it leaves no
obsolete ceiling and exempts no new file.

## Snapshots, goldens and baselines

- Record API data once with `--record-snapshot FILE`, then reuse it for both
  arms. Replay keeps bodies, status and source ages, anchors the advancing clock
  and RNG to the snapshot epoch, keeps rAF and performance clocks real, and labels
  API latency **replayed**. Real service latency needs a separate live arm.
- `--filmstrip N --interval MS` captures fixed-simulation-step normal motion.
- Weather matrices assert the **effective** band. Production ignores development
  overrides, so use matching frozen API data rather than label an unchanged
  scene “storm”.
- Reviewed summaries belong in `scripts/perf/baselines/`; captures belong in
  `outputs/`. Persist a baseline only with its hardware, contention state, pinned
  URL and configuration. Different cameras, CPU/network profiles or machine
  states are not a controlled A/B.

Every PNG has a `.provenance.json` sidecar: browser, backend and driver, build
identity (served source hash in DEV, else document/JS/CSS content hash), fixture
hash, viewport, DPR and effective state. Comparison needs a receipt for every
frame with matching GPU, browser, backend, driver, fixture, viewport, DPR and
effective state; build hashes may differ but must be known. Missing receipts are
**UNVERIFIED** and exit nonzero. Numerical screening never authorizes a scenery change: inspect
native-resolution stills and motion.

## Frame measurement

`?prof=1` exposes `window.__harbourProf.snapshot()`: the last **1200** CPU frames
(about 20 s at 60 Hz) with `{frame,revision,tier,dpr,cpuMs,rafGapMs,tags}` and
p50/p95/p99. `frames`, `ms` and `max` are since `reset()`. Stage tags describe
submitted CPU work and observed uploads, not inferred GC or GPU waits.
`?prof=gpu` adds elapsed queries, submitted material/caster draws and
render-target sizes, and owns the GPU queries exclusively.

Every shot installs a bounded Long Tasks observer **before navigation**. Browser
attribution can be missing, so do not call every task application work. The CPU
ring resets at the steady-window boundary while Long Tasks span arrival too;
split them at `pv:first-fleet-frame`. For long sessions keep raw rAF intervals.
Measure profiler overhead against instrumentation-off controls (`--prof none`)
before quoting a gain.

`perf:frame --assert` requires real GPU evidence, quiet load averages, pinned
fixtures, day/night/storm coverage and stable quality, DPR and program counts:

| Arm | Gate |
| --- | --- |
| Default | frame-interval p95 ≤16.7 ms (max recorded separately) |
| `--cpu-throttle 4 --prof 1` | CPU submission p95 ≤8 ms and no Long Tasks after first fleet |
| `--prof gpu` | completed, non-disjoint GPU samples |
| `--baseline FILE --max-gpu-ratio 0.7` | Lite's 30% GPU reduction; use `1` for non-regression |

The baseline must be a quiet PASS matching fixture, device, browser, backend,
viewport and effective state. Frame intervals, CPU submission and GPU time are
distinct clocks, not presentation timestamps. `--snapshot 'outputs/perf/{weather}.json'`
feeds a built CALM/DANGER matrix; a single-state matrix cannot pass the full gate.
A paced run (`--paced`, `--live-clock`) does not prove pan/zoom, selection,
revision installs or hide/resume: script those and keep the script with the
receipt.

**Unverified targets.** CPU4 frame CPU p95 ≤8 ms and p99 ≤12 ms; no application
Long Task ≥50 ms after first fleet over ten minutes; cold arrival ≤2 tasks, none
over 100 ms under CPU4. First complete fleet: warm ≤2.5 s; cold fast4g median/max
≤8/10 s; CPU4 fast4g ≤12/15 s; provisional 3G ≤30/40 s. Never count an empty
render as a faster fleet. CPU throttling and emulation are proxies: physical
Safari, Apple and iGPU rows stay **SKIP** until measured on the device.

## Soak

Soak asserts by default; `--diagnostic` collects without a verdict. Growth, an
unrecovered scenario or an unexpected console error exits **1**; unsupported
counters, missing phases or too few samples are **UNVERIFIED (78)**.

```bash
npm run perf:soak -- --assert --snapshot outputs/perf/api-snapshot.json --out outputs/perf/soak-remount
npm run perf:soak -- --assert --mode mounted --minutes 30 --interval 30000 --snapshot outputs/perf/api-snapshot.json --faults --out outputs/perf/soak-mounted
npm run perf:soak -- --assert --mode mounted --minutes 30 --snapshot outputs/perf/api-snapshot.json --faults --reduced-motion --audio --out outputs/perf/soak-reduced-audio
```

**Sensitivity floor.** The verdict (`soak-summary.mjs`) reads the late half of
the contiguous post-warm-up samples (at least four). A counter grows when its
last-third median exceeds its first-third median by more than the tolerance and
its slope is positive:

| Counter | Tolerance |
| --- | --- |
| Heap | larger of 1 MiB and 5% |
| GL geometries, textures, programs | 1 |
| DOM listeners, workers, open audio contexts | 0 |

A slower leak passes, so lengthen the run rather than read a plateau as proof.
Heap without `--gc` includes garbage; forced GC is intrusive. Logical GL counts do
not measure resident VRAM.

Mounted mode keeps one tab and refreshes all seven feeds, opens the ledger and
Keeper's Log, and synthesizes visibility changes. `--faults` injects one worker
error and one `WEBGL_lose_context` loss/restore; only those two injected notices
are allowed on the console. Synthetic visibility does not prove OS sleep or
audio-route behaviour. Use a replay whose refreshes succeed; outages have
separate tests.

## Contact sheet and frame analysis

```bash
node scripts/harbour/contact-sheet.mjs --snapshot outputs/perf/api-snapshot.json --origin http://localhost:5173/ --out outputs/perf/contact --filmstrip 3
node scripts/harbour/analyze-frame.mjs outputs/perf/contact/heart-t11.png --tower 760,330,16,65 --band 560,210,480,300 --fire 746,270,55,55 --region 300,600,1000,250
```

The default matrix has 18 cases: eight heart hours, overview day/night, DANGER,
stale day/night, unavailable PSI, 8% off-peg, a held rising front, 834×1112 touch
and 2560×1080. It asserts that DEV overrides took effect and writes `sheet.jpg`,
`manifest.json` and `index.html`. Production ignores those overrides, so it
refuses there. Thumbnails are not art approval.

Analysis boxes are **physical pixel** `x,y,width,height`; all four are required
and none is detected or scaled. Inspect the native image and choose boxes for
each view and size.

- **Hero band share:** linear Rec.709 luminance; the share of band pixels
  (excluding the tower) at or above the tower box's mean. Daytime target ≤0.25.
- **Fire share:** the fraction of the image's brightest `ceil(N×0.007)` pixels
  inside the fire box; cutoff ties count proportionally.
- **Bright specks:** 8-connected islands at L*≥85 of at most nine pixels, per
  10,000 region pixels (`--speck-l`, `--max-speck-area`).
- **Region means:** CIE L* and HSL saturation per pixel. These do not establish
  haze coherence, readable print or calm motion.

## Checks and live receipt

Browser-free checks: `npx vitest run tests/qa`, `npm run test:script-tests` and
`npm run test:guard-scripts`.

`arrival-smoke.mjs` checks the first nonempty fleet, simulation `ready`, lifecycle
`READY`, `drawn === readiness.boats` at one revision, poster removal and a clean
console. The local deploy gate runs it beside the load tripwire.

The live receipt records the SHA, document and asset-registry identity, header
and endpoint checks, and freshness warnings. Captures used as release evidence
must come from the built artifact and match that identity.
`.github/workflows/release.yml` alone publishes releases.
