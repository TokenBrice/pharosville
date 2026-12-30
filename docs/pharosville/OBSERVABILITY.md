# PharosVille Observability

Last updated: 2026-12-30

Monitoring, incident response, external probes, client error reports and KV
durability for `https://pharosville.pharos.watch/`. Deploys, rollback, key
rotation and data sync live in [OPERATIONS.md](./OPERATIONS.md); cache and header
rules in [SECURITY_HEADERS.md](./SECURITY_HEADERS.md).

| Need | Section |
| --- | --- |
| Something is failing now | [Monitoring and incident response](#monitoring-and-incident-response) |
| A coin-panel reading is missing | [On-demand panel readings](#on-demand-panel-readings) |
| Configure the uptime monitor | [External monitoring](#external-monitoring) |
| Read visitors' browser failures | [Client error reports](#client-error-reports) |
| Keep reports for 30 days | [Bind KV for durability](#operator-action--bind-kv-for-durability) |
| Prove a report was stored | [Canary probe and KV readback](#the-canary-probe-and-independent-kv-readback) |

## Monitoring and incident response

The reliability domains are static Pages delivery, the `/api/*` relay, upstream publications,
and diagnostic KV persistence. A saved 200 proves useful service, not upstream recovery.

`functions/api/_outcomes.ts` owns the pure proxy and external-probe classifiers. Every world
and panel response is classified; sampled records have exactly `event`, `endpoint`, `outcome`,
`statusClass`, `latencyBucket`, `release`, and `sampleRate`:

- `PHAROSVILLE_PROXY_OUTCOME`: `cache-hit`, `upstream-success`, `upstream-4xx`,
  `upstream-5xx`, `timeout`, `fetch-error`, `stale-fallback`, `not-configured`, or `rejected`.
- `PHAROSVILLE_PROXY_RESPONSE`: `outcome=response`, counting the final visitor status separately.
  A 503 answered by last-good JSON emits upstream-5xx/5xx, stale-fallback/2xx and response/2xx.

Failures and fallbacks are logged at 100%; normal hits/successes and their paired response counts
at 1%. Weight each record by `1 / sampleRate`; never compute a failure ratio from raw counts. One
request may carry both a failure and a fallback outcome: do not add them as separate requests.
Latency is total relay time (`lt100ms`, `lt1s`, `lt8s`, `gte8s`). Endpoint is an allowlisted key or
`unlisted`, never a subject, path or query, and no ray, country, IP or user agent is recorded.

Count visitor requests with weighted `PHAROSVILLE_PROXY_RESPONSE` records. A world
stale-while-revalidate (SWR) answer counts as `cache-hit`, plus `stale-fallback` if it carries
Warning 110. Each failed background refresh adds a full-rate `PHAROSVILLE_PROXY_OUTCOME` with
its own latency and **no** additional visitor response. A successful refresh adds no response count.

- `upstream-4xx` includes proxy credential/quota failures (401/403/429) and ordinary rejections.
  Check the unsampled `pharosville-api-proxy` failure line for `upstream_http_failed` and
  `upstreamStatus`. Upstream 5xx emits `upstream-5xx` and `upstream_5xx`.
- `timeout` corresponds to `upstream_timeout`. For `fetch-error` (5xx), inspect
  `upstream_fetch_failed` and `errorKind` for transport errors, malformed JSON or invalid responses
  (including redirects, 204 and 200 error envelopes).
- Failure lines can carry `ray` and `country`. `PHAROSVILLE_EDGE_CACHE_FAILED` reports cache read
  and write failures without sampling. Logs are console-only. Pages tails provide no retained
  aggregate, and there is no RUM or analytics.

Watch for these sustained signals when a retained/weighted log view is available:

- final `/api/*` 5xx ratio above 1% over 10 minutes or five failures in five minutes;
- three upstream 5xx, timeouts or fetch errors in 10 minutes (background refreshes included), even if
  stale responses are 200;
- cache failures, missing proxy configuration, publication-age degradation, failed synthetic KV
  storage/readback, post-deploy smoke failure and scheduled-canary failure.

`smoke:live` fails on essential endpoint/contract violations; unavailable safety grades, stale data
and schema-legal findings are warning annotations. `--strict-freshness` (or
`SMOKE_STRICT_FRESHNESS=1`) promotes the warnings to failures. Adding `--warn-enrichment-freshness`
keeps one of them a warning: safety grades published late, but under 4 hours old (16 producer
intervals). Their HTTP errors, Warning 110 and longer delays still fail, as does any finding on another
endpoint.

The daily canary uses both flags and fails only when a second smoke, five minutes later, fails too. The
first smoke makes a cold edge refresh its copies; the second must run inside their 900 s cache life, or
it meets expired copies and reports Warning 110 again. Inspect annotations even on green runs.

The deploy workflow probes the immutable deployment; `.github/workflows/canary-smoke.yml` probes the
canonical host daily at 07:23 UTC. Both depend on GitHub Actions. **External monitoring** is the
independent channel; repository code alone cannot activate it or prove alert delivery.

On an incident:

1. Run `npm run smoke:live -- --url https://pharosville.pharos.watch`, then repeat with
   `--strict-freshness` to distinguish contract/availability failure from delayed publications.
2. Check root delivery and `/api/chains` status, Warning and source age. A Warning-110 200 is
   degraded service; inspect upstream-failure outcomes before calling it recovery.
3. In a Function tail, check server bindings for `not-configured`, credentials for 401/403 and
   quota for 429. Separate request rejections from upstream failures, cache failures and projection
   errors. Keep credentials out of tickets, commands and logs.
4. Check the three on-demand panel canaries below; panel failure must not become a world signal.
   Check KV storage signal/readback separately: ingest acceptance alone is not persistence.
5. Fix forward through the protected release path; check headers and branch posture with the
   [routine checks](./OPERATIONS.md#routine-checks). Rerun live and strict smoke after the fix.
   Resolve after two successful external observations. Retain endpoint key, outcome, source age,
   workflow URL and deploy SHA.

### On-demand panel readings

Requests happen only when an admitted viewport opens the matching coin-panel section. Paths are exact
allowlists: unknown ids and extra, reordered or encoded queries get 404, and methods other than GET
get 405.

| Reading / log key | Allowlisted path | Producer cache cap | Source evidence |
| --- | --- | --- | --- |
| Depeg events / `depegEvents` | `/api/depeg-events?stablecoin=<runtime-id>&limit=30` | 900 s | `_meta` / source age, 900 s budget |
| Reserves / `stablecoinReserves` | `/api/stablecoin-reserves/<runtime-id>` | 14,400 s | live/estimated/static provenance; liveAt and sync independently bounded to 8 hours |
| DEX liquidity / `dexLiquidity` | `/api/dex-liquidity` | 1,800 s | shared runtime-active map; source age and each coin observation, 3,600 s budget |

The registry and cron map are authoritative for producer caps. Normal cache keys are
`https://pharosville.pharos.watch/api/__projection/pv5` plus the exact path/query; last-good keys
prepend `/api/__last-good` to that epoch path, and both prefixes return 404/no-store to public
requests. Panel cache misses are synchronous. Upstream 401/403/429, 5xx, timeouts and failed or
invalid fetches return saved 200 JSON up to 24 hours old with Warning 110 and no-store, or JSON
502 without a copy. Both preserve current `Retry-After`. Other upstream 4xx keep their status
without fallback. The proxy replaces malformed or non-JSON 4xx bodies with controlled JSON.

States, evidence rules and retained fields are specified in
[CONTRACTS.md](./CONTRACTS.md#on-demand-panel-readings). An empty depeg history is not a failed
request, and panel readings never change fog, ship pose or a world threshold.

Live smoke includes these as public, unauthenticated canaries plus blocked variants, using
`usdc-circle` for depegs/reserves and the shared DEX map. It checks projected shapes, source age,
Warning 110 and the live DEX response's 30 KB gzip ceiling. If one fails, check upstream
publication/provenance and server logs before changing a projector or age budget.

## External monitoring

**Operator action: this cannot be configured from the repository.** The monitor lives in a
third-party dashboard. Apply the settings as written unless the stated reasoning no longer holds.

### What to probe

Two targets, no more: a monitor is a liveness signal, and `scripts/smoke-live.mjs` already covers the
full endpoint matrix.

| Target | Expect | Proves |
| --- | --- | --- |
| `https://pharosville.pharos.watch/` | `200`, HTML | Pages static delivery |
| `https://pharosville.pharos.watch/api/chains` | `200`, body contains `"chains"`; classify Warning/age separately | Relay availability; publication health is separate |

`/api/chains` is inexpensive, with a 1800-second source freshness budget
(`API_FRESHNESS_MAX_AGE_SEC` in `shared/lib/api-freshness.ts`). Each edge location caches it for at
most 900 seconds, so a warm location reaches upstream about four times an hour, and an edge-cache hit
does not exercise a new upstream fetch.

Do not monitor `/api/stablecoins`, `/api/safety-grades` or `/api/stability-index?detail=true`: large
payloads add load without improving the relay signal. There is no health endpoint, and none should be
invented: `shared/lib/pharosville-smoke-matrix.ts` asserts that `/api/health` returns `404`, so a
monitor pointed there alerts forever.

**No credential may appear in a monitor configuration.** Both probes are unauthenticated `GET`s; the
Function injects `PHAROS_API_KEY` server-side. Third-party monitors surface their configuration in
logs, exports, status pages and support tickets.

### Availability and degradation are separate

Use the fixtures in `functions/api/outcomes.test.ts` when wiring the monitor's response check:

| Probe class | Rule | Operational meaning |
| --- | --- | --- |
| available | 200, expected content, and (for chains) verified publication age ≤ 1800 s, no Warning 110 | Useful current response; cached success is not proof of a new upstream fetch |
| degraded | 200 with Warning 110, source age > 1800 s, or unknown/invalid/future source age | Useful saved/unverified readings; upstream recovery is unproven |
| unavailable | transport failure (status 0), non-200, or invalid expected content | Delivery/relay unavailable |

For the root, check 200/HTML only: it has no publication clock. For chains, derive conservative
publication age from `_meta.updatedAt`, `_meta.ageSeconds`, `X-Data-Age`, and CDN `Age` using the
same source-age rules as `shared/lib/source-freshness.ts`: take the larger of time since valid
publication and `max(valid metadata age, valid X-Data-Age) + Age`. `Age` alone never dates a
publication; absent or invalid source evidence is degraded. Never use probe time as publication
time. Feed this age, status and Warning to the pure `classifyProbe` contract.

Apply the three-bad/two-good threshold independently to availability and degradation. A keyword-only
UptimeRobot check cannot inspect source age or headers: keep its availability alarm, then add a
response-aware external check for degraded readings with the same cadence and owner. Until it exists,
mark external degradation monitoring **not configured**; the daily strict canary is not five-minute
coverage. Exercise failure and recovery once, keep the notification receipt and name the alert owner.

### Third-party monitor (primary)

Use the operator's UptimeRobot monitors, or an external service that supports these settings. Confirm
the plan supports three-failure/two-success hysteresis; never claim thresholds the provider cannot
express. This is the only signal outside both GitHub's and Cloudflare's failure domains.

- [ ] Monitor 1 — HTTP(s), `GET https://pharosville.pharos.watch/`, expect `200`.
- [ ] Monitor 2 — keyword monitor, `GET https://pharosville.pharos.watch/api/chains`, expect `200` and keyword `"chains"` present.
- [ ] Interval: **5 minutes** on both.
- [ ] Confirm-before-alert: **3 consecutive failures**; resolve after **2 consecutive successes**.
- [ ] Request timeout: **10 seconds**.
- [ ] Alerts: operator email plus one non-email channel (push or webhook).
- [ ] Verify the alert path once by pausing a monitor or pointing it at a deliberately bad path, then restore it.

### Why these values

- **Interval.** The Actions canary runs once a day. A 5-minute probe with a 3-failure threshold
  bounds detection to roughly 15 minutes; sub-minute alerting mostly reports deploy churn.
- **Failure threshold of 3.** The Function aborts a slow upstream at 8 s and returns `502`
  (`UPSTREAM_TIMEOUT_MS` in `functions/api/[[path]].ts`). Single blips at that boundary are ordinary,
  and alerting on them trains the operator to ignore the channel.
- **Timeout of 10 s.** It must exceed the Function's 8 s abort, or the monitor reports a timeout for
  a request the app answered with an error. It matches `SMOKE_TIMEOUT_MS` in `scripts/smoke-live.mjs`.
- **Two recovery successes.** Prevents a flapping upstream from resolving between failures.

If upstream 502s prove rarer than assumed, lower the threshold before shortening the interval, which
raises probe load from every region at once.

## Client error reports

`src/error-reporter.ts` posts browser failures (renderer, world-data, uncaught, unhandled rejection)
to `/_log`, handled by `functions/_log.ts`. Each accepted report is one line: a fixed token, then a
flat JSON object, so a log query can filter on `category` or `code`.

| Token | Means |
| --- | --- |
| `PHAROSVILLE_CLIENT_ERROR` | A real visitor's browser failed |
| `PHAROSVILLE_CANARY_PROBE` | The scheduled synthetic probe, not a real failure |

Neither token is a prefix of the other, so a search for real errors never matches a probe. The
reporter caps itself at five admitted reports per page visit and the Function rate-limits each client
IP to one report per 10 seconds; a silent day is normal, and a burst of identical `code` values is the
signal.

Delivery is serialized, spaced by at least ten seconds, honours `429 Retry-After`, stops on permanent
4xx and tries transient failures at most three times. A `hidden` document pauses the queue until
visible again. `pagehide` drops queued reports and leaves any in-flight `keepalive` POST running.
Browser and server keep only category, controlled code, release, time and sanitized source locations.
They omit free-text messages, selection URLs, user agents and IP-derived dimensions. Bodies stay
below 4 KiB. Local history keeps ten entries for at most 24 hours.

PharosVille has no usage analytics or RUM. Check the Cloudflare dashboard separately for injected
analytics: repository checks cannot inspect dashboard settings.

### Read path

**Live tail — all plans, nothing is stored.** This is the only zero-setup view:

```bash
npx wrangler pages deployment tail --project-name pharosville --search PHAROSVILLE_CLIENT_ERROR
```

The dashboard equivalent is **Workers & Pages** → `pharosville` → the
deployment → **View details** → **Functions**. It stops at 100 requests per
second and holds at most 10 concurrent viewers.

**Do not wait for Workers Logs or Logpush here.** Cloudflare documents both for Workers, not Pages
Functions, whose logs are not persisted. Only the KV binding below makes these reports survive.

There is deliberately no authenticated read endpoint for these reports: it would add a secret and a
public route to save an operator a CLI call they are already authenticated for.

### Operator action — bind KV for durability

`wrangler.toml` binds `CLIENT_ERROR_KV` to the `pharosville-client-errors` KV namespace so
reports survive 30 days once deployed. Without a binding the Function still works and logs to the
live tail only. To provision or replace the namespace:

1. Create the namespace and note the id it prints:

   ```bash
   npx wrangler kv namespace create pharosville-client-errors
   ```

2. Set the `[[kv_namespaces]]` stanza in `wrangler.toml` to that id through a reviewed pull request.
   The binding name **must** be `CLIENT_ERROR_KV`, and a placeholder id breaks `wrangler pages deploy`:

   ```toml
   [[kv_namespaces]]
   binding = "CLIENT_ERROR_KV"
   id = "<id from step 1>"
   ```

   `wrangler.toml` sets `pages_build_output_dir`, so it is the source of truth for this Pages
   project's bindings and the dashboard shows them read-only: KV cannot be bound there. The
   namespace id is not a credential. Secrets such as `PHAROS_API_KEY` stay in `wrangler pages secret put`, never in this file.
3. Deploy — a binding only reaches a deployment built after it was added.
4. Verify the production deployment's Functions binding is named exactly `CLIENT_ERROR_KV`
   and targets that namespace (not just the preview environment). Configure readback credentials
   below, dispatch the canary and confirm independent retrieval of its exact run key. A 204 alone
   does not verify the binding. Probes have their own prefix and never enter the real-error count.

Read the stored reports, newest last (keys sort by timestamp):

```bash
npx wrangler kv key list --remote --namespace-id <id> --prefix "PHAROSVILLE_CLIENT_ERROR:$(date -u +%F)"
npx wrangler kv key get --remote --text --namespace-id <id> "<key>"
```

The day's report count is the length of that listing. Each ordinary key is
`<TOKEN>:<ISO timestamp>:<random UUID>` and expires after 30 days
(`KV_TTL_SECONDS` in `functions/_log.ts`). KV is eventually consistent, so distinct keys are safe
where a per-day counter would lose concurrent increments.

Free-tier KV allows 1,000 writes per day. A widespread failure can exhaust that; the writes then fail
silently and the console line remains the only record. A full quota must never cost a visitor their
response.

### The canary probe and independent KV readback

`.github/workflows/canary-smoke.yml` POSTs one synthetic report daily and asserts 204/no-store,
GET→405 and cross-origin POST→403. `x-pharosville-canary: 1` only labels the caller as synthetic;
anyone can send it, so it grants no authority or extra rate-limit budget.

A unique `x-pharosville-canary-run` token (1–80 ASCII letters, digits, underscores or hyphens; others
get 400) chooses the KV key `PHAROSVILLE_CANARY_PROBE:run:<token>`. Ordinary reports keep
timestamp/UUID keys and never receive storage information.

Only synthetic requests receive `x-pharosville-storage`: `accepted` after KV resolves,
`not-configured` for an absent binding, or `failed` for a rejected write or a two-second deadline.
Ingest stays 204/no-store in all three cases, and real reports never wait for KV. The canary fails on
`failed` or a missing signal; an absent binding emits an explicit **not configured** notice, which is
neither a persistence PASS nor an outage.

To enable readback (operator-only):

1. In Cloudflare **My Profile → API Tokens → Create Custom Token**, grant only account permission
   **Workers KV Storage: Read**, restricted to the account owning this namespace. Do not grant edit,
   zone or API-key access. KV tokens may cover the account's namespaces; use a dedicated account
   if namespace isolation is required. Store the token directly as GitHub repository secret
   `CF_KV_READ_TOKEN`, never in a file, command argument or monitor.
2. Store the namespace id as repository secret `CLIENT_ERROR_KV_NAMESPACE_ID`, and the id of
   the account owning it as repository secret `CLOUDFLARE_READBACK_ACCOUNT_ID`. Confirm all three refer
   to the binding's account. The canary has no environment, so it cannot read the deploy credentials:
   keep `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` confined to the `production` environment
   ([RELEASES.md](./RELEASES.md#required-github-settings)).
   Enter values through **Repository Settings → Secrets and variables → Actions → New repository
   secret**; do not paste values into issue comments or workflow output.
3. Confirm the deployed `CLIENT_ERROR_KV` binding (read-only) in Pages Settings → Bindings; change it
   in `wrangler.toml` and redeploy if it is wrong. In **Actions → Canary smoke → Run workflow**, select the released
   main revision.
4. Confirm storage `accepted` followed by “KV readback: retrieved the synthetic report”. Missing
   secrets/binding yield **not configured**, not proof of durability. A green run with that notice
   still requires operator setup. Wrong namespace/account or accepted-but-not-found fails readback.

When all secrets exist and storage was accepted, `scripts/pharosville/kv-readback.mjs` reads the exact
run key through the authenticated Cloudflare API. Six attempts wait 0/5/10/15/30/15 seconds, each with
a ten-second deadline. Missing records, 429/5xx and transport failures retry within that budget;
authentication refusal and invalid records fail immediately, and exhaustion after acceptance is a
failure, never a skip. The script never prints response bodies, tokens, ids or URLs. If readback
fails, verify account/namespace alignment, token permission, KV quota and the write signal first.

Offline regression checks:

```bash
npx vitest run functions tests/qa/kv-readback.test.mjs
node scripts/check-guards.test.mjs
```
