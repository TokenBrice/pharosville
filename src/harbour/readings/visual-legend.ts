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
  | "mover-hoist" | "grade-board" | "maiden-bunting";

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
  { id: "shoals", signal: "Coins observed off peg anchor on the pale reef, listing, with distressed canvas and the scarlet checkered flag.", endpoint: "pegSummary", channel: "reef-placement",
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
  { id: "selection-ring", signal: "A selected vessel's kentō water ring prints scarlet when an active depeg or DEWS Alert-or-worse reading is current, and brass otherwise.", endpoint: "pegSummary", channel: "selection-ring",
    domTwin: "Ship panel: current peg deviation and DEWS band.", reducedMotion: "The ring holds still without pulse.",
    missingBehavior: "When peg and stress readings are stale or unavailable the ring stays neutral brass, never scarlet.", scarletAllowed: true },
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
  { id: "maiden-voyage", signal: "A coin new to the register this week is dressed overall in maiden bunting.", endpoint: "stablecoins", channel: "maiden-bunting",
    domTwin: "Ship panel and hover: the maiden line.", reducedMotion: "The hull is simply dressed, without the run-up of flags.",
    missingBehavior: "No coin is called new when the fleet is not current or week-ago supply is widely missing.", scarletAllowed: false },
];

/** The cue ids allowed to print One Scarlet: observed distress (a depeg) or a DEWS Danger cue. */
export const SCARLET_CUES: readonly string[] = VISUAL_CUE_CLAUSES.filter((c) => c.scarletAllowed).map((c) => c.id);
