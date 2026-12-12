import { expect, it } from "vitest";
import { stripShaderComments } from "../../scripts/vite/glsl-comments";

it("strips only complete GLSL lines' comments without moving directives, JS interpolations or patch anchors", () => {
  const source = [
    'const url = "https://example.org"; // JS',
    'const raw = `untouched\n// JS text\n`;',
    'const shader = /* glsl */ `',
    '#include <lights_fragment_begin>',
    '// fog',
    '  float wet = 0.2; // rain',
    '${choose("// js", `nested`)} // mixed',
    '#define R 3 // range',
    '`;',
  ].join("\r\n");
  expect(stripShaderComments(source, "example.ts").code).toBe(
    source.replace("// fog", "").replace("// rain", "").replace("// range", ""),
  );
});

it("leaves unmarked strings, block comments and escaped newlines alone", () => {
  for (const source of ['const a = `\n// text\n`;', 'const a = /* glsl */ `\n/* x // */\n`;',
    'const a = /* glsl */ `\n// comment\\\ncontinued\n`;']) {
    expect(stripShaderComments(source, "example.ts")).toBeNull();
  }
});
