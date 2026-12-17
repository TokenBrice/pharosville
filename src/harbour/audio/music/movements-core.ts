/**
 * The three core movements of "Nagasaki-e — The Inked Air", and the Awakening that opens every session.
 *
 * PURE: no Web Audio, no DOM.
 *
 * Degree 0 is the chapter tonic and 5 the octave. The silk pluck asks, the felt tine answers,
 * and the bamboo flute carries longer phrases across the rests.
 */

import { makeRng } from "../engine/rng";
import type { FinalRel } from "./music-clock";
import { HARMONIC_CEILING_MIDI, LEAD_CEILING_MIDI, ROLL_SPREAD_SEC, type Cell, type MovementSpec, type ScheduledNote } from "./score-kit";

// --- Dawn Ink · Silk & Morning Mist ---------------------------------------------------------------------------

const DAWN_JO: readonly Cell[] = [
  {
    id: "di-jo-hanko", voice: "feltTine", baseOctave: 4, vel: 0.5,
    // A rising fourth, a step back, a breath — then the long fall of a fifth home.
    tokens: [[3, 1.5], [5, 1], [4, 0.5], [3, 2], [null, 1, "ma"], [2, 1], [0, 3]],
    variants: [
      [[3, 1], [5, 1.5, "s"], [6, 0.5], [5, 2], [null, 1, "ma"], [3, 1.5], [2, 2.5]],
      [[0, 1], [3, 1.5], [5, 0.5], [4, 1], [3, 3], [null, 0.5], [5, 1, "h"]],
    ],
  },
  {
    id: "di-jo-mist", voice: "silkPluck", baseOctave: 4, vel: 0.46,
    tokens: [[5, 0.5, "s"], [3, 1.5], [null, 0.5], [2, 0.5], [3, 0.5], [5, 2.5], [null, 1, "ma"], [8, 1.5, "h"]],
    variants: [
      [[2, 1], [3, 0.5], [5, 2], [null, 1], [6, 0.5], [5, 0.5], [3, 3]],
      [[5, 1, "r"], [null, 1], [4, 0.5], [3, 1], [1, 0.5], [2, 3]],
    ],
  },
  {
    id: "di-jo-brush", voice: "silkPluck", baseOctave: 3, vel: 0.5,
    // One low stroke of the brush, then the line lifts into the light.
    tokens: [[5, 1, "r"], [null, 1.5], [8, 1], [7, 0.5], [5, 3], [null, 1, "ma"], [10, 1.5, "h"]],
    variants: [
      [[3, 1], [5, 1.5], [null, 0.5], [7, 1], [8, 2.5]],
      [[5, 2, "r"], [null, 1, "ma"], [7, 0.5], [8, 0.5], [10, 2], [8, 2]],
    ],
  },
  {
    id: "di-jo-mist-breath", voice: "bambooFlute", baseOctave: 4, vel: 0.34,
    // The fue wakes in the mist: one long scooped tone, a turn, a breath left hanging on the fifth.
    tokens: [[3, 3, "s"], [4, 1], [3, 1], [2, 3.5, "p"]],
    variants: [
      [[2, 2.5, "s"], [3, 1.5], [null, 0.5], [5, 3.5]],
      [[5, 3, "s"], [4, 1], [3, 4, "p"]],
    ],
  },
];

