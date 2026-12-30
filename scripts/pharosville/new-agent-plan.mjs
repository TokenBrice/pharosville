#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = [
  "Usage: npm run agent:plan:new -- <slug>",
  "",
  "Creates agents/<date>-<slug>.md from the plan template, adding a -2, -3, ... suffix instead of overwriting.",
].join("\n");

export function sanitizeSlug(value) {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

export function formatDate(date) {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Creates the first free `agents/<fileBase>[-N].md`; `wx` keeps a concurrent run from being overwritten. */
export function writePlanFile(repoRoot, fileBase, body) {
  const agentsDir = resolve(repoRoot, "agents");
  mkdirSync(agentsDir, { recursive: true });

  for (let counter = 1; ; counter += 1) {
    const outputPath = join(agentsDir, counter === 1 ? `${fileBase}.md` : `${fileBase}-${counter}.md`);
    try {
      writeFileSync(outputPath, body, { encoding: "utf8", flag: "wx" });
      return outputPath;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

function template({ title, today }) {
  return [
    `# ${title}`,
    "",
    `Date: ${today}`,
    "",
    "## Goal",
    "",
    "- ",
    "",
    "## Scope",
    "",
    "- In scope:",
    "- Out of scope:",
    "",
    "## Constraints",
    "",
    "- Keep changes route-local unless explicitly requested otherwise.",
    "- Preserve `/api/*` allowlist and server-side secret handling.",
    "",
    "## Plan",
    "",
    "1. ",
    "2. ",
    "3. ",
    "",
    "## Validation",
    "",
    "- [ ] `npm run validate:changed`",
    "- [ ] Additional focused checks (list exact commands):",
    "",
    "## Handoff",
    "",
    "- Files changed:",
    "- Risks/notes:",
    "- Follow-ups:",
    "",
  ].join("\n");
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const [slugArg] = args;
  const unknownFlag = args.find((arg) => arg.startsWith("-"));
  if (!slugArg || unknownFlag) {
    if (unknownFlag) console.error(`Unknown argument: ${unknownFlag}\n`);
    console.error(USAGE);
    process.exit(1);
  }

  const repoRoot = process.cwd();
  const slug = sanitizeSlug(slugArg);
  if (!slug) {
    console.error("Slug resolves to empty after sanitization.");
    process.exit(1);
  }

  const today = formatDate(new Date());
  const fileBase = `${today}-${slug}`;
  const title = slug.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
  const outputPath = writePlanFile(repoRoot, fileBase, template({ title, today }));

  console.log(`Created plan scaffold: ${outputPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
