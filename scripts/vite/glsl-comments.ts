import MagicString from "magic-string";
import type { Plugin } from "vite";
import ts from "typescript";

/**
 * Vite treats GLSL as arbitrary strings, so shader documentation survives JS minification.
 * Touch only whole physical lines inside marked template text. Keep newlines for compiler
 * diagnostics and patch anchors. Leave interpolations and multiline constructs alone.
 */
export function stripShaderComments(source: string, id: string) {
  const file = ts.createSourceFile(id, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const edits = new MagicString(source);
  function visit(node: ts.Node, shaderValue = false) {
    // Woodblock branches return GLSL directly. Conditions and helper arguments are ordinary JS.
    if (shaderValue && ts.isConditionalExpression(node)) {
      visit(node.whenTrue, true);
      visit(node.whenFalse, true);
      return;
    }
    if (shaderValue && ts.isParenthesizedExpression(node)) {
      visit(node.expression, true);
      return;
    }
    if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const start = node.getStart(file);
      const marked = shaderValue || /\/\* glsl \*\/\s*$/.test(source.slice(node.getFullStart(), start));
      if (!marked) return;
      const parts = ts.isTemplateExpression(node) ? [node.head, ...node.templateSpans.map((s) => s.literal)] : [node];
      for (const part of parts) {
        // Delimiters on each side keep lines shared with JS expressions out of the match.
        const from = part.getStart(file);
        const raw = source.slice(from, part.end);
        if (/\/\*|\*\/|\\/.test(raw)) continue;
        for (const match of raw.matchAll(/(?<=\n)[^\n\r]*?\/\/[^\r\n]*(?=\r?\n)/g)) {
          const slash = match.index + match[0].indexOf("//");
          edits.remove(from + slash, from + match.index + match[0].length);
        }
      }
      if (ts.isTemplateExpression(node)) {
        for (const span of node.templateSpans) visit(span.expression, true);
      }
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!edits.hasChanged()) return null;
  return { code: edits.toString(), map: edits.generateMap({ hires: true, source: id }) };
}

export function glslComments(): Plugin {
  return {
    name: "pharosville-glsl-comments",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      if (id.includes("/src/harbour/") && id.endsWith(".ts") && code.includes("/* glsl */")) {
        return stripShaderComments(code, id);
      }
      return null;
    },
  };
}
