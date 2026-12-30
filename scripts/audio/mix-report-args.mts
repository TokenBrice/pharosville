/** The mix-report command line: `--flag value` pairs, bare `--flag` switches, and retired flags refused up front. */

export type MixReportArgs = Record<string, string | true>;

/** Flags the gate no longer takes, with why: refused (exit 2) before any setup rather than silently ignored. */
export const RETIRED_FLAGS: Readonly<Record<string, string>> = {
  "procedural-only": "procedural synthesis is the default now; drop --procedural-only (and pass --hybrid only to preload samples)",
};

const SWITCH_FLAGS = new Set(["hybrid", "wav16", "snapshot", "audit", "allow-native-limiter", "allow-native-air"]);
const VALUE_FLAGS = new Set(["out", "url", "stage", "label", "scenes", "mute", "wav"]);

/** Parse argv without node/script. Only --wav16 also accepts a path for compatibility. */
export function parseMixReportArgs(argv: readonly string[]): { args: MixReportArgs; error: string | null } {
  const args: MixReportArgs = {};
  const fail = (message: string) => ({
    args, error: `mix-report: ${message}\nUsage: mix-report.mjs [--hybrid] [--scenes name,...] [--out path] [--wav path] [--wav16] [--snapshot] [--audit]`,
  });
  for (let i = 0; i < argv.length; i++) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(argv[i]);
    if (!match) return fail(`unexpected argument ${argv[i]}`);
    const [, flag, inline] = match;
    if (Object.hasOwn(RETIRED_FLAGS, flag)) return fail(`--${flag} is retired: ${RETIRED_FLAGS[flag]}`);
    if (!SWITCH_FLAGS.has(flag) && !VALUE_FLAGS.has(flag)) return fail(`unknown flag --${flag}`);
    if (Object.hasOwn(args, flag)) return fail(`duplicate --${flag}`);
    const next = argv[i + 1];
    const hasValue = next !== undefined && !next.startsWith("-");
    if (SWITCH_FLAGS.has(flag) && !(flag === "wav16" && (inline !== undefined || hasValue))) {
      if (inline !== undefined || hasValue) return fail(`--${flag} is a switch and takes no value`);
      args[flag] = true;
      continue;
    }
    const value = inline ?? (hasValue ? argv[++i] : "");
    if (!value.trim()) return fail(`--${flag} requires a value`);
    if (flag === "scenes" && value.split(",").some((name) => !name.trim())) return fail("--scenes requires a comma-separated list of names");
    args[flag] = value;
  }
  return { args, error: null };
}
