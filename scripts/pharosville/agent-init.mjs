#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { checkoutScript, resolveWorktreePath, takeFlagValue } from "./new-worktree.mjs";

const USAGE = [
  "Usage:",
  "  npm run agent:init -- [worktree-name] [--ref <git-ref>] [--branch <branch-name>] [--install]",
  "                       [--skip-setup-key] [--skip-smoke] [--skip-onboard]",
  "  npm run agent:init -- --worktree <name> [--ref <git-ref>] [--branch <branch-name>] [--install]",
  "",
  "Behavior:",
  "  - If a worktree name is provided, creates .worktrees/<sanitized-name> via new-worktree.mjs.",
  "  - --install runs npm ci in the target checkout (new worktree or current repo).",
  "  - By default runs setup-local-api-key, smoke-local-api, and onboard-agent in order.",
  "",
  "Examples:",
  "  npm run agent:init --",
  "  npm run agent:init -- --install",
  "  npm run agent:init -- feat-api-smoke --branch chore/feat-api-smoke --install",
  "  npm run agent:init -- --worktree perf-pass --ref origin/main --skip-smoke",
].join("\n");

export function parseArgs(argv) {
  const args = [...argv];
  const parsed = {
    worktreeName: "",
    ref: "HEAD",
    branch: "",
    install: false,
    runSetupKey: true,
    runSmoke: true,
    runOnboard: true,
    help: false,
  };

  while (args.length > 0) {
    const token = args.shift();

    if (token === "--help" || token === "-h") {
      parsed.help = true;
      continue;
    }

    if (token === "--install") {
      parsed.install = true;
      continue;
    }

    if (token === "--skip-setup-key") {
      parsed.runSetupKey = false;
      continue;
    }

    if (token === "--skip-smoke") {
      parsed.runSmoke = false;
      continue;
    }

    if (token === "--skip-onboard") {
      parsed.runOnboard = false;
      continue;
    }

    if (token === "--worktree") {
      const worktreeName = takeFlagValue(args);
      if (!worktreeName) return null;
      parsed.worktreeName = worktreeName;
      continue;
    }

    if (token === "--ref") {
      const ref = takeFlagValue(args);
      if (!ref) return null;
      parsed.ref = ref;
      continue;
    }

    if (token === "--branch") {
      const branch = takeFlagValue(args);
      if (!branch) return null;
      parsed.branch = branch;
      continue;
    }

    if (!token.startsWith("-") && !parsed.worktreeName) {
      parsed.worktreeName = token;
      continue;
    }

    return null;
  }

  if (parsed.help) return parsed;

  if (!parsed.worktreeName && (parsed.ref !== "HEAD" || parsed.branch)) {
    return null;
  }

  if (!parsed.worktreeName && !parsed.install && !parsed.runSetupKey && !parsed.runSmoke && !parsed.runOnboard) {
    return null;
  }

  return parsed;
}

function runStep(label, command, args, cwd) {
  console.log(`\n==> ${label}`);
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: process.env,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const code = typeof result.status === "number" ? result.status : 1;
    process.exit(code);
  }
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
  let targetCwd = repoRoot;

  if (parsed.worktreeName) {
    targetCwd = resolveWorktreePath(repoRoot, parsed.worktreeName);
    // Onboarding runs once, below, after the API key is in place.
    const worktreeCommandArgs = [checkoutScript(repoRoot, repoRoot, "new-worktree.mjs"), parsed.worktreeName, "--skip-onboard"];
    if (parsed.ref !== "HEAD") {
      worktreeCommandArgs.push("--ref", parsed.ref);
    }
    if (parsed.branch) {
      worktreeCommandArgs.push("--branch", parsed.branch);
    }
    if (parsed.install) {
      worktreeCommandArgs.push("--install");
    }

    runStep("Create worktree", "node", worktreeCommandArgs, repoRoot);
  } else if (parsed.install) {
    runStep("Install dependencies", "npm", ["ci"], targetCwd);
  }

  if (parsed.runSetupKey) {
    runStep(
      "Setup shared local API key",
      "node",
      [checkoutScript(targetCwd, repoRoot, "setup-local-api-key.mjs")],
      targetCwd,
    );
  }

  if (parsed.runSmoke) {
    runStep(
      "Run local API smoke",
      "node",
      [checkoutScript(targetCwd, repoRoot, "smoke-local-api.mjs")],
      targetCwd,
    );
  }

  if (parsed.runOnboard) {
    runStep(
      "Run agent onboarding check",
      "node",
      [checkoutScript(targetCwd, repoRoot, "onboard-agent.mjs")],
      targetCwd,
    );
  }

  console.log("\nagent:init completed.");
  console.log(`- target checkout: ${targetCwd}`);
  console.log(`- worktree created: ${parsed.worktreeName ? "yes" : "no"}`);
  console.log(`- install ran: ${parsed.install ? "yes" : "no"}`);
  console.log(`- setup key ran: ${parsed.runSetupKey ? "yes" : "no"}`);
  console.log(`- smoke ran: ${parsed.runSmoke ? "yes" : "no"}`);
  console.log(`- onboard ran: ${parsed.runOnboard ? "yes" : "no"}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
