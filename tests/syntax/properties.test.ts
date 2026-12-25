import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  compile,
  openSource,
  parseDocument,
  type SyntaxNode,
  type ExpressionNode,
  type SourceRange,
} from "../../src/index.js";
import { parseExpression } from "../../src/syntax/index.js";

const tokens = fc.constantFrom(
  "addrmap top {",
  "reg {",
  "field {}",
  "name",
  "[7:0]",
  "@",
  "0x10",
  ";",
  "}",
  "};",
  "/*",
  "//",
  "\n",
  "=",
  "\u0000",
  "\ud800",
  "`define",
);
const fragment = fc.array(tokens).map((parts) => parts.join(" "));
const source = fc.oneof(
  fc.nat(32).map((n) => `(bank[${n}].value + 1) * -2`),
  fc.string(),
  fc.string({ unit: "binary" }),
  fragment,
  fragment.map((body) => "addrmap top { reg { field {} f; " + body + " } ctrl; };"),
);

function checkSpan(node: SyntaxNode | ExpressionNode, parent: Pick<SourceRange, "start" | "end">) {
  const { range } = node;
  assert(
    parent.start <= range.start && range.start <= range.end && range.end <= parent.end,
    JSON.stringify({ parent, range }),
  );
  if ("children" in node) {
    for (const child of node.children) checkSpan(child, range);
    return;
  }
  for (const child of expressionChildren(node)) if (child) checkSpan(child, range);
}
function expressionChildren(node: ExpressionNode) {
  switch (node.kind) {
    case "unary":
      return [node.operand];
    case "binary":
      return [node.left, node.right];
    case "select":
      return [node.base];
    case "index":
      return [node.base, node.index, node.endIndex];
    case "conditional":
      return [node.condition, node.consequent, node.alternate];
    case "cast":
      return [node.target, node.operand];
    case "array":
    case "concat":
      return node.elements;
    case "replication":
      return [node.count, node.value];
    case "struct":
      return node.entries.map((e) => e.value);
    case "parenthesized":
      return [node.expression];
    case "number":
    case "string":
    case "identifier":
    case "boolean":
      return [];
  }
}
test("arbitrary source survives parsing, compilation and unedited serialization", () => {
  return fc.assert(
    fc.property(source, (text) => {
      const bounds = { start: 0, end: text.length };
      const expression = parseExpression(text);
      if (expression.ok) checkSpan(expression.value, bounds);
      compile(text);
      const opened = openSource(text);
      assert(opened.ok);
      assert.equal(opened.value.serialize()[0]?.text, text);
      for (const node of parseDocument(text).nodes) checkSpan(node, bounds);
    }),
    { seed: 5201, numRuns: 500 },
  );
});
