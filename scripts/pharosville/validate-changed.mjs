#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Git's "no object" id, in SHA-1 or SHA-256 length. */
const isZeroSha = (sha) => /^0+$/.test(sha);
const SHA_PATTERN = "[0-9a-f]{40}(?:[0-9a-f]{24})?";
// The local ref is whatever the pusher typed (`:/fix bug` is legal), so only the last three fields are space-free.
const PRE_PUSH_LINE = new RegExp(`^(\\S.*) (${SHA_PATTERN}) (\\S+) (${SHA_PATTERN})$`);

const USAGE = [
  "Usage: npm run validate:changed -- [--pre-push] [--remote <name>]",
  "",
  "Picks the smallest validation lane (none, validate:docs or validate) for the changed files and runs it.",
  "",
  "  (default)        working-tree changes plus commits since the merge base with <remote>/main",
  "  --pre-push       read git's pre-push update lines from stdin instead",
  "  --remote <name>  remote whose main branch is the comparison base (default: origin)",
  "  -h, --help       show this help",
].join("\n");

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status === 0) return;
  const outcome = result.signal ? `was killed by ${result.signal}` : `failed (exit ${result.status})`;
  throw Object.assign(new Error(`\`${[command, ...args].join(" ")}\` ${outcome}.`), { exitCode: result.status || 1 });
}

/** Paths in `git status --porcelain=v1 -z` output; a rename or copy contributes both endpoints. */
export function parseChangedPaths(statusOutput) {
  const paths = [];
  const fields = statusOutput.split("\0");
  for (let index = 0; index < fields.length; index += 1) {
    const entry = fields[index];
    if (!entry) continue;
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) {
      index += 1;
      if (fields[index]) paths.push(fields[index]);
    }
  }
  return paths;
}

/** Paths in `git diff --name-status -z` output; a rename or copy contributes both endpoints. */
export function parseGitNameStatusPaths(nameStatusOutput) {
  const paths = [];
  const fields = nameStatusOutput.split("\0");
  let index = 0;
  while (index < fields.length) {
    const status = fields[index];
    index += 1;
    if (!status) continue;
    const pathCount = /^[RC]/.test(status) ? 2 : 1;
    paths.push(...fields.slice(index, index + pathCount).filter(Boolean));
    index += pathCount;
  }
  return paths;
}

/** Throws on any nonblank line that is not a pre-push update: skipping one would skip its validation. */
export function parsePrePushUpdates(input) {
  return input.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const match = PRE_PUSH_LINE.exec(line.trim());
    if (!match) throw new Error(`Malformed pre-push update line: ${JSON.stringify(line)}`);
    const [, localRef, localSha, remoteRef, remoteSha] = match;
    return { localRef, localSha, remoteRef, remoteSha };
  });
}

export function changedValidationUpdatesFromPrePushInput(input) {
  return parsePrePushUpdates(input).filter((update) => (
    !isZeroSha(update.localSha)
    && update.remoteRef.startsWith("refs/heads/")
    && update.remoteRef !== "refs/heads/main"
  ));
}

export function isDocsLikePath(path) {
  if (path.endsWith(".md")) return true;
  if (path.startsWith("docs/")) return true;
  if (path.startsWith("agents/")) return true;
  return false;
}

/** `null` paths mean the change set could not be determined, which validates everything. */
export function chooseValidationLane(paths) {
  if (paths === null) return "full";
  if (paths.length === 0) return "none";
  if (paths.every(isDocsLikePath)) return "docs";
  return "full";
}

function readGit(args, { cwd, exec }) {
  return exec("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"], // git's own message then travels in the thrown error
  });
}