const DAWN_HA: readonly Cell[] = [
  {
    id: "di-ha-first-light", voice: "bambooFlute", baseOctave: 4, vel: 0.38,
    tokens: [[1, 2.5, "s"], [2, 1], [3, 1.5], [5, 4, "p"], [null, 0.5], [4, 1], [3, 3]],
    variants: [
      [[2, 3, "s"], [3, 1], [5, 2.5], [6, 1], [5, 4, "p"]],
      [[3, 2.5], [4, 0.5], [5, 3, "p"], [null, 1], [3, 1], [2, 3.5, "s"]],
    ],
  },
  {
    id: "di-ha-call", voice: "silkPluck", baseOctave: 4, vel: 0.5,
    tokens: [[5, 1], [6, 0.5], [5, 0.5], [3, 2], [null, 0.5], [2, 1], [3, 3, "p"]],
    variants: [
      [[5, 0.5], [7, 1.5], [6, 0.5], [5, 1], [null, 1], [3, 1], [4, 2.5]],
      [[8, 1, "h"], [null, 0.5], [5, 1], [6, 1], [3, 2.5], [2, 0.5], [3, 2]],
    ],
  },
  {
    id: "di-ha-swallow", voice: "silkPluck", baseOctave: 4, vel: 0.46,
    // A swallow's arc: up a fifth in two quick steps, a turn at the top, a long glide down to A.
    tokens: [[3, 0.5], [5, 0.5], [7, 1.5], [null, 0.5], [6, 0.5], [5, 1], [2, 1.5], [null, 1, "ma"], [3, 2.5]],
    variants: [
      [[7, 1, "h"], [5, 0.5], [3, 1.5], [null, 0.5], [5, 0.5], [6, 0.5], [5, 3]],
      [[2, 1], [5, 2], [null, 0.5], [4, 0.5], [3, 0.5], [2, 1], [0, 3]],
    ],
  },
  {
    id: "di-ha-answer", voice: "feltTine", baseOctave: 4, vel: 0.5,
    tokens: [[3, 1], [2, 0.5], [0, 1.5], [null, 0.5], [1, 0.5], [2, 1], [0, 3]],
    variants: [
      [[4, 1.5], [3, 0.5], [1, 1], [2, 3], [null, 0.5], [0, 1]],
      [[3, 0.5], [5, 1.5], [3, 1], [2, 1], [null, 1, "ma"], [0, 2], [-2, 2]],
    ],
  },
  {
    id: "di-ha-reeds", voice: "silkPluck", baseOctave: 4, vel: 0.45,
    // Wide open leaps (fifth, fourth), a harmonic at the top, the line let down gently.
    tokens: [[0, 0.5, "s"], [3, 1], [5, 1.5], [null, 0.5], [8, 1, "h"], [5, 1], [4, 0.5], [5, 3]],
    variants: [
      [[2, 1], [5, 1], [7, 2], [null, 1, "ma"], [6, 0.5], [5, 0.5], [3, 2.5]],
      [[3, 1], [0, 1], [3, 0.5], [5, 0.5], [6, 2], [5, 2.5]],
    ],
  },
  {
    id: "di-ha-tine-steps", voice: "feltTine", baseOctave: 4, vel: 0.42,
    tokens: [[6, 1.5], [5, 0.5], [3, 1], [null, 1], [5, 0.5], [6, 0.5], [7, 2], [5, 2]],
    variants: [
      [[7, 1], [6, 0.5], [5, 0.5], [3, 2], [null, 1, "ma"], [4, 1], [3, 2]],
      [[5, 2], [3, 0.5], [4, 0.5], [5, 1], [null, 1], [8, 2, "h"], [6, 2]],
    ],
  },
  {
    id: "di-ha-breath", voice: "bambooFlute", baseOctave: 4, vel: 0.36,
    tokens: [[3, 3, "s"], [5, 1.5], [6, 0.5], [5, 1], [4, 4, "p"]],
    variants: [
      [[2, 2, "s"], [3, 1], [2, 1], [0, 4]],
      [[5, 3, "s"], [null, 0.5], [4, 1], [3, 4, "p"]],
    ],
  },
  {
    id: "di-ha-roll", voice: "feltTine", baseOctave: 4, vel: 0.46,
    tokens: [[0, 1, "r"], [null, 1], [3, 0.5], [4, 0.5], [5, 1.5], [3, 1], [2, 3]],
    variants: [
      [[2, 1, "r"], [null, 1, "ma"], [5, 1], [4, 0.5], [3, 0.5], [0, 3]],
      [[3, 1, "r"], [null, 0.5], [6, 1], [5, 1], [3, 1], [4, 2.5]],
    ],
  },
];

