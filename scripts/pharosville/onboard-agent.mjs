#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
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

const fallbackNodeMajor = 24;
const writableScratchPaths = ["agents", "outputs"];

function summarizeGitStatus(repoRoot) {
  try {
    const output = execFileSync("git", ["status", "--short"], { cwd: repoRoot }).toString("utf8").trim();
    if (!output) return { clean: true, lines: [] };
    return { clean: false, lines: output.split(/\r?\n/) };
  } catch {
    return { clean: false, lines: ["unable to read git status"] };
  }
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
  for (const relativePath of writableScratchPaths) {
    const absolutePath = resolve(repoRoot, relativePath);
    if (!existsSync(absolutePath)) {
      mkdirSync(absolutePath, { recursive: true });
      created.push(relativePath);
    }
  }
  return created;
}

function hasLegacyOutputArtifacts(repoRoot) {
  const legacyOutputPath = resolve(repoRoot, "output");
  if (!existsSync(legacyOutputPath)) return false;
  return readdirSync(legacyOutputPath).length > 0;
}

function detectMinimumNodeMajor(repoRoot) {
  try {
    const packageJson = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
    const enginesNode = packageJson?.engines?.node;
    const majorMatch = typeof enginesNode === "string" ? enginesNode.match(/>=\s*(\d+)/) : null;
    return majorMatch ? Number(majorMatch[1]) : fallbackNodeMajor;
  } catch {
    return fallbackNodeMajor;
  }
}

function main() {
  const repoRoot = process.cwd();
  const actualNodeMajor = Number(process.versions.node.split(".")[0]);
  const minimumNodeMajor = detectMinimumNodeMajor(repoRoot);
  const missingPaths = validateRequiredPaths(repoRoot);
  const createdScratchPaths = ensureScratchDirectories(repoRoot);
  const status = summarizeGitStatus(repoRoot);
  const legacyOutputWarning = hasLegacyOutputArtifacts(repoRoot);
  const apiKeyStatus = discoverLocalPharosApiKey(repoRoot);

  console.log("PharosVille agent onboarding check");
  console.log(`- Node: v${process.versions.node} (minimum major ${minimumNodeMajor})`);
  console.log(`- Git worktree: ${status.clean ? "clean" : "dirty"}`);
  console.log(`- Required files/directories: ${missingPaths.length === 0 ? "present" : "missing entries found"}`);
  if (apiKeyStatus.keyFound) {
    console.log(`- Local API key source: ${apiKeyStatus.source}`);
  } else {
    console.log("- Local API key source: not found");
  }

  if (!status.clean) {
    console.log("- Dirty entries:");
    for (const line of status.lines.slice(0, 10)) {
      console.log(`  ${line}`);
    }
    if (status.lines.length > 10) {
      console.log(`  ...and ${status.lines.length - 10} more`);
    }
  }

  if (createdScratchPaths.length > 0) {
    console.log(`- Created scratch directories: ${createdScratchPaths.join(", ")}`);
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
  if (actualNodeMajor < minimumNodeMajor) {
    console.log(
      `- Warning: minimum supported Node major is ${minimumNodeMajor}, current runtime is ${actualNodeMajor}.`,
    );
  }
  if (!apiKeyStatus.keyFound) {
    console.log("- Warning: ships/API data will not load in `npm run dev` without PHAROS_API_KEY.");
    if (apiKeyStatus.hints?.length) {
      console.log("- Checked locations:");
      for (const hint of apiKeyStatus.hints) {
        console.log(`  ${hint}`);
      }
    }
    console.log("- Suggested fix: run `npm run setup:local-api-key`.");
  }

  console.log("\nRecommended next commands:");
  if (apiKeyStatus.keyFound) {
    console.log("1. npm run smoke:api-local");
    console.log("2. npm run validate:docs");
    console.log("3. npm test -- src   # if code semantics changed");
    console.log("4. npm run validate:release   # before claiming release confidence");
  } else {
    console.log("1. npm run setup:local-api-key");
    console.log("2. npm run smoke:api-local");
    console.log("3. npm run validate:docs");
    console.log("4. npm run validate:release   # before claiming release confidence");
  }

  const failedChecks = [];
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
