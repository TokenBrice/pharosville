#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = [
  "Usage: npm run worktree:new -- <name> [--ref <git-ref>] [--branch <branch-name>] [--install] [--skip-onboard]",
  "",
  "Creates .worktrees/<sanitized-name>, optionally runs npm ci there, then runs that checkout's onboarding check.",
].join("\n");

export function sanitizeSegment(value) {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

/** Absolute `.worktrees/<name>` path; throws when the sanitized name is empty or would leave that directory. */
export function resolveWorktreePath(repoRoot, rawName) {
  const name = sanitizeSegment(rawName);
  const worktreesRoot = resolve(repoRoot, ".worktrees");
  const worktreePath = resolve(worktreesRoot, name);
  if (!worktreePath.startsWith(worktreesRoot + sep)) {
    throw new Error(`Invalid worktree name ${JSON.stringify(rawName)}: it must name a directory inside .worktrees/.`);
  }
  return worktreePath;
}

/** The checkout's own copy of an agent script, or the caller's when the checked-out ref predates it. */
export function checkoutScript(checkoutRoot, callerRoot, name) {
  const relativePath = `scripts/pharosville/${name}`;
  const own = resolve(checkoutRoot, relativePath);
  return existsSync(own) ? own : resolve(callerRoot, relativePath);
}

/** Takes the value after a flag; null when it is missing or is itself a flag (`--ref --install`). */
export function takeFlagValue(args) {
  const value = args.shift();
  return value && !value.startsWith("-") ? value : null;
}

export function parseArgs(argv) {
  const args = [...argv];
  const parsed = {
    name: "",
    ref: "HEAD",
    branch: "",
    install: false,
    skipOnboard: false,
    help: false,
  };
  if (args.includes("--help") || args.includes("-h")) return { ...parsed, help: true };

  parsed.name = takeFlagValue(args) ?? "";
  if (!parsed.name) return null;

  while (args.length > 0) {
    const token = args.shift();
    if (token === "--install") {
      parsed.install = true;
    } else if (token === "--skip-onboard") {
      parsed.skipOnboard = true;
    } else if (token === "--ref" || token === "--branch") {
      const value = takeFlagValue(args);
      if (!value) return null;
      parsed[token.slice(2)] = value;
    } else {
      return null;
    }
  }

  return parsed;
}

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed) {
    console.error(USAGE);
    process.exit(1);
  }
  if (parsed.help) {
    console.log(USAGE);
    return;
  }

  const repoRoot = process.cwd();
  const worktreePath = resolveWorktreePath(repoRoot, parsed.name);
  if (existsSync(worktreePath)) throw new Error(`Worktree path already exists: ${worktreePath}`);

  const branchArgs = parsed.branch ? ["-b", parsed.branch] : [];
  run("git", ["worktree", "add", ...branchArgs, worktreePath, parsed.ref], repoRoot);

  if (parsed.install) {
    run("npm", ["ci"], worktreePath);
  }

  if (!parsed.skipOnboard) {
    run(process.execPath, [checkoutScript(worktreePath, repoRoot, "onboard-agent.mjs")], worktreePath);
  }

  const branch = execFileSync("git", ["branch", "--show-current"], { cwd: worktreePath, encoding: "utf8" }).trim();
  console.log("\nWorktree ready:");
  console.log(`- path: ${worktreePath}`);
  console.log(`- ref: ${parsed.ref}`);
  console.log(`- branch: ${branch || "(detached)"}`);
  if (!parsed.install) {
    console.log("- next: run `npm ci` inside the new worktree before running tests/build.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
