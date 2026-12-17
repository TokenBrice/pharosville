import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Whether `glslangValidator` is installed on PATH. Fails closed in CI so GLSL ES 3.00 suites never skip silently. */
export const GLSLANG: boolean = (() => {
  try {
    return execFileSync("glslangValidator", ["--version"], { stdio: "pipe" }).length > 0;
  } catch {
    return false;
  }
})();

if (Boolean(process.env.CI) && process.env.CI !== "false" && !GLSLANG) {
  throw new Error(
    "glslangValidator is required in CI: install glslang-tools (apt-get install -y --no-install-recommends glslang-tools) so the GLSL ES 3.00 compile checks run.",
  );
}

/** Compile a GLSL source string with `glslangValidator`; returns `""` on success or diagnostics on failure. */
export function compileGlsl(name: string, src: string): string {
  const dir = mkdtempSync(join(tmpdir(), "pv-glsl-"));
  try {
    const file = join(dir, name);
    writeFileSync(file, src);
    execFileSync("glslangValidator", [file], { stdio: "pipe" });
    return "";
  } catch (err) {
    const out = (err as { stdout?: Buffer }).stdout?.toString();
    if (out && out.length > 0) return out;
    const stderr = (err as { stderr?: Buffer }).stderr?.toString();
    return stderr && stderr.length > 0 ? stderr : String(err);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