const DAWN_KYU: readonly Cell[] = [
  {
    id: "di-kyu-seal", voice: "silkPluck", baseOctave: 4, vel: 0.48,
    tokens: [[5, 1], [3, 1.5], [2, 0.5], [0, 4]],
    variants: [
      [[6, 1], [5, 0.5], [3, 1], [null, 1, "ma"], [3, 4]],
      [[3, 0.5], [5, 1.5], [4, 1], [2, 1], [0, 4]],
    ],
  },
  {
    id: "di-kyu-bow", voice: "feltTine", baseOctave: 4, vel: 0.48,
    tokens: [[3, 1], [null, 0.5], [2, 1], [1, 1], [0, 4]],
    variants: [
      [[5, 1.5], [4, 0.5], [3, 1], [2, 1], [3, 4]],
      [[2, 1], [3, 1], [null, 1, "ma"], [5, 4, "h"]],
    ],
  },
  {
    id: "di-kyu-dew", voice: "silkPluck", baseOctave: 4, vel: 0.44,
    tokens: [[4, 1, "r"], [3, 2], [null, 1, "ma"], [0, 4, "h"]],
    variants: [
      [[7, 1, "h"], [5, 1], [3, 1.5], [null, 0.5], [0, 4]],
      [[5, 0.5], [3, 0.5], [2, 2], [null, 1, "ma"], [0, 4]],
    ],
  },
];

// --- Night Ferry · Lanterns on Still Water ---------------------------------------------------------------------

const NIGHT_JO: readonly Cell[] = [
  {
    id: "nf-jo-moon-path", voice: "bambooFlute", baseOctave: 4, vel: 0.36,
    tokens: [[5, 4, "s"], [4, 1], [3, 2.5, "p"], [null, 1], [2, 1.5], [1, 4.5, "p"]],
    variants: [
      [[3, 3, "s"], [5, 2], [4, 1], [3, 4.5, "p"]],
      [[2, 3.5, "p"], [3, 1], [4, 2.5], [null, 0.5], [5, 4, "s"]],
    ],
  },
  {
    id: "nf-jo-lantern", voice: "feltTine", baseOctave: 4, vel: 0.46,
    tokens: [[3, 2], [5, 1], [null, 1], [4, 0.5], [3, 0.5], [1, 2.5], [0, 2]],
    variants: [
      [[2, 1.5], [3, 0.5], [5, 2], [null, 1, "ma"], [4, 1], [3, 3]],
      [[5, 1], [3, 1], [1, 1.5], [null, 0.5], [2, 0.5], [0, 3]],
    ],
  },
  {
    id: "nf-jo-oar", voice: "silkPluck", baseOctave: 3, vel: 0.48,
    // The oar's dip (a low roll), the boat lifting a fifth, a lantern-harmonic far off.
    tokens: [[5, 1, "r"], [null, 1], [3, 1], [5, 0.5], [7, 2.5], [null, 1, "ma"], [10, 1.5, "h"]],
    variants: [
      [[3, 1.5], [5, 0.5], [6, 2], [5, 2], [null, 1], [8, 2, "h"]],
      [[7, 1], [5, 1], [null, 0.5], [3, 1], [2, 3]],
    ],
  },
  {
    id: "nf-jo-shore", voice: "feltTine", baseOctave: 4, vel: 0.42,
    tokens: [[0, 1], [2, 1], [3, 2.5], [null, 1, "ma"], [6, 1, "h"], [5, 3]],
    variants: [
      [[3, 1], [2, 0.5], [3, 0.5], [5, 2.5], [null, 1], [4, 1.5], [3, 2]],
      [[5, 1.5, "s"], [4, 0.5], [3, 2], [null, 1, "ma"], [1, 1], [0, 3]],
    ],
  },
];

