# PharosVille Security Headers Policy

Last updated: 2026-12-30

## Scope

This policy covers:

- Browser and static routes served from `pharosville.pharos.watch`
- Pages Function API responses under `/api/*`
- Client error log responses under `/_log`

## Required response headers

The following headers are required for production responses:

### Static routes

- `strict-transport-security: max-age=31536000; includeSubDomains; preload`
- `x-content-type-options: nosniff`
- `x-frame-options: DENY`
- `referrer-policy: strict-origin-when-cross-origin`
- `permissions-policy: accelerometer=(), ambient-light-sensor=(), autoplay=(), battery=(), camera=(), clipboard-read=(), display-capture=(), document-domain=(), encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(self), serial=(), sync-xhr=(), usb=(), web-share=(), xr-spatial-tracking=()`
- `cross-origin-opener-policy: same-origin`
- `cross-origin-resource-policy: same-origin`
- `content-security-policy: default-src 'self'; base-uri 'self'; object-src 'none'; img-src 'self' data: blob:; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'`

`img-src blob:` and `script-src 'wasm-unsafe-eval'` are required by the world, not optional slack. GLB textures decode through blob URLs, and the Harbour's GLBs (the three archipelago cells, the Pharos, the boat kit) are meshopt-compressed, so the decoder must instantiate WebAssembly. Workers (sea-SDF decode, sim warm legs, planning) are same-origin scripts and need no extra source. Without them the deployed site can fail to load its world while the dev server — which sends no CSP — looks correct. `'wasm-unsafe-eval'` permits only WebAssembly compilation; JavaScript `eval` stays blocked. The static validator requires both sources.

The document carries no inline script, so `script-src` pins no `'sha256-…'` source. `index.html` paints the poster and the arrival card from `public/arrival-shell.css` with no inline style block, style attribute or event handler, and needs no `unsafe-inline`. Identity, the guide and the analytics links remain useful with no JavaScript or a failed entry module. `src/client.test.tsx` fails if an inline script or a pinned hash returns.

Every Permissions-Policy feature is denied with `()` except two, which are same-origin only with `(self)`: `fullscreen` and `screen-wake-lock`. They are kept for the Garden-era Stay mode (fullscreen, screen awake), which the Harbour has not ported yet; tighten them to `()` only together with the validator. Under `()` the deployed site refused both requests; the dev server sends no headers, so Stay only worked locally. No other origin may use either feature. The static validator (`SELF_ONLY_PERMISSIONS_POLICY_FEATURES` in `scripts/pharosville/check-security-headers.mjs`) requires `(self)` for these two and `()` for everything else. The JSON API and `/_log` responses add the same Permissions-Policy string from `BASE_SECURITY_RESPONSE_HEADERS` in `functions/_shared.ts`, together with HSTS, `nosniff`, `X-Frame-Options: DENY`, the referrer policy and CORP `same-origin`; they serve no document, so the two `(self)` grants are inert there.

Opt-in sound adds no header source. Its `AudioContext` is created only inside user activation — a Sound click, `M`, popover mode selection, or a remembered-on gesture outside the sound controls — and its lazy procedural chunks are same-origin script. The two AudioWorklets, the lookahead limiter (`src/harbour/audio/worklets/audio-limiter.worklet.ts`) and the FDN reverb (`src/harbour/audio/worklets/audio-reverb.worklet.ts`), load through Vite's `?worker&url` as hashed same-origin static module assets under `/assets/` (served with the `/assets/*` headers): zero `blob:`/`data:` URLs, zero `SharedArrayBuffer` and zero `_headers` relaxation, because `script-src 'self'` already admits them. `npm run audio:csp` builds a spike and verifies both assets, MIME/nosniff, CSP headers and an offline render under `scripts/perf/origin.mjs` (or the exact `public/_headers` parser when no local API key is configured). Verify sound on the deployed site after any `autoplay` policy change; that path has not been measured under production headers.

After explicit Sound opt-in, `default-src 'self'` and `connect-src 'self'` already permit optional same-origin files from `/harbour/audio/` (hashed into `/harbour/_immutable/*` at build time) without CSP changes, `blob:`, `data:`, `SharedArrayBuffer` or third-party origins.

PharosVille ships no usage analytics or RUM. The dormant Google Analytics integration and external analytics CSP hosts have been removed. Dashboard-injected scripts must also remain disabled; the document policy permits no external script or connection origin.

Static cache policy in `public/_headers`:

| Path | `Cache-Control` |
| --- | --- |
| `/assets/*` (Vite hashed chunks) | `public, max-age=31536000, immutable` |
| `/harbour/_immutable/*` (content-addressed media, packs, posters, fonts, shell CSS) | `public, max-age=31536000, immutable` |
| `/logos/*`, `/chains/*` (stable names) | `public, max-age=86400` |
| `/asset-registry.json`, `/arrival-shell.css`, `/fonts/*` | `public, max-age=0, must-revalidate` |

Never apply immutable caching to stable `/harbour/*` names.
The build's single generated registry selects all hashed references and the deployment retains exactly
the current and previous release's objects (see [OPERATIONS.md](./OPERATIONS.md#immutable-media-and-the-two-release-window)).

Addressed `.glb.br` objects use `Content-Type: model/gltf-binary`; `.pack.br` and `.bin.br` use
`application/octet-stream`. All three carry `Content-Encoding: br`, so the browser's HTTP stack
delivers decoded bytes to the runtime. These are explicit encoded URLs, not `_headers`-based content
negotiation: there is no JS Brotli inflater and no double-decode branch. Legacy development `.glb.gz`
objects remain gzip files inflated in JS only when gzip magic is present. MIME/nosniff, encoding,
ETags/304s and decoded hashes must be checked on Pages for Chrome/Edge, Firefox and Safari before release.
The scene, worker and WASM CSP is unchanged.

### API responses (`/api/*`)

- Use the API CSP from `functions/api/[[path]].ts`: `default-src 'self'; base-uri 'self'; object-src 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'`, plus `cross-origin-opener-policy: same-origin`. The upstream origin never appears in a browser-facing policy: only the Function talks to `PHAROS_API_BASE`.
- Add `x-pharosville-proxy: 1`.
- Forward only the allowlisted upstream response headers: `age`, `cache-control`, `content-type`, `etag`, `retry-after`, `warning`, and `x-data-age`.
- Clamp `max-age`/`s-maxage` to the endpoint's cache TTL; `no-store` or `private` responses are never cached at the edge.
- Only a 200 JSON body is projected and cached. An upstream `4xx` keeps its status and is forwarded with the allowlisted headers and its body **unprojected**, so a non-JSON `4xx` passes through with its own `content-type`; `nosniff` and the API CSP keep it inert. Clients must branch on status before parsing. The Function's own errors are always JSON.

Cache and freshness semantics:

- **Edge hit.** A cached copy for the current projection epoch is served with its own headers and honours `If-None-Match` (304).
- **World endpoints (the seven polled by the harbour): PoP stale-while-revalidate.** On a fresh-cache miss with a last-good copy, the Function answers immediately from that copy with `cache-control: no-store` and `x-pharos-revalidating: 1`, and schedules one background upstream refresh per cache key. Only a complete 200 refresh replaces the cached copies; a failed, 4xx or 5xx refresh leaves the copy and stamps it stale. If the copy is already stale-stamped, or older than the endpoint TTL plus a 300 s grace window, the answer also carries `Warning: 110 - "Response is stale"`.
- **Panel endpoints (depeg events, reserves, DEX liquidity)** never use SWR: they fetch synchronously so an upstream 4xx is forwarded honestly.
- **Upstream outage.** A timeout, fetch error or upstream 5xx answers from the last-good copy (at most 24 hours old) with `Warning: 110` and `no-store`, else a JSON 502. The client demotes any `Warning: 110` payload out of `fresh`.
- **Ages.** `age` is forwarded from the edge cache; on last-good answers `x-data-age` is the upstream source age plus the time the copy sat in the cache. Cache TTL never extends the source's freshness budget.

### Client error log (`/_log`)

- Accepts same-origin `POST` only.
- Requires JSON, max body `4 KiB`, and rate-limits by client IP hash with a 10-second edge-cache window (`cache-control: public, max-age=10` on the rate-limit marker).
- Projects and truncates known fields before logging; it does not echo payloads.
- Answers `204` when accepted, else `400`, `403` (cross-origin), `405`, `413`, `415` or `429` (`retry-after: 10`).
- Does not send `cross-origin-opener-policy`, nor `Allow: POST` on the `405`, yet. When `functions/_log.ts` gains them (`same-origin`, as on `/api/*`), make them required here.
- Uses `cache-control: no-store` and CSP `default-src 'none'; frame-ancestors 'none'; base-uri 'none'`.

## Implementation locations

- Browser/static header policy: [public/_headers](../../public/_headers)
- API response hardening: `functions/api/[[path]].ts`
- Client error log hardening: `functions/_log.ts`
- Live verification command: `npm run check:security-headers`
- Static pre-deploy parser: `npm run check:security-headers:static`
- Live verification with endpoint payload guards: `npm run smoke:live -- --url https://pharosville.pharos.watch`
