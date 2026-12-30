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

/** Three's GLSL3 prefixes, emulated. They open with a newline and go after `#version` and any `#define`s. */
export const GLSL3_VERT_PREFIX = `
precision highp float;
precision highp int;
uniform mat4 modelMatrix; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; uniform mat4 viewMatrix;
uniform mat3 normalMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
in vec3 position; in vec3 normal; in vec2 uv;
`;
export const GLSL3_FRAG_PREFIX = `
precision highp float;
precision highp int;
uniform mat4 viewMatrix; uniform vec3 cameraPosition; uniform bool isOrthographic;
`;
/** The same with three's `#define` shims for `attribute` / `varying` / `texture2D` sources, plus the shadow sampler. */
export const GLSL3_VERT_SHIM_PREFIX = `
#define attribute in
#define varying out
#define texture2D texture${GLSL3_VERT_PREFIX}precision highp sampler2DShadow;
`;
export const GLSL3_FRAG_SHIM_PREFIX = `
#define varying in
#define texture2D texture${GLSL3_FRAG_PREFIX}precision highp sampler2DShadow;
`;

export interface GlslEntry { name: string; src: string }

/** A hung compiler blocks the worker's event loop, where Vitest's own timeout cannot reach it. */
const BATCH_TIMEOUT_MS = 15_000;

/** One subprocess over every entry: its exit state, and its output split into one section per shader plus the rest. */
function runGlslang(entries: readonly GlslEntry[], flags: readonly string[]): { failed: boolean; logs: string[]; rest: string } {
  if (entries.length === 0) throw new Error("glslangValidator: no shaders to compile");
  const dir = mkdtempSync(join(tmpdir(), "pv-glsl-"));
  try {
    // the index keeps repeated names apart; the extension still selects the stage
    const files = entries.map(({ name }, i) => `${i}-${name}`);
    entries.forEach(({ src }, i) => writeFileSync(join(dir, files[i]!), src));
    const logs = entries.map(() => "");
    let out: string;
    let interrupted: boolean;
    try {
      execFileSync("glslangValidator", [...flags, ...files], { cwd: dir, stdio: "pipe", timeout: BATCH_TIMEOUT_MS });
      return { failed: false, logs, rest: "" };
    } catch (err) {
      const { stdout, stderr, signal, code } = err as { stdout?: Buffer; stderr?: Buffer; signal?: string; code?: string };
      interrupted = Boolean(signal) || code === "ETIMEDOUT";
      out = `${stdout?.toString() ?? ""}${stderr?.toString() ?? ""}`;
      if (!/ERROR/.test(out)) out += String(err);
    }
    // it prints each file's name on its own line, then that file's diagnostics; the link stage follows the last file
    let at = -1, rest = "";
    for (const line of out.split("\n")) {
      const file = files.indexOf(line.trim());
      if (file >= 0) at = file;
      else if (at < 0 || /^ERROR: Linking/.test(line)) { at = -1; rest += `${line}\n`; }
      else logs[at] += `${line}\n`;
    }
    const diagnostics = logs.map((log, i) => {
      const message = /ERROR/.test(log) ? log.trim() : interrupted ? "glslangValidator died before finishing" : "";
      return message ? `${entries[i]!.name}\n${message}` : "";
    });
    return { failed: true, logs: diagnostics, rest: rest.trim() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Compile many shaders in ONE `glslangValidator` process (a spawn costs far more than a compile). Returns one log per
 * entry, in order: `""` on success, else the entry's name and diagnostics. A failure the output pins on no shader
 * (a crash, a timeout) is reported on every entry, so it can never read as a pass.
 */
export function compileGlslBatch(entries: ReadonlyArray<GlslEntry>): string[] {
  const { failed, logs, rest } = runGlslang(entries, []);
  return failed && !logs.some(Boolean) ? entries.map(({ name }) => `${name}\n${rest || "glslangValidator failed"}`) : logs;
}

/**
 * Compile a vertex + fragment pair in one process; returns `""` or the diagnostics. `link` also links the two stages,
 * so a varying or uniform the two declare with different types fails too.
 */
export function compileGlslProgram(vert: string, frag: string, { link = false }: { link?: boolean } = {}): string {
  const { failed, logs, rest } = runGlslang([{ name: "program.vert", src: vert }, { name: "program.frag", src: frag }], link ? ["-l"] : []);
  return failed ? [...logs, rest].filter(Boolean).join("\n") || "glslangValidator failed" : "";
}