const NIGHT_HA: readonly Cell[] = [
  {
    id: "nf-ha-call", voice: "silkPluck", baseOctave: 4, vel: 0.46,
    tokens: [[5, 1], [3, 0.5], [4, 0.5], [5, 2], [null, 1], [8, 1, "h"], [7, 0.5], [5, 2.5]],
    variants: [
      [[3, 0.5], [5, 1.5], [6, 1], [5, 1], [null, 1, "ma"], [3, 2], [2, 1]],
      [[7, 1.5, "h"], [5, 0.5], [3, 1], [4, 1], [5, 3]],
    ],
  },
  {
    id: "nf-ha-answer", voice: "feltTine", baseOctave: 4, vel: 0.46,
    tokens: [[3, 1.5], [1, 0.5], [2, 1], [0, 3], [null, 1], [-2, 2]],
    variants: [
      [[4, 1], [3, 1], [1, 1.5], [0, 0.5], [2, 3]],
      [[2, 0.5], [3, 0.5], [5, 1.5], [3, 1], [null, 1, "ma"], [1, 1], [0, 3]],
    ],
  },
  {
    id: "nf-ha-wake", voice: "feltTine", baseOctave: 4, vel: 0.44,
    // The ferry's wake folding back on itself.
    tokens: [[5, 1.5], [3, 0.5], [2, 2], [null, 1, "ma"], [3, 0.5], [2, 0.5], [0, 2.5]],
    variants: [
      [[3, 1], [5, 1], [6, 2], [null, 1], [5, 1], [3, 2.5]],
      [[0, 1], [2, 1], [3, 1.5], [1, 0.5], [2, 3]],
    ],
  },
  {
    id: "nf-ha-water", voice: "silkPluck", baseOctave: 4, vel: 0.4,
    // Harmonics only: lantern light broken on the water.
    tokens: [[8, 1, "h"], [null, 1], [5, 1, "h"], [null, 1], [7, 2, "h"], [null, 1, "ma"], [3, 2]],
    variants: [
      [[10, 1, "h"], [null, 1.5], [8, 1, "h"], [7, 0.5], [5, 3]],
      [[5, 1, "h"], [7, 1, "h"], [null, 1], [8, 2.5, "h"], [null, 0.5], [5, 2]],
    ],
  },
  {
    id: "nf-ha-tide", voice: "feltTine", baseOctave: 4, vel: 0.44,
    tokens: [[0, 1, "r"], [null, 1], [3, 1], [2, 0.5], [3, 0.5], [5, 2], [4, 1], [3, 2]],
    variants: [
      [[2, 1, "r"], [null, 1, "ma"], [3, 1.5], [5, 0.5], [3, 1], [1, 2.5]],
      [[3, 1, "r"], [null, 1], [5, 0.5], [6, 0.5], [5, 1], [3, 1], [2, 2.5]],
    ],
  },
  {
    id: "nf-ha-ferryman", voice: "bambooFlute", baseOctave: 4, vel: 0.34,
    // The ferryman's low breath.
    tokens: [[1, 3.5, "s"], [2, 1.5], [3, 1], [2, 0.5], [1, 4, "p"]],
    variants: [
      [[3, 2.5, "s"], [2, 1], [0, 4]],
      [[2, 3, "s"], [null, 0.5], [3, 1], [1, 1], [0, 3.5, "p"]],
    ],
  },
  {
    id: "nf-ha-sway", voice: "silkPluck", baseOctave: 4, vel: 0.44,
    tokens: [[3, 1], [5, 1], [3, 1], [2, 2], [null, 1, "ma"], [3, 0.5], [4, 0.5], [3, 3]],
    variants: [
      [[5, 1], [6, 1], [5, 1], [3, 2], [null, 1], [2, 1], [3, 2]],
      [[1, 1], [3, 1], [2, 1], [0, 2], [null, 1, "ma"], [3, 3, "h"]],
    ],
  },
];

const NIGHT_KYU: readonly Cell[] = [
  {
    id: "nf-kyu-mooring", voice: "feltTine", baseOctave: 4, vel: 0.46,
    tokens: [[5, 1.5], [3, 1], [1, 1], [0, 4]],
    variants: [
      [[3, 1], [2, 1], [null, 1, "ma"], [1, 0.5], [0, 4]],
      [[6, 1], [5, 1], [3, 2], [3, 4]],
    ],
  },
  {
    id: "nf-kyu-lamp", voice: "silkPluck", baseOctave: 4, vel: 0.44,
    tokens: [[8, 1, "h"], [null, 1], [5, 1.5], [3, 0.5], [0, 4]],
    variants: [
      [[7, 1, "h"], [5, 1], [3, 1], [null, 1], [5, 4]],
      [[5, 1], [4, 0.5], [3, 0.5], [1, 1.5], [0, 4]],
    ],
  },
  {
    id: "nf-kyu-still", voice: "silkPluck", baseOctave: 3, vel: 0.46,
    tokens: [[5, 2, "r"], [null, 1, "ma"], [8, 1], [7, 1], [5, 4]],
    variants: [
      [[7, 1], [8, 1], [null, 1], [7, 0.5], [5, 4]],
      [[10, 1, "h"], [null, 1], [8, 1.5], [5, 4]],
    ],
  },
];

