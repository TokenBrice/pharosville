#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { discoverLocalPharosApiKey } from "./local-api-env.mjs";

const requiredPaths = [
  "AGENTS.md",
  "README.md",
  "docs/pharosville-page.md",
  "docs/pharosville/AGENT_ONBOARDING.md",
  "docs/pharosville/ARCHITECTURE.md",
  "docs/pharosville/TESTING.md",
  "docs/pharosville/ART_DIRECTION.md",
];

const writableScratchPaths = ["agents", "outputs"];
const repositoryHooksPath = ".githooks";

function summarizeGitStatus(repoRoot) {
  try {
    const output = execFileSync("git", ["status", "--short"], { cwd: repoRoot }).toString("utf8").trimEnd();
    return output ? { label: "dirty", lines: output.split(/\r?\n/) } : { label: "clean", lines: [] };
  } catch {
    return { label: "unknown (git status failed)", lines: [] };
  }
}

/** Read-only: installing hooks edits git config, which stays the operator's call. */
function readHooksPath(repoRoot) {
  try {
    return execFileSync("git", ["config", "--get", "core.hooksPath"], { cwd: repoRoot }).toString("utf8").trim();
  } catch {
    return "";
  }
}

function describeHooks(hooksPath) {
  if (!hooksPath) return "not installed (run `npm run hooks:install`)";
  if (hooksPath === repositoryHooksPath) return `${repositoryHooksPath} (installed)`;
  return `${hooksPath} (custom core.hooksPath; the repository's ${repositoryHooksPath} do not run)`;
}

function validateRequiredPaths(repoRoot) {
  const missing = [];
  for (const relativePath of requiredPaths) {
    if (!existsSync(resolve(repoRoot, relativePath))) {
      missing.push(relativePath);
    }
  }
  return missing;
}

function ensureScratchDirectories(repoRoot) {
  const created = [];
  const blocked = [];
  for (const relativePath of writableScratchPaths) {
    const absolutePath = resolve(repoRoot, relativePath);
    if (statSync(absolutePath, { throwIfNoEntry: false })?.isDirectory()) continue;
    try {
      mkdirSync(absolutePath, { recursive: true });
      created.push(relativePath);
    } catch (error) {
      blocked.push(`${relativePath}/ cannot be used as a scratch directory: ${error.code === "EEXIST" ? "a non-directory is in the way" : error.message}.`);
    }
  }
  return { blocked, created };
}

function hasLegacyOutputArtifacts(repoRoot) {
  const legacyOutputPath = resolve(repoRoot, "output");
  if (!existsSync(legacyOutputPath)) return false;
  return readdirSync(legacyOutputPath).length > 0;
}

function readEnginesNode(repoRoot) {
  try {
    const range = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")).engines?.node;
    return typeof range === "string" ? range : null;
  } catch {
    return null;
  }
}

/** Whether `version` satisfies a range of `^M.m.p` and `>=M.m.p` clauses joined by `||`; any other clause never matches. */
export function nodeVersionSatisfies(version, range) {
  const actual = version.split(".").map(Number);
  return range.split("||").some((clause) => {
    const match = /^(\^|>=)\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(clause.trim());
    if (!match) return false;
    const minimum = match.slice(2).map((part) => Number(part ?? 0));
    if (match[1] === "^" && actual[0] !== minimum[0]) return false;
    const difference = minimum.map((part, index) => actual[index] - part).find((delta) => delta !== 0) ?? 0;
    return difference >= 0;
  });
}

function main() {
  const repoRoot = process.cwd();
  const enginesNode = readEnginesNode(repoRoot);
  const missingPaths = validateRequiredPaths(repoRoot);
  const scratch = ensureScratchDirectories(repoRoot);
  const status = summarizeGitStatus(repoRoot);
  const legacyOutputWarning = hasLegacyOutputArtifacts(repoRoot);
  const apiKeyStatus = discoverLocalPharosApiKey(repoRoot);
  const hooksPath = readHooksPath(repoRoot);
  const dependenciesInstalled = existsSync(resolve(repoRoot, "node_modules/.package-lock.json"));

  console.log("PharosVille agent onboarding check");
  console.log(`- Node: v${process.versions.node} (supported: ${enginesNode ?? "unknown, package.json declares no engines.node"})`);
  console.log(`- Git worktree: ${status.label}`);
  console.log(`- Git hooks: ${describeHooks(hooksPath)}`);
  console.log(`- Dependencies: ${dependenciesInstalled ? "installed" : "not installed (run `npm ci`)"}`);
  console.log(`- Required files/directories: ${missingPaths.length === 0 ? "present" : "missing entries found"}`);
  if (apiKeyStatus.keyFound) {
    console.log(`- Local API key source: ${apiKeyStatus.source}`);
  } else {
    console.log("- Local API key source: not found");
  }

  if (status.lines.length > 0) {
    console.log("- Dirty entries:");
    for (const line of status.lines.slice(0, 10)) {
      console.log(`  ${line}`);
    }
    if (status.lines.length > 10) {
      console.log(`  ...and ${status.lines.length - 10} more`);
    }
  }

  if (scratch.created.length > 0) {
    console.log(`- Created scratch directories: ${scratch.created.join(", ")}`);
  }

  if (missingPaths.length > 0) {
    console.log("- Missing required onboarding paths:");
    for (const missingPath of missingPaths) {
      console.log(`  ${missingPath}`);
    }
  }

  if (legacyOutputWarning) {
    console.log("- Warning: legacy scratch directory 'output/' contains files. New scratch work should use 'outputs/'.");
  }
  if (enginesNode !== null && !nodeVersionSatisfies(process.versions.node, enginesNode)) {
    console.log(`- Warning: Node v${process.versions.node} is outside the supported range ${enginesNode}.`);
  }
  if (!apiKeyStatus.keyFound) {
    console.log("- Warning: ships/API data will not load in `npm run dev` without PHAROS_API_KEY.");
    if (apiKeyStatus.hints?.length) {
      console.log("- Checked locations:");
      for (const hint of apiKeyStatus.hints) {
        console.log(`  ${hint}`);
      }
    }
    console.log("- Suggested fix: copy `.env.example` to `.env.local`, set PHAROS_API_KEY, then run `npm run setup:local-api-key` to share it with linked worktrees.");
  }

  const nextCommands = [
    ...(dependenciesInstalled ? [] : ["npm ci"]),
    ...(hooksPath ? [] : ["npm run hooks:install"]),
    ...(apiKeyStatus.keyFound ? [] : ["npm run setup:local-api-key   # after setting PHAROS_API_KEY (see .env.example)"]),
    "npm run smoke:api-local",
    "npx vitest run --project suite <path>   # focused tests while iterating",
    "npm run validate:changed   # smallest lane covering your changes",
    "npm run validate:release   # before claiming release confidence",
  ];
  console.log("\nRecommended next commands:");
  nextCommands.forEach((command, index) => console.log(`${index + 1}. ${command}`));
  console.log("\nTask routing: docs/pharosville/AGENT_ONBOARDING.md");

  const failedChecks = [...scratch.blocked];
  if (missingPaths.length > 0) {
    failedChecks.push("Required onboarding files/directories are missing.");
  }

  if (failedChecks.length > 0) {
    console.error("\nOnboarding check failed:");
    for (const message of failedChecks) {
      console.error(`- ${message}`);
    }
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
