/**
 * The "By eye" registry: every analytical visual cue in PharosVille, one clause each, mirroring the audio "By ear"
 * registry (src/harbour/audio/legend.ts DATA_CUE_CLAUSES). Dependency-free (type imports only) so the help sheet can
 * read it without loading the world runtime.
 *
 * Each clause names the one signal a cue carries, the endpoint it reads, the one visual channel (dimension) that
 * carries it — no two signals share a channel — its DOM twin (where the same reading is printed), what reduced motion
 * keeps, what missing or stale evidence shows (never calm), and whether it may print the reserved One Scarlet.
 * `scarletAllowed` is true only for observed distress: an observed depeg or a DEWS Danger cue.
 */
import type { EndpointKey } from "../model/types";

/** The world's visual channels: each carries exactly one signal. */
export type VisualChannel =
  | "beam-reach-sweep" | "beam-shutter" | "reef-placement" | "sea-swell" | "sky-weather" | "lightning-strike"
  | "mast-shapes" | "masthead-signal" | "selection-ring" | "stern-lamp" | "sumi-fog" | "keyblock-register"
  | "hull-silhouette" | "berth-circuit" | "linen-cover" | "wreck-form" | "civic-fire" | "office-dress"
  | "mover-hoist" | "grade-board" | "maiden-bunting"
  // P2-A fleet shipcraft, the silent cortège, custody threads, the cove's dignity and the opt-in chart lenses
  | "sail-reef" | "waterline-draft" | "courtesy-pennant" | "custody-thread" | "linen-stencil" | "wreck-patina"
  | "epitaph-carving" | "flag-dip" | "lens-grade-cloth" | "lens-tide-cloth" | "lens-flow-cloth" | "lens-chain-cloth"
  // P3-A/B Prism of the Pharos, Tide-Stone (Kaigan-ishi), Seven Alexandrian Nilometers & kinetic outer ports
  | "beam-prism" | "plinth-tide-stone" | "port-nilometer" | "port-portcullis";

export interface VisualCueClause {
  id: string;
  /** What the cue tells, in one sentence. */
  signal: string;
  /** The endpoint it reads; "register" = the bundled dead-coin register (no live endpoint). */
  endpoint: EndpointKey | "register";
  channel: VisualChannel;
  /** Where the same reading is printed for screen readers and keyboard users. */
  domTwin: string;
  /** What the cue shows under reduced motion. */
  reducedMotion: string;
  /** What the cue shows when its reading is missing, stale or incomplete (never a calm claim). */
  missingBehavior: string;
  /** May print the reserved One Scarlet alarm band: observed distress only. */
  scarletAllowed: boolean;
}