// --- Rain on the Stone Garden · Sheltered Eaves ----------------------------------------------------------------

const RAIN_JO: readonly Cell[] = [
  {
    id: "rs-jo-rain-song", voice: "bambooFlute", baseOctave: 4, vel: 0.34,
    tokens: [[2, 3, "s"], [3, 1], [4, 2.5, "p"], [3, 0.5], [2, 1], [0, 4, "p"]],
    variants: [
      [[3, 3.5, "s"], [2, 1], [null, 1], [1, 2.5], [0, 4, "p"]],
      [[0, 3, "s"], [2, 1], [1, 1.5], [3, 4.5, "p"]],
    ],
  },
  {
    id: "rs-jo-eaves", voice: "feltTine", baseOctave: 3, vel: 0.48,
    tokens: [[5, 2], [null, 1], [3, 1.5], [null, 1, "ma"], [6, 1], [5, 3]],
    variants: [
      [[3, 2], [5, 1], [null, 1, "ma"], [4, 1], [3, 3]],
      [[8, 1.5], [null, 1], [7, 1], [5, 3], [null, 1, "ma"], [3, 2]],
    ],
  },
  {
    id: "rs-jo-stone", voice: "silkPluck", baseOctave: 3, vel: 0.5,
    tokens: [[0, 2, "r"], [null, 1.5], [2, 1], [3, 3]],
    variants: [
      [[3, 1, "r"], [null, 1, "ma"], [7, 1], [5, 2], [3, 2]],
      [[5, 2, "r"], [null, 1], [8, 1], [7, 3]],
    ],
  },
  {
    id: "rs-jo-moss", voice: "feltTine", baseOctave: 3, vel: 0.42,
    tokens: [[7, 1], [8, 1], [5, 2.5], [null, 1, "ma"], [6, 1], [5, 3]],
    variants: [
      [[6, 1.5], [5, 1.5], [null, 1], [3, 1], [2, 3]],
      [[10, 1, "h"], [null, 1.5], [8, 2], [5, 3]],
    ],
  },
];

