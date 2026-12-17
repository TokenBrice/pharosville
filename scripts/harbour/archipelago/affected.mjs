import { execFileSync } from "node:child_process";
import { isWorldAffected, ROOT } from "./closure.mjs";

function mustAlwaysRun(env = process.env) {
  const event = env.GITHUB_EVENT_NAME;
  if (event === "workflow_dispatch" || event === "schedule") return true;
  if (event === "push" && env.GITHUB_REF === "refs/heads/main") return true;
  return false;
}

async function main() {
  const base = process.argv[2]?.trim() ?? "";
  if (mustAlwaysRun() || !base || /^0+$/.test(base)) {
    console.log("run=true");
    return;
  }
  const diff = execFileSync(
    "git",
    ["-c", "core.quotepath=false", "diff", "--name-only", "--no-renames", `${base}...HEAD`],
    { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const changed = diff.split("\n").map((line) => line.trim()).filter(Boolean);
  console.log((await isWorldAffected(changed, ROOT)) ? "run=true" : "run=false");
}

main().catch((error) => {
  console.error("affected.mjs: failing open to run=true:", error instanceof Error ? error.message : String(error));
  console.log("run=true");
});