export const VISUAL_CUE_CLAUSES: readonly VisualCueClause[] = [
  { id: "psi-beam", signal: "The Pharos beam's reach, brightness and sweep follow the Pharos Stability Index score and band.", endpoint: "stability", channel: "beam-reach-sweep",
    domTwin: "Pharos panel and hover: PSI score, band and freshness.", reducedMotion: "The beam holds still at its reach; the band is printed, not swept.",
    missingBehavior: "An unknown or stale PSI leaves the lantern dark: no beam, never a calm sweep.", scarletAllowed: false },
  { id: "psi-shutter", signal: "A horn shutter narrows the beam when the PSI was computed without stress signals or depeg events.", endpoint: "stability", channel: "beam-shutter",
    domTwin: "Pharos panel: the PSI qualification sentence.", reducedMotion: "The narrowed beam is static; the shutter does not animate.",
    missingBehavior: "No shutter on a dark lantern; the qualification is printed only for a lit, current PSI.", scarletAllowed: false },
  { id: "shoals", signal: "Coins observed off peg raise the scarlet checkered distress flag at once, under way or at rest, and anchor on the pale reef, listing, with distressed canvas.", endpoint: "pegSummary", channel: "reef-placement",
    domTwin: "Shoals panel and hover: the boats aground, their deviation and the peg coverage.", reducedMotion: "Ships hold their list and flags without heeling motion.",
    missingBehavior: "Without peg readings no ship is sent to the reef; retained stale readings keep last-observed reef positions labelled Last observed.", scarletAllowed: true },
  { id: "sea-swell", signal: "The swell steps with the supply-weighted share off peg: breaks at 0.5%, 2% and 10%.", endpoint: "pegSummary", channel: "sea-swell",
    domTwin: "Shoals panel and Ledger sea-state key: the off-peg share and peg coverage.", reducedMotion: "The sea keeps its step's height without travelling swell.",
    missingBehavior: "Unknown peg readings, or unobserved supply that could change the step, withhold the step: the boot sea, never a calm one.", scarletAllowed: false },
  { id: "dews-weather", signal: "Cloud, wind and rain or snow follow the supply-weighted DEWS early-warning band.", endpoint: "stress", channel: "sky-weather",
    domTwin: "Storm-signal Station panel: the band, coverage and Alert-or-worse coins.", reducedMotion: "Cloud and precipitation hold position; no gusts or drifting rain.",
    missingBehavior: "Unavailable stress readings leave the sky without weather and the station reads unavailable.", scarletAllowed: false },
  { id: "dews-lightning", signal: "Lightning strikes only at DEWS Warning or Danger: one synchronized bolt and flash, at most one re-strike.", endpoint: "stress", channel: "lightning-strike",
    domTwin: "Storm-signal Station panel: the Warning or Danger band.", reducedMotion: "No strike or flash; the band is printed in the panel.",
    missingBehavior: "No strike without current stress readings.", scarletAllowed: false },
  { id: "storm-mast", signal: "The Storm-signal Station hoists one shape per DEWS step and a scarlet pennant at Danger.", endpoint: "stress", channel: "mast-shapes",
    domTwin: "Storm-signal Station panel and hover: the station sentence.", reducedMotion: "Shapes and pennant are hoisted without flutter.",
    missingBehavior: "No shapes are hoisted without a current stress reading; the station reads unavailable, never Calm.", scarletAllowed: true },
  { id: "masthead-signals", signal: "Up to five Alert-or-worse coins fly a masthead cone, drum or both: early warning, not a depeg.", endpoint: "stress", channel: "masthead-signal",
    domTwin: "Ship panel and hover: the signal sentence; station panel: the Alert-or-worse list.", reducedMotion: "Signals fly without motion.",
    missingBehavior: "Stale or unavailable stress strikes every signal (the neutral pose), never a calm one claimed.", scarletAllowed: false },
  { id: "selection-ring", signal: "A selected vessel's kentō water ring prints scarlet only while an active depeg is observed, ochre at a current DEWS Alert or worse without one, and brass otherwise.", endpoint: "pegSummary", channel: "selection-ring",
    domTwin: "Ship panel: current peg deviation and DEWS band.", reducedMotion: "The ring holds still without pulse.",
    missingBehavior: "Stale or unavailable peg readings never print the ring scarlet, and stale stress readings never print it ochre: it stays neutral brass.", scarletAllowed: true },
  { id: "stern-lamps", signal: "At night, analytical stern lamps light only on vessels whose current peg reading is on peg.", endpoint: "pegSummary", channel: "stern-lamp",
    domTwin: "Ship panel: peg deviation and freshness.", reducedMotion: "Lamps stay lit or unlit without flicker.",
    missingBehavior: "A missing or stale peg reading leaves the stern lamp unlit.", scarletAllowed: false },
  { id: "stale-fog", signal: "Sumi fog rolls in only when the fleet's supply readings are stale; the Pharos and its beam stay clear.", endpoint: "stablecoins", channel: "sumi-fog",
    domTwin: "Freshness lines and the Keeper's Log: each reading's age.", reducedMotion: "The fog stands as still bokashi planes.",
    missingBehavior: "Fog is itself the missing-data cue; before the first fetch the harbour is syncing, not foggy.", scarletAllowed: false },
  { id: "kento-slip", signal: "Once stale fog reaches half strength (0.5), the keyblock prints max(1, round(dpr)) whole device pixels out of register (kentō slip).", endpoint: "stablecoins", channel: "keyblock-register",
    domTwin: "Freshness lines: the stale reading and its last-observed time.", reducedMotion: "The slip is a static offset; nothing animates.",
    missingBehavior: "The slip itself marks stale evidence; it is off on the lite renderer, where fog alone tells it.", scarletAllowed: false },
  { id: "hull-class", signal: "Hull size class follows supply: classes begin at $1M, $10M, $100M, $1B and $10B.", endpoint: "stablecoins", channel: "hull-silhouette",
    domTwin: "Ship panel, hover and Ledger: the supply figure.", reducedMotion: "Unchanged: a hull is static form.",
    missingBehavior: "A coin without a supply reading keeps no supply claim in the panel.", scarletAllowed: false },
  { id: "chain-circuits", signal: "A ship's berths and sailing circuit follow its reported chain supply; a fallback berth means no reported chain amount.", endpoint: "stablecoins", channel: "berth-circuit",
    domTwin: "Ship panel: circuit stops and the unallocated supply sentence.", reducedMotion: "Ships hold at their berths; stops are listed in order.",
    missingBehavior: "Stale fleet readings hold every ship at the end of its leg.", scarletAllowed: false },
  { id: "reserve-linen", signal: "Tokenized funds anchor in Reserve Anchorage under raw-linen covers, outside core totals.", endpoint: "stablecoins", channel: "linen-cover",
    domTwin: "Reserve Anchorage panel and Ledger: fund count and reserve AUM.", reducedMotion: "Unchanged: covers are static.",
    missingBehavior: "No reserve fund readings leaves the anchorage empty and says so.", scarletAllowed: false },
  { id: "wreck-cove", signal: "Each wreck's form follows its recorded cause family; size follows peak-cap rank.", endpoint: "register", channel: "wreck-form",
    domTwin: "Wreck Cove panel and Ledger: the register, causes and epitaphs.", reducedMotion: "Unchanged: wrecks are static.",
    missingBehavior: "A missing observation never establishes a collapse; only the register adds a wreck.", scarletAllowed: false },
  { id: "mint-burn", signal: "The Mint's and the Burn's fires follow their mint and burn activity; the Customs House lists the scope.", endpoint: "mintBurn", channel: "civic-fire",
    domTwin: "Mint, Burn and Customs House panels: gross and net flows with their window.", reducedMotion: "Fires burn at their level without flicker or ripples.",
    missingBehavior: "Incomplete or unavailable flow windows bank the fires.", scarletAllowed: false },
  { id: "harbour-office", signal: "A chain's harbour office goes under works at +8% over 30 days and furls its awnings at −8%.", endpoint: "chains", channel: "office-dress",
    domTwin: "Harbour panel and hover: the 30-day supply change.", reducedMotion: "Unchanged: the office dress is static.",
    missingBehavior: "Unavailable or stale chain comparisons leave every office neutral.", scarletAllowed: false },
  { id: "mover-flags", signal: "The Harbourmaster's yard hoists mover flags for the largest 24-hour chain supply changes.", endpoint: "chains", channel: "mover-hoist",
    domTwin: "Harbourmaster panel and Ledger: 24-hour chain supply changes.", reducedMotion: "Flags hang without flutter.",
    missingBehavior: "Unavailable or stale chain readings leave the yard's mover halyards bare.", scarletAllowed: false },
  { id: "registry-grades", signal: "The Registry's grade board prints the fleet's safety grades.", endpoint: "safetyGrades", channel: "grade-board",
    domTwin: "Registry panel and Ledger: each coin's grade.", reducedMotion: "Unchanged: the board is static.",
    missingBehavior: "Unavailable grades read unavailable; an ungraded coin reads Not rated.", scarletAllowed: false },
  { id: "reefed-sails", signal: "Vessels at DEWS Alert, Warning or Danger shorten sail: their canvas is reefed, deeper with each band.", endpoint: "stress", channel: "sail-reef",
    domTwin: "Ship panel and hover: the DEWS band; Storm-signal Station panel: the Alert-or-worse list.", reducedMotion: "The reef is set at once and holds, without easing.",
    missingBehavior: "Without current fleet and stress readings no canvas is reefed and no band is claimed; the panel reads unavailable.", scarletAllowed: false },
  { id: "plimsoll-draft", signal: "A hull sits up to 0.18 m deeper when her supply grew over the past week and rides up to 0.18 m lighter when it shrank, in full at 10%.", endpoint: "stablecoins", channel: "waterline-draft",
    domTwin: "Ship panel: the supply and its 7-day change.", reducedMotion: "The hull settles to her draft at once, without easing.",
    missingBehavior: "Without a current fleet reading or a week-ago supply she floats at her plain waterline and the panel prints no 7-day change.", scarletAllowed: false },
  { id: "courtesy-pennant", signal: "A ship under way on her chain circuit flies the crest of the chain pier she is bound for.", endpoint: "stablecoins", channel: "courtesy-pennant",
    domTwin: "Ship panel: her circuit stops and reported chain amounts.", reducedMotion: "The pennant flies without flutter.",
    missingBehavior: "Stale fleet readings strike every courtesy pennant; no destination is claimed.", scarletAllowed: false },
  { id: "custody-thread", signal: "Selecting a Reserve fund, or a core coin it backs, draws stitched custody threads between them, both ways.", endpoint: "stablecoins", channel: "custody-thread",
    domTwin: "Ship panel and Reserve Anchorage panel: the backed coins and the backing funds.", reducedMotion: "Threads are drawn at once, without the draw-on.",
    missingBehavior: "A fund without backing metadata draws no thread; no custody is implied.", scarletAllowed: false },
  { id: "reserve-stencil", signal: "Reserve linen carries a stencil: three rising bars for an accruing NAV share, a level double bar for a fixed $1 share.", endpoint: "stablecoins", channel: "linen-stencil",
    domTwin: "Reserve Anchorage panel: each fund's NAV basis.", reducedMotion: "Unchanged: the stencil is static.",
    missingBehavior: "A fund whose NAV basis is not stated keeps plain linen, never a guessed stencil.", scarletAllowed: false },
  { id: "wreck-patina", signal: "A wreck's timber greys toward sepia and then verdigris with the years since her recorded death.", endpoint: "register", channel: "wreck-patina",
    domTwin: "Wreck Cove panel and Ledger: each death date.", reducedMotion: "Unchanged: the patina is static.",
    missingBehavior: "A death without a recorded date stays fresh timber; no age is claimed.", scarletAllowed: false },
  { id: "epitaph-sigils", signal: "Each epitaph board carves its cause-family sigil and the recorded peak market cap.", endpoint: "register", channel: "epitaph-carving",
    domTwin: "Wreck Cove panel and Ledger: the cause family and peak market cap.", reducedMotion: "Unchanged: the boards are static.",
    missingBehavior: "An unrecorded peak is carved peak unrecorded, never $0; an unknown cause carves no sigil.", scarletAllowed: false },
  { id: "cortege", signal: "Ships at rest dip their colours as a hull's fate passes them: to half-mast for a dead coin towed to Wreck Cove, partway to salute a coin recovered from the Shoals.", endpoint: "register", channel: "flag-dip",
    domTwin: "Wreck Cove panel and the Keeper's Log: the death; ship panel: the recovery.", reducedMotion: "Colours dip and rise at once, without a passing wave or any flashing.",
    missingBehavior: "No tow or homecoming is staged without an observed change in the register or the peg readings; colours stay at the masthead.", scarletAllowed: false },
  { id: "lens-grade", signal: "With the grade chart lens on, sails are re-inked by safety grade, A to F each in its own value and sail motif.", endpoint: "safetyGrades", channel: "lens-grade-cloth",
    domTwin: "The lens legend and the Registry panel: each coin's grade.", reducedMotion: "Unchanged: the lens is static cloth.",
    missingBehavior: "An ungraded coin, or stale grades, print plain washi grey, never a grade.", scarletAllowed: false },
  { id: "lens-tide", signal: "With the tide chart lens on, sails are re-inked by 7-day supply change: expanding, steady within 1%, or contracting.", endpoint: "stablecoins", channel: "lens-tide-cloth",
    domTwin: "The lens legend and the ship panel: the supply and its 7-day change.", reducedMotion: "Unchanged: the lens is static cloth.",
    missingBehavior: "A coin without a current supply or week-ago amount prints plain washi grey, never steady.", scarletAllowed: false },
  { id: "lens-flow", signal: "With the flow chart lens on, sails are re-inked by 24-hour net mint and burn against supply: inflow, balanced within 0.1%, or outflow.", endpoint: "mintBurn", channel: "lens-flow-cloth",
    domTwin: "The lens legend and the Customs House panel: each coin's net flow and its window.", reducedMotion: "Unchanged: the lens is static cloth.",
    missingBehavior: "An incomplete, partial or stale flow window prints plain washi grey, never balanced.", scarletAllowed: false },
  { id: "lens-chain", signal: "With the chain chart lens on, sails are re-inked by how concentrated a coin's supply is across chains.", endpoint: "stablecoins", channel: "lens-chain-cloth",
    domTwin: "The lens legend and the ship panel: reported chain amounts.", reducedMotion: "Unchanged: the lens is static cloth.",
    missingBehavior: "A coin without reported chain amounts, or a stale fleet reading, prints plain washi grey.", scarletAllowed: false },
  { id: "maiden-voyage", signal: "A coin new to the register this week is dressed overall in maiden bunting.", endpoint: "stablecoins", channel: "maiden-bunting",
    domTwin: "Ship panel and hover: the maiden line.", reducedMotion: "The hull is simply dressed, without the run-up of flags.",
    missingBehavior: "No coin is called new when the fleet is not current or week-ago supply is widely missing.", scarletAllowed: false },
  { id: "psi-prism", signal: "With the Pharos record open over a current, lit PSI, up to four prism rays split the beam for reported non-zero severity, breadth, stress breadth and trend.", endpoint: "stability", channel: "beam-prism",
    domTwin: "Pharos panel: the Points off 100 breakdown and Prism toggle.", reducedMotion: "The reported rays stand still at their component lengths without shimmer.",
    missingBehavior: "An unlit, stale, empty or all-zero PSI lowers the Prism completely: zero rays.", scarletAllowed: false },
  { id: "tide-stone", signal: "The Pharos plinth's Tide-Stone carves the last 30 days of PSI scores, gilding methodology breaks and days this browser previously observed.", endpoint: "stability", channel: "plinth-tide-stone",
    domTwin: "Pharos panel: the Tide-Stone summary line and 30-Day Emakimono Sounding Roll.", reducedMotion: "Unchanged: the stone carving is static.",
    missingBehavior: "A stale, unavailable or empty stability record leaves the tablet dry, uncarved limestone.", scarletAllowed: false },
  { id: "port-nilometers", signal: "Each outer port's Alexandrian Nilometer wets its stone gauge above or below the brass datum with that chain's 7-day supply change.", endpoint: "chains", channel: "port-nilometer",
    domTwin: "Harbour panel: the chain's 7-day supply change and Nilometer readout.", reducedMotion: "Unchanged: the wet-line holds statically.",
    missingBehavior: "Stale or unavailable chain readings leave every Nilometer dry stone.", scarletAllowed: false },
  { id: "port-kinetics", signal: "Carthage's portcullis rides with Tron's live chain health (falling back to 7-day supply tide when health is absent); Canopus and Ortygia respond to live chain activity while Solana, Base and Polygon follow wind and sun independently.", endpoint: "chains", channel: "port-portcullis",
    domTwin: "Harbour panel: chain health score, health band and monument readout.", reducedMotion: "Kinetic outer monuments hold still at their settled or neutral meridian position.",
    missingBehavior: "Without current chain readings, the portcullis holds at half height and data-driven kinetic parts rest while wind and sun instruments stay environmental.", scarletAllowed: false },
];

/** The cue ids allowed to print One Scarlet: observed distress (a depeg) or a DEWS Danger cue. */
export const SCARLET_CUES: readonly string[] = VISUAL_CUE_CLAUSES.filter((c) => c.scarletAllowed).map((c) => c.id);
