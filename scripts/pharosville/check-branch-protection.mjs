#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const REQUIRED_BRANCH = "main";
const REQUIRED_STATUS_CHECKS = ["validate", "visual", "world"];
const DEFAULT_APPROVAL_POLICY = {
  maximum: Number.POSITIVE_INFINITY,
  minimum: 0,
  writeCapableCount: 1,
};

function toUnique(values) {
  return [...new Set(values)];
}

function stripHeadsPrefix(ref) {
  return ref.trim().replace(/^refs\/heads\//, "");
}

/** GitHub ruleset ref patterns: `~ALL`, `~DEFAULT_BRANCH`, or fnmatch where only `**` crosses a slash. */
function refPatternMatches(pattern, branch) {
  if (pattern === "~ALL") return true;
  if (pattern === "~DEFAULT_BRANCH") return branch === REQUIRED_BRANCH;
  const source = stripHeadsPrefix(pattern).replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => ({
    "**/": "(?:.*/)?",
    "**": ".*",
    "*": "[^/]*",
    "?": "[^/]",
  })[token] ?? `\\${token}`);
  return new RegExp(`^${source}$`).test(branch);
}

/** A ruleset that includes no refs applies to nothing on GitHub, so it does not match here either. */
function matchesBranch(rawBranch, conditions) {
  const branch = stripHeadsPrefix(rawBranch);
  const { exclude, include } = conditions?.ref_name ?? {};
  const matchesAny = (patterns) => Array.isArray(patterns) && patterns.some((pattern) => refPatternMatches(pattern, branch));
  return matchesAny(include) && !matchesAny(exclude);
}

export function approvalPolicyForCollaborators(collaborators) {
  const list = Array.isArray(collaborators) ? collaborators : [];
  const writeCapableCount = list.filter((collaborator) => (
    collaborator?.permissions?.admin === true
    || collaborator?.permissions?.maintain === true
    || collaborator?.permissions?.push === true
  )).length;
  return {
    maximum: Math.max(0, writeCapableCount - 1),
    minimum: writeCapableCount >= 2 ? 1 : 0,
    writeCapableCount,
  };
}

function approvalPolicyFailures(actual, policy) {
  const failures = [];
  if (actual < policy.minimum) {
    failures.push(`required approving reviews is ${actual}, expected ${policy.minimum}+`);
  }
  if (actual > policy.maximum) {
    failures.push(
      `required approving reviews is ${actual}, but only ${policy.writeCapableCount} write-capable collaborator(s) exist; authors cannot self-approve`,
    );
  }
  return failures;
}

export function validateBranchRulesetProtection(ruleset, branch, approvalPolicy = DEFAULT_APPROVAL_POLICY) {
  const failures = [];
  const checks = [];
  const rules = Array.isArray(ruleset?.rules) ? ruleset.rules : [];

  if (ruleset?.target && ruleset.target !== "branch") {
    failures.push(`ruleset target is ${ruleset.target}, expected branch`);
  }
  const enforced = ruleset?.enforcement === "active";
  if (!enforced) {
    failures.push(`ruleset enforcement is ${ruleset?.enforcement ?? "missing"}, expected active`);
  }
  for (const [type, effect] of [["deletion", "branch deletion is allowed"], ["non_fast_forward", "force pushes are allowed"]]) {
    if (!rules.some((rule) => rule?.type === type)) failures.push(`${type} rule is missing in ruleset (${effect})`);
  }

  const statusRule = rules.find((rule) => rule?.type === "required_status_checks");
  const reviewRule = rules.find((rule) => rule?.type === "pull_request");

  if (!statusRule) {
    failures.push("required status-checks rule is missing in ruleset");
  } else {
    const params = statusRule.parameters ?? {};
    const required = toUnique(
      (Array.isArray(params.required_status_checks) ? params.required_status_checks : [])
        .map((entry) => (typeof entry?.context === "string" ? entry.context.trim() : ""))
        .filter(Boolean),
    );
    checks.push(...required);
    if (params.strict_required_status_checks_policy !== true) {
      failures.push("required_status_checks strict mode is not enabled (branch must be up to date before merge)");
    }
    const missingChecks = REQUIRED_STATUS_CHECKS.filter((checkName) => !required.includes(checkName));
    if (missingChecks.length > 0) {
      failures.push(`required status checks missing: ${missingChecks.join(", ")}`);
    }
  }

  if (!reviewRule) {
    failures.push("pull-request rule is missing in ruleset");
  } else {
    const requiredApprovals = reviewRule.parameters?.required_approving_review_count ?? 0;
    failures.push(...approvalPolicyFailures(requiredApprovals, approvalPolicy));
  }

  return {
    checks: toUnique(checks),
    failures,
    isActive: enforced && matchesBranch(branch, ruleset?.conditions),
    name: ruleset?.name || "unnamed ruleset",
  };
}

