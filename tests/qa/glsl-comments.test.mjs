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

it("strips safe literal parts on both sides of multiline JS without touching escapes or block comments", () => {
  const source = [
    'const shader = /* glsl */ `',
    '// before',
    '${arr.map((row) => {',
    '  // JS comment',
    '  return row.join("/*");',
    '}).join("\\n")}',
    '/* literal // keep */',
    '// same unsafe part',
    '${other}',
    '// continuation\\',
    'continued',
    '${last}',
    'float a = 1.; // after',
    '`;',
  ].join("\n");
  expect(stripShaderComments(source, "example.ts").code).toBe(
    source.replace("// before", "").replace("// after", ""),
  );
});

it("follows nested woodblock template branches and preserves unrelated JS template arguments", () => {
  const source = [
    'const shader = /* glsl */ `',
    '// outer',
    '${wb ? `',
    '  // ink',
    '  ${detail ? (`',
    '    float k = 0.; // detail',
    '    ${arr.join("\\n")}',
    '  `) : ""}',
    '` : `',
    '  // fallback',
    '`}',
    '${helper(`',
    '  // JS text',
    '`)}',
    '`;',
  ].join("\r\n");
  expect(stripShaderComments(source, "example.ts").code).toBe(
    source.replace("// outer", "").replace("// ink", "").replace("// detail", "").replace("// fallback", ""),
  );
});