const RAIN_HA: readonly Cell[] = [
  {
    id: "rs-ha-drip", voice: "silkPluck", baseOctave: 3, vel: 0.44,
    // Water from the eaves: single drops, each lower, the last one held.
    tokens: [[8, 1], [null, 1], [7, 1], [null, 1], [5, 2], [null, 1, "ma"], [3, 2.5]],
    variants: [
      [[10, 1, "h"], [null, 1.5], [8, 1], [7, 1], [5, 3]],
      [[5, 1], [null, 0.5], [7, 1], [8, 2], [null, 1, "ma"], [6, 1], [5, 2]],
    ],
  },
  {
    id: "rs-ha-gravel", voice: "feltTine", baseOctave: 3, vel: 0.46,
    tokens: [[3, 1.5], [5, 1], [4, 1], [3, 3], [null, 1, "ma"], [0, 2]],
    variants: [
      [[2, 1], [3, 1], [5, 2], [null, 1], [3, 1], [2, 3]],
      [[5, 1.5], [3, 0.5], [2, 2], [null, 1, "ma"], [3, 1], [0, 3]],
    ],
  },
  {
    id: "rs-ha-rill", voice: "feltTine", baseOctave: 3, vel: 0.44,
    tokens: [[5, 1], [6, 1], [5, 2], [null, 1, "ma"], [3, 1.5], [2, 2.5]],
    variants: [
      [[3, 1.5], [5, 1.5], [null, 1], [7, 1], [5, 3]],
      [[8, 1], [7, 1], [5, 1], [null, 1, "ma"], [3, 3]],
    ],
  },
  {
    id: "rs-ha-ripple", voice: "silkPluck", baseOctave: 4, vel: 0.36,
    tokens: [[3, 1, "h"], [null, 1.5], [5, 1, "h"], [null, 1, "ma"], [2, 2, "h"]],
    variants: [
      [[5, 1, "h"], [null, 1], [3, 1, "h"], [2, 2.5]],
      [[0, 1.5, "h"], [null, 1], [3, 1], [5, 2, "h"]],
    ],
  },
  {
    id: "rs-ha-lean", voice: "feltTine", baseOctave: 3, vel: 0.44,
    tokens: [[7, 2], [6, 1], [5, 1], [null, 1, "ma"], [3, 1], [5, 3]],
    variants: [
      [[8, 1.5], [7, 0.5], [5, 2], [null, 1], [6, 1], [5, 3]],
      [[5, 2], [7, 1], [null, 1, "ma"], [6, 0.5], [5, 0.5], [3, 3]],
    ],
  },
  {
    id: "rs-ha-shelter", voice: "silkPluck", baseOctave: 3, vel: 0.46,
    tokens: [[5, 1, "r"], [null, 2], [3, 1], [2, 1], [3, 3]],
    variants: [
      [[3, 1, "r"], [null, 1, "ma"], [5, 1.5], [7, 0.5], [5, 3]],
      [[7, 1, "r"], [null, 1.5], [5, 1], [3, 3]],
    ],
  },
  {
    id: "rs-ha-reed-mat", voice: "bambooFlute", baseOctave: 4, vel: 0.32,
    // A low fue under the eaves: the breath barely above the rain, scooped up, sighing back to D.
    tokens: [[2, 3, "s"], [3, 1.5], [1, 1], [0, 4, "p"]],
    variants: [
      [[0, 3, "s"], [2, 1], [3, 1.5], [2, 3.5]],
      [[3, 2.5, "s"], [null, 0.5], [2, 1], [0, 4]],
    ],
  },
  {
    id: "rs-ha-wet-stone", voice: "bambooFlute", baseOctave: 4, vel: 0.3,
    tokens: [[0, 3, "s"], [1, 1], [3, 0.5], [2, 4, "p"]],
    variants: [
      [[3, 3, "s"], [2, 1], [0, 3.5]],
      [[2, 2, "s"], [3, 1], [null, 0.5], [1, 1], [0, 3.5, "p"]],
    ],
  },
];

const RAIN_KYU: readonly Cell[] = [
  {
    id: "rs-kyu-basin", voice: "feltTine", baseOctave: 3, vel: 0.46,
    tokens: [[7, 1.5], [5, 1.5], [3, 1], [5, 4]],
    variants: [
      [[5, 2], [null, 1, "ma"], [3, 1], [2, 1], [5, 4]],
      [[8, 1], [7, 1], [5, 2], [5, 4]],
    ],
  },
  {
    id: "rs-kyu-lantern", voice: "silkPluck", baseOctave: 3, vel: 0.44,
    tokens: [[10, 1, "h"], [null, 1], [8, 1], [5, 4]],
    variants: [
      [[7, 1], [null, 1, "ma"], [5, 1.5], [3, 0.5], [5, 4]],
      [[5, 2, "r"], [null, 1], [3, 1], [5, 4]],
    ],
  },
  {
    id: "rs-kyu-moss", voice: "feltTine", baseOctave: 3, vel: 0.44,
    tokens: [[6, 1], [5, 1], [null, 1, "ma"], [3, 1.5], [5, 4]],
    variants: [
      [[3, 1], [2, 1], [3, 2], [5, 4]],
      [[7, 1.5], [6, 0.5], [5, 2], [null, 1], [5, 4]],
    ],
  },
];

