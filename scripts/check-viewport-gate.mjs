#!/usr/bin/env node
/**
 * Guard the viewport-gate lazy boundary at its real owner.
 *
 * `src/main.tsx` is the React-free entry that admits or denies the world (S08-I6): it must evaluate the
 * shared viewport predicates on the physical screen AND the window before it imports the Harbour runtime
 * chunk, and below the gate it may load only the welcome's own module. This keeps world data, Three.js
 * and GLB requests off blocked viewports without duplicating thresholds. `public/arrival-shell.css` repeats the
 * window half for the first paint, so its media query is held to the same numbers.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = process.cwd();
const gateModulePath = resolve(repoRoot, "src/systems/viewport-gate.ts");
const entryModulePath = resolve(repoRoot, "src/main.tsx");
const welcomeModulePath = resolve(repoRoot, "src/welcome-handoff.ts");
const shellCssPath = resolve(repoRoot, "public/arrival-shell.css");

export function extractGateConstants(source) {
  const longMatch = source.match(/export\s+const\s+MIN_LONG_SIDE_PX\s*=\s*(\d+)/);
  const shortMatch = source.match(/export\s+const\s+MIN_SHORT_SIDE_PX\s*=\s*(\d+)/);
  if (!longMatch || !shortMatch) {
    throw new Error("Could not parse the size-profile thresholds from src/systems/viewport-gate.ts");
  }
  return {
    longSide: Number(longMatch[1]),
    shortSide: Number(shortMatch[1]),
  };
}

const importsOf = (source) => [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'`]([^"'`]+)["'`]/g)].map((match) => match[1]);
/** Named, side-effect and re-export forms; `import(...)` is excluded. */
const staticImportsOf = (source) => [...source.matchAll(/\b(?:import|export)\s*(?:[^"';()]*?\bfrom\s*)?["']([^"']+)["']/g)].map((match) => match[1]);

/** Blanks comments and leaves string literals (which may hold `//`) alone. */
function stripComments(source) {
  return source.replace(
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (_match, literal) => literal ?? " ",
  );
}

/** The text between the brace at `open` and its partner, plus the index just past it. */
function braceBlock(source, open) {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}" && --depth === 0) return { body: source.slice(open + 1, index), end: index + 1 };
  }
  return { body: source.slice(open + 1), end: source.length };
}

/** Blanks the contents of string literals, keeping every index, so braces and semicolons inside them do not count. */
function blankStrings(source) {
  return source.replace(
    /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g,
    (literal) => `${literal[0]}${" ".repeat(literal.length - 2)}${literal[0]}`,
  );
}

/** Statements of a block body, split only outside nested brackets: `if (x) return;` stays one statement. */
function topLevelStatements(body) {
  const statements = [];
  let depth = 0, start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    if (depth !== 0 || (char !== ";" && char !== "}")) continue;
    statements.push(body.slice(start, index + 1).trim());
    start = index + 1;
  }
  return [...statements, body.slice(start).trim()].filter(Boolean);
}

