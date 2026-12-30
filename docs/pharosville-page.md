# PharosVille Route Contract

Last updated: 2026-12-30

PharosVille is a living stablecoin harbour at
`https://pharosville.pharos.watch/`: a woodblock-printed archipelago of eight
chain ports around the Pharos of Alexandria. Every active core stablecoin is a
boat sailing between its chains' harbours in proportion to its supply, while
tokenized funds anchor separately in Reserve Anchorage. The world carries the
meaning; exact readings appear only on demand, in the hover tag, the side panel
and the ledger.

## Entry and trust boundary

- The browser uses same-origin `/api/*` endpoints only; the Pages Function
  holds `PHAROS_API_KEY` and proxies the allowlisted reads.
- The world loads only after both the physical screen and current viewport
  independently satisfy the 720×600 size profile (long side × short side),
  which admits desktops, laptops, unfolded foldables and tablets. Dimensions are
  sorted, so these are size tests, not an orientation or aspect-ratio gate. Blocked viewports render DOM guidance
  without fetching world data or importing three.js and its media.
- First paint is a poster of the harbour (an illustration, no live numbers)
  that crossfades into the first live frame. The production renderer is
  three.js/WebGL2; if it cannot start, the poster stays up with the guide and
  Pharos links. There is no graphical fallback renderer.

## What the world means

| World element | Meaning | It must not imply |
| --- | --- | --- |
| Boat | one active stablecoin; hull family by peg currency, size by supply class | issuer activity or operations |
| Circuit | the boat docks at each chain's pier for a share of its time equal to its supply share there | a real transfer or bridge volume |
| Pier | a chain harbour, sized by the supply it holds | chain health from one cue |
| Lighthouse beam | the Pharos Stability Index score and band | total market health from one cue |
| Sea state | the off-peg share of supply | confirmed stress from stale evidence |
| Weather | DEWS stress signals | a forecast |
| Fog | stale or missing data | calm |
| Wreck Cove | the 135-entry register of dead (92) and frozen (43) stablecoins | a current depeg or a live reading |

## Interaction and motion

- The resting frame is the world plus three small HUD corners, the Three-Point
  Maritime Folio. `CornerMark` (top left) holds the wordmark, live dot, Search
  `/`, Ledger `L`, Help `?` and one Live Harbour Dispatch line. `PortolanStrip`
  (bottom left) goes to the eight chain ports, The Pharos, The Shoals and Wreck
  Cove. `NauticalInstruments` (bottom right) hold the altitude views `1`–`3`, the
  compass, Names `C`, Eight Views `W`, Home `H`, print `P`, Sound `M` and the light.
- Exact readings stay on demand (D11): hover shows a tag, click opens the side
  panel, and Escape closes the top layer.
- Pan and zoom stay inside the harbour; the sim is deterministic in wall-clock
  time, so a reload never teleports the fleet.

## Media

Runtime media is same-origin: stablecoin and chain logos, and the checked
files under `public/harbour/` (the three archipelago cells, the Pharos, the
port monuments, the civic and boat kits, flora and ground-cover instances, the
occlusion BVH, the sea mask, the emblem and crest atlases, the posters).

## Non-goals

- world rendering on phones or folded foldables (below the 720×600 size profile)
- client-side upstream API calls or credentials
- wallet, trading, custody, accounts, or financial advice
- inferred transfer, bridge-volume, or issuer-operation semantics
- a second renderer or invented fallback market data