export const CORE_MOVEMENTS: readonly MovementSpec[] = [
  {
    id: "dawn-ink",
    tonicMidiPc: 2,
    leadVoice: "bambooFlute",
    title: "Dawn Ink",
    subtitle: "Silk & Morning Mist",
    moods: ["dawn", "noon"],
    bpm: 52,
    maRangeSec: [1.8, 3.8],
    chapterSec: [180, 290],
    weight: 1,
    jo: DAWN_JO,
    ha: DAWN_HA,
    kyu: DAWN_KYU,
  },
  {
    id: "night-ferry",
    tonicMidiPc: 0,
    leadVoice: "bambooFlute",
    title: "Night Ferry",
    subtitle: "Lanterns on Still Water",
    moods: ["dusk", "winter"],
    bpm: 44,
    maRangeSec: [2.2, 4.4],
    chapterSec: [190, 310],
    weight: 1,
    jo: NIGHT_JO,
    ha: NIGHT_HA,
    kyu: NIGHT_KYU,
  },
  {
    id: "rain-stone-garden",
    tonicMidiPc: 2,
    leadVoice: "feltTine",
    title: "Rain on the Stone Garden",
    subtitle: "Sheltered Eaves",
    moods: ["dawn", "noon", "dusk", "winter"],
    rainOnly: true,
    bpm: 40,
    maRangeSec: [2.8, 5.2],
    chapterSec: [180, 300],
    weight: 1,
    jo: RAIN_JO,
    ha: RAIN_HA,
    kyu: RAIN_KYU,
  },
];

export const AWAKENING_ID = "awakening";
/** Time from the baren to the seal without a beam to meet. */
export const AWAKENING_LANDING_SEC = 3.2;
export const AWAKENING_END_SEC = 7.5;

/** Fifth, upper second (or fourth), octave. Stretch the seal to meet a beam between 2.5 and 8 seconds. */
export function composeAwakening(
  daySeed: number,
  scale: readonly number[],
  finalRel: FinalRel,
  nextBeamAt: number | null,
  startSec = 0,
  tonicMidiPc = 2,
): ScheduledNote[] {
  const rng = makeRng((daySeed ^ 0x9e3779b9) >>> 0);
  const mv = AWAKENING_ID;
  let landing = AWAKENING_LANDING_SEC;
  if (nextBeamAt !== null && nextBeamAt >= startSec + 2.5 && nextBeamAt <= startSec + 8) landing = nextBeamAt - startSec;
  const first = 1.8;
  const middle = first + (landing - first) * 0.5;
  const upperOffset = scale.includes(2) ? 14 : 17;
  const rawRoot = 60 + tonicMidiPc;
  const root = rawRoot + upperOffset > LEAD_CEILING_MIDI ? rawRoot - 12 : rawRoot;
  const upper = root + upperOffset;
  const echoFifth = finalRel === 7 || (finalRel === 5 && rng() >= 0.5);
  const echo = root + (echoFifth ? 19 : 12);
  const echoMidi = echo + 12 > HARMONIC_CEILING_MIDI ? echo - 12 : echo;
  const echoAt = Math.max(4.8, landing + 1.4);
  const tine = (t: number, dur: number, midi: number, vel: number): ScheduledNote => ({
    t: startSec + t, dur, voice: "feltTine", midi, vel, pan: 0.18, isForeground: true, isAwakening: true,
    movement: mv, cellId: "hanko", layer: "B2",
  });
  return [
    {
      t: startSec, dur: 0.55, voice: "baren", midi: root, vel: 0.45, pan: 0, isForeground: false, isAwakening: true,
      movement: mv, cellId: "baren",
    },
    tine(first, Math.max(0.2, middle - first), root + 7, 0.5),
    tine(middle, Math.max(0.2, landing - middle), upper, 0.42),
    tine(landing, 3.2, root + 12, 0.55),
    ...[0, 7, 12].map((offset, i): ScheduledNote => ({
      ...tine(landing + i * ROLL_SPREAD_SEC, 3.2, root - 12 + offset, 0.34),
      cellId: "hanko-pad", layer: "A", isForeground: false, orn: "r", pan: 0,
    })),
    {
      t: startSec + echoAt, dur: 3, voice: "silkPluck", midi: echoMidi, vel: 0.3 + rng() * 0.06, orn: "h",
      pan: -0.3, isForeground: false, isAwakening: true, movement: mv, cellId: "hanko-echo", layer: "C",
    },
  ];
}