/** Index just past the `if (!next)` branch when that branch always returns, else -1. */
function deniedBranchEnd(entry) {
  const source = blankStrings(entry);
  const denied = /\bif\s*\(\s*!next\s*\)\s*(return\s*;|\{)/.exec(source);
  if (!denied) return -1;
  const end = denied.index + denied[0].length;
  if (denied[1] !== "{") return end;
  const block = braceBlock(source, end - 1);
  return /^return\s*;$/.test(topLevelStatements(block.body).at(-1) ?? "") ? block.end : -1;
}

/** The first-paint gate: the undecided page hides the arrival, and one size query (the profile either way up) shows it. */
function shellCssErrors(source, { longSide, shortSide }) {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, " ");
  const errors = [];
  if (/\borientation\s*:/.test(css)) errors.push("public/arrival-shell.css must not use an orientation media query; the gate is a size test.");
  const undecided = ":root:not([data-pv-gate])";
  const gates = [];
  let unconditional = "", from = 0;
  for (const match of css.matchAll(/@media([^{]*)\{/g)) {
    if (match.index < from) continue;
    const block = braceBlock(css, match.index + match[0].length - 1);
    unconditional += css.slice(from, match.index);
    from = block.end;
    if (block.body.includes(undecided)) gates.push({ queries: match[1].replace(/\s+/g, "").split(",").sort(), body: block.body });
  }
  unconditional += css.slice(from);
  const expected = [[longSide, shortSide], [shortSide, longSide]]
    .map(([width, height]) => `(min-width:${width}px)and(min-height:${height}px)`).sort();
  const shows = (text, selector, display) => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].some(([, selectors, rules]) => (
    selectors.includes(undecided) && selectors.includes(selector) && new RegExp(`\\bdisplay\\s*:\\s*${display}\\b`).test(rules)
  ));
  if (gates.length !== 1 || gates[0].queries.join() !== expected.join()) {
    errors.push(`public/arrival-shell.css must pick the first paint with one @media rule: ${longSide}×${shortSide} or ${shortSide}×${longSide}.`);
  } else if (!shows(unconditional, "#root", "none") || !shows(gates[0].body, "#root", "block") || !shows(gates[0].body, ".pv-welcome", "none")) {
    errors.push("public/arrival-shell.css must hide #root by default and swap it with .pv-welcome inside the size query.");
  }
  return errors;
}

export function checkViewportGate({
  gateSource = readFileSync(gateModulePath, "utf8"),
  entrySource = readFileSync(entryModulePath, "utf8"),
  welcomeSource = readFileSync(welcomeModulePath, "utf8"),
  shellCssSource = readFileSync(shellCssPath, "utf8"),
} = {}) {
  const gateCode = stripComments(gateSource), entry = stripComments(entrySource), welcome = stripComments(welcomeSource);
  const gate = extractGateConstants(gateCode);
  const errors = [];
  const compactEntry = entry.replace(/\s+/g, "").replaceAll(",)", ")");

  if (!compactEntry.includes("isWidescreenViewport(window.screen.width,window.screen.height)")) {
    errors.push("src/main.tsx must apply isWidescreenViewport to the physical screen before mounting the world.");
  }
  if (!compactEntry.includes("canViewportShowMap(window.innerWidth,window.innerHeight)")) {
    errors.push("src/main.tsx must apply canViewportShowMap to the window before mounting the world.");
  }
  for (const [path, source] of [["src/main.tsx", entry], ["src/systems/viewport-gate.ts", gateCode]]) {
    if (/\borientation\s*:/.test(source)) {
      errors.push(`${path} must not gate on (orientation: portrait); both gate halves are size tests.`);
    }
  }
  // Neither the gate nor the welcome loads data, and these forms would also slip past the import checks below.
  for (const [path, source] of [["src/main.tsx", entry], ["src/welcome-handoff.ts", welcome]]) {
    for (const [name, pattern] of [
      ["fetch()", /\bfetch\s*(?:\?\.\s*)?\(/],
      ["new Worker()", /\bnew\s+(?:\w+\s*\.\s*)*(?:Shared)?Worker\s*\(/],
      ["import.meta.glob", /\bimport\s*\.\s*meta\s*\.\s*glob/],
    ]) if (pattern.test(source)) errors.push(`${path} runs before or below the gate and must not use ${name}.`);
  }
  const imports = importsOf(entry);
  if (!imports.includes("./harbour/app/react-entry")) {
    errors.push("src/main.tsx must lazy-import ./harbour/app/react-entry after the viewport gate.");
  }
  const strayImports = imports.filter((specifier) => ![
    "./error-reporter", "./systems/viewport-gate", "./harbour/app/poster", "./harbour/app/react-entry", "./welcome-handoff",
  ].includes(specifier));
  if (strayImports.length > 0) {
    errors.push(`src/main.tsx may import only the shell, the gate, the poster, the welcome and (lazily) the world: ${strayImports.join(", ")}.`);
  }
  if (staticImportsOf(entry).some((specifier) => specifier.startsWith("./harbour/") && specifier !== "./harbour/app/poster")) {
    errors.push("src/main.tsx must not statically import the Harbour runtime (only ./harbour/app/poster).");
  }
  const preload = entry.indexOf("data-pv-preload"), denied = deniedBranchEnd(entry);
  if (denied < 0) {
    errors.push("src/main.tsx must end its denied branch, if (!next), with return;.");
  } else {
    if (preload < denied) {
      errors.push("src/main.tsx must activate the inert world hints (data-pv-preload) only after the denied branch returns.");
    }
    const world = entry.search(/\bimport\s*\(\s*["'`]\.\/harbour\//);
    if (world >= 0 && world < denied) errors.push("src/main.tsx must import the world only after the denied branch returns.");
  }
  const welcomeImports = importsOf(welcome).filter((specifier) => !/^(?:\.\/systems\/viewport-gate|(?:\.\.\/|@)shared\/lib\/selection-link)$/.test(specifier));
  if (welcomeImports.length > 0) {
    errors.push(`src/welcome-handoff.ts loads below the gate and may import only the gate and the subject codec: ${welcomeImports.join(", ")}.`);
  }
  errors.push(...shellCssErrors(shellCssSource, gate));

  return { errors, gate };
}

function main() {
  let result;
  try {
    result = checkViewportGate();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  if (result.errors.length > 0) {
    console.error("Viewport-gate boundary check failed:");
    for (const message of result.errors) console.error(`- ${message}`);
    process.exit(1);
  }

  console.log(
    `Viewport-gate check passed (size profile ${result.gate.longSide}×${result.gate.shortSide}px, sorted; src/main.tsx admits, the Harbour runtime remains lazy).`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