function commitExists(revision, { cwd, exec }) {
  try {
    exec("git", ["cat-file", "-e", `${revision}^{commit}`], { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function diffPaths(base, tip, git) {
  return parseGitNameStatusPaths(readGit(["diff", "--name-status", "-z", "-M", base, tip], git));
}

/** Paths changed by one pushed ref, or null when no base commit is available locally to diff against. */
export function changedPathsForCommitRange(update, {
  cwd = process.cwd(),
  exec = execFileSync,
  remoteName = "origin",
} = {}) {
  // A remote tip that was never fetched cannot be diffed; compare with main instead, as for a new branch.
  const base = !isZeroSha(update.remoteSha) && commitExists(update.remoteSha, { cwd, exec })
    ? update.remoteSha
    : resolveMainlineBase(update.localSha, { cwd, exec, remoteName });
  return base === null ? null : diffPaths(base, update.localSha, { cwd, exec });
}

/** Union of the paths changed by every pushed non-main branch, or null when any of them is unknown. */
export function collectPrePushChangedPaths(input, {
  cwd = process.cwd(),
  exec = execFileSync,
  remoteName = "origin",
} = {}) {
  const paths = new Set();
  for (const update of changedValidationUpdatesFromPrePushInput(input)) {
    const changed = changedPathsForCommitRange(update, { cwd, exec, remoteName });
    if (changed === null) return null;
    for (const path of changed) paths.add(path);
  }
  return [...paths];
}

/**
 * Working-tree changes (untracked files included) plus everything committed since the merge base with main, so the
 * list is empty on a clean main at origin/main. Returns null when HEAD has commits but no main ref can say which are
 * new: callers must treat that as "everything changed". Throws outside a git checkout.
 */
export function collectChangedPaths({
  cwd = process.cwd(),
  exec = execFileSync,
  remoteName = "origin",
} = {}) {
  const git = { cwd, exec };
  const working = parseChangedPaths(readGit(["status", "--porcelain=v1", "-z", "--untracked-files=all"], git));
  if (!commitExists("HEAD", git)) return working;
  const base = resolveMainlineBase("HEAD", { ...git, remoteName });
  if (base === null) return null;
  return [...new Set([...diffPaths(base, "HEAD", git), ...working])];
}

/** The merge base with main, or null when none is known. A local `main` that is the tip itself proves nothing about it. */
function resolveMainlineBase(tip, { cwd, exec, remoteName }) {
  for (const candidate of new Set([`${remoteName}/main`, "origin/main", "main"])) {
    try {
      const base = exec("git", ["merge-base", tip, candidate], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (!base) continue;
      if (candidate === "main" && base === readGit(["rev-parse", "--verify", `${tip}^{commit}`], { cwd, exec }).trim()) continue;
      return base;
    } catch {
      // Try the next likely main ref.
    }
  }
  return null;
}

function runLane(lane, repoRoot) {
  if (lane === "none") {
    console.log("No changes detected. Nothing to validate.");
    return;
  }

  if (lane === "docs") {
    console.log("Detected docs-only change set. Running docs validation lane.");
    run("npm", ["run", "validate:docs"], repoRoot);
    return;
  }

  console.log("Detected code/assets/config changes. Running full validation lane.");
  run("npm", ["run", "validate"], repoRoot);
}

/** The full lane leaves out the slow archipelago compile, which CI runs when these paths can affect it. */
async function noteWorldLane(paths) {
  let affected = true; // an unknown change set, or a closure that cannot be traced, may affect it
  if (paths !== null) {
    try {
      // Imported here so the docs lane needs no installed dependencies.
      const { isWorldAffected } = await import("../harbour/archipelago/closure.mjs");
      affected = await isWorldAffected(paths);
    } catch { /* keep the note */ }
  }
  if (affected) console.log("Note: these changes can affect the archipelago compile, which this lane does not run. Also run `npm run test:world`.");
}

async function readPrePushStdin() {
  if (process.stdin.isTTY) {
    throw new Error("--pre-push reads git's update lines from stdin, but stdin is a terminal. Drop the flag to validate local changes.");
  }
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function parseArgs(argv) {
  const parsed = { help: false, prePush: false, remoteName: "origin" };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--pre-push") {
      parsed.prePush = true;
    } else if (arg === "--remote") {
      const value = argv[index + 1];
      if (!value || value.startsWith("-")) throw new Error("--remote requires a value");
      parsed.remoteName = value;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}\n\n${USAGE}`);
    }
  }

  return parsed;
}

async function main() {
  const { help, prePush, remoteName } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log(USAGE);
    return;
  }

  const cwd = process.cwd();
  const paths = prePush
    ? collectPrePushChangedPaths(await readPrePushStdin(), { cwd, remoteName })
    : collectChangedPaths({ cwd, remoteName });
  const lane = chooseValidationLane(paths);
  if (lane === "full" && !prePush) await noteWorldLane(paths);
  runLane(lane, cwd);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`[validate:changed] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(error?.exitCode ?? 1);
  });
}