export function validateBranchRulesets(payload, branch, approvalPolicy) {
  const rulesets = Array.isArray(payload) ? payload.filter((item) => item && typeof item === "object") : [];
  if (rulesets.length === 0) {
    return { checks: [], failures: ["no branch rulesets are configured for this repository"], activeName: "none" };
  }
  const validations = rulesets.map((ruleset) => validateBranchRulesetProtection(ruleset, branch, approvalPolicy));
  const passing = validations.filter((validation) => validation.failures.length === 0 && validation.isActive);
  if (passing.length > 0) {
    return {
      checks: toUnique(passing.flatMap((validation) => validation.checks)),
      failures: [],
      activeName: passing.map((validation) => validation.name).join(", "),
    };
  }
  const active = validations.filter((validation) => validation.isActive);
  if (active.length === 0) {
    return { checks: [], failures: [`no active ruleset found for branch ${branch}`], activeName: "none" };
  }
  return {
    checks: toUnique(active.flatMap((validation) => validation.checks)),
    failures: active.flatMap((validation) => validation.failures.map((failure) => `${validation.name}: ${failure}`)),
    activeName: active.map((validation) => validation.name).join(", "),
  };
}

function usage() {
  return [
    "Usage: node scripts/pharosville/check-branch-protection.mjs [--repo <owner/repo>] [--branch <branch-name>]",
    "",
    "Checks the GitHub branch protection settings for the target branch and",
    "validates required status checks + merge controls. Falls back to the",
    "repository's active rulesets when classic protection is not configured.",
  ].join("\n");
}

function parseArgs(argv) {
  let repo = process.env.GITHUB_REPOSITORY ?? null;
  let branch = REQUIRED_BRANCH;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    }
    if (arg === "--repo" || arg === "--branch") {
      const value = argv[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      if (arg === "--repo") repo = value;
      else branch = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return { repo, branch };
}

/** Accepts only a literal `owner/repo`: the value is spliced into GitHub API paths. */
export function parseRepositorySlug(value) {
  const slug = value.replace(/\.git$/, "");
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(slug) || slug.split("/").some((part) => /^\.+$/.test(part))) {
    throw new Error(`Invalid repository, expected <owner>/<repo>: ${JSON.stringify(value)}`);
  }
  const [owner, repo] = slug.split("/");
  return { owner, repo };
}

