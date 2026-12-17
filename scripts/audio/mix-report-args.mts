/** The mix-report command line: `--flag value` pairs, bare `--flag` switches, and retired flags refused up front. */

export type MixReportArgs = Record<string, string | true>;

/** Flags the gate no longer takes, with why: refused (exit 2) before any setup rather than silently ignored. */
export const RETIRED_FLAGS: Readonly<Record<string, string>> = {
  "procedural-only": "procedural synthesis is the default now; drop --procedural-only (and pass --hybrid only to preload samples)",
};

/** Parse `argv` (without node and script); `error` is set when a retired flag appears. */
export function parseMixReportArgs(argv: readonly string[]): { args: MixReportArgs; error: string | null } {
  const args: MixReportArgs = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const n = argv[i + 1];
    if (n === undefined || n.startsWith("--")) args[a.slice(2)] = true; else { args[a.slice(2)] = n; i++; }
  }
  const retired = Object.keys(RETIRED_FLAGS).find((flag) => flag in args);
  return { args, error: retired ? `mix-report: --${retired} is retired: ${RETIRED_FLAGS[retired]}` : null };
}