export function assertSafeBranchName(branch) {
  if (!/^[A-Za-z0-9._][A-Za-z0-9._/+#@=-]*$/.test(branch) || branch.includes("..")) {
    throw new Error(`Invalid branch name: ${JSON.stringify(branch)}`);
  }
}

function resolveRepository(repoArg) {
  if (repoArg) return parseRepositorySlug(repoArg);

  const gitUrl = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const match = /^(?:https?:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+)$/.exec(gitUrl);
  if (match) return parseRepositorySlug(match[1]);
  throw new Error("Cannot parse a GitHub repository from the origin remote; pass --repo <owner/repo>.");
}

function hasGhCli() {
  try {
    execFileSync("gh", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function runGhApiJson(path) {
  const raw = execFileSync("gh", ["api", path], { encoding: "utf8", stdio: "pipe" }).trim();
  if (!raw) throw new Error(`Empty response from gh api ${path}`);
  return JSON.parse(raw);
}

/** The list endpoint omits `rules` and `conditions`, so each branch ruleset is fetched on its own. */
function fetchBranchRulesets(owner, repo) {
  const summaries = runGhApiJson(`/repos/${owner}/${repo}/rulesets?per_page=100`);
  if (!Array.isArray(summaries)) throw new Error("Unexpected rulesets response from GitHub.");
  return summaries
    .filter((summary) => summary?.target === "branch" && Number.isInteger(summary.id))
    .map((summary) => runGhApiJson(`/repos/${owner}/${repo}/rulesets/${summary.id}`));
}

export function validateBranchProtection(payload, branch, approvalPolicy = DEFAULT_APPROVAL_POLICY) {
  const failures = [];
  const checks = Array.isArray(payload?.required_status_checks?.contexts)
    ? payload.required_status_checks.contexts
    : [];

  if (!payload?.required_status_checks) {
    failures.push("required_status_checks is not configured");
  } else {
    if (payload.required_status_checks.strict !== true) {
      failures.push("required_status_checks.strict is not enabled (branch must be up to date before merge)");
    }
    const missingChecks = REQUIRED_STATUS_CHECKS.filter((checkName) => !checks.includes(checkName));
    if (missingChecks.length > 0) {
      failures.push(`required status checks missing: ${missingChecks.join(", ")}`);
    }
  }

  if (!payload?.required_pull_request_reviews) {
    failures.push("required_pull_request_reviews is not configured");
  } else {
    const approvalCount = payload.required_pull_request_reviews.required_approving_review_count ?? 0;
    failures.push(...approvalPolicyFailures(approvalCount, approvalPolicy));
  }

  if (payload?.enforce_admins?.enabled !== true) failures.push("enforce_admins is not enabled");
  if (payload?.allow_force_pushes?.enabled === true) failures.push("force pushes are allowed (must be blocked)");
  if (payload?.allow_deletions?.enabled === true) failures.push("branch deletion is allowed (must be blocked)");

  return { branch, checks, failures };
}

function printIncomplete(heading, failures, command) {
  console.error(`\n✗ FAIL: ${heading}`);
  for (const failure of failures) console.error(`- ${failure}`);
  console.error(`\nActionable command: ${command}`);
  console.error("\nExpected required checks:");
  for (const required of REQUIRED_STATUS_CHECKS) console.error(`- ${required}`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { owner, repo } = resolveRepository(args.repo);
  const { branch } = args;
  assertSafeBranchName(branch);
  const endpoint = `/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}/protection`;

  if (!hasGhCli()) {
    console.error("GitHub CLI is required for this check. Install `gh` and authenticate: `gh auth login`.");
    process.exit(1);
  }

  let approvalPolicy;
  try {
    approvalPolicy = approvalPolicyForCollaborators(
      runGhApiJson(`/repos/${owner}/${repo}/collaborators?per_page=100`),
    );
  } catch (error) {
    console.error(`Unable to determine viable review policy: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }

  let payload;
  try {
    payload = runGhApiJson(endpoint);
  } catch (error) {
    try {
      const rulesetResult = validateBranchRulesets(fetchBranchRulesets(owner, repo), branch, approvalPolicy);
      if (rulesetResult.failures.length === 0) {
        console.log(`Branch protection check for ${owner}/${repo}#${branch}`);
        console.log(`- Active rulesets: ${rulesetResult.activeName}`);
        console.log(`- Required status checks: ${rulesetResult.checks.length === 0 ? "<none>" : rulesetResult.checks.join(", ")}`);
        console.log("\n✓ PASS: ruleset policy enforces merge-gate requirements.");
        process.exit(0);
      }
      console.error(`Unable to read classic branch protection: ${error instanceof Error ? error.message : String(error)}`);
      printIncomplete(`${branch} ruleset policy is incomplete.`, rulesetResult.failures, `gh api -X POST /repos/${owner}/${repo}/rulesets --input -`);
      process.exit(1);
    } catch (rulesError) {
      console.error(`Unable to read branch protection from ${owner}/${repo}@${branch}: ${error instanceof Error ? error.message : String(error)}`);
      console.error("If this branch uses a new GitHub ruleset instead of classic protection, check that ruleset has matching required checks.");
      console.error(`Ruleset inspection also failed: ${rulesError instanceof Error ? rulesError.message : String(rulesError)}`);
      process.exit(1);
    }
  }

  const { checks, failures } = validateBranchProtection(payload, branch, approvalPolicy);
  console.log(`Branch protection check for ${owner}/${repo}#${branch}`);
  console.log(`- Protection: ${payload.url}`);
  console.log(`- Required status checks: ${checks.length === 0 ? "<none>" : checks.join(", ")}`);
  console.log(
    `- Review policy: ${approvalPolicy.minimum} required approval(s), ${approvalPolicy.writeCapableCount} write-capable collaborator(s)`,
  );
  if (failures.length === 0) {
    console.log(`\n✓ PASS: ${branch} protection enforces merge-gate requirements.`);
    process.exit(0);
  }

  printIncomplete(`${branch} protection is incomplete.`, failures, `gh api -X PUT ${endpoint} --input -`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
