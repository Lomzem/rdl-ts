import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { parseExpression } from "../../src/syntax/index.js";
import {
  evaluateExpression,
  coerceValue,
  collectExpressionReferences,
  type ExpressionContext,
} from "../../src/values/index.js";
function ast(text: string) {
  const parsed = parseExpression(text);
  assert(parsed.ok, text);
  return parsed.value;
}
function evaluate(text: string, ctx?: ExpressionContext) {
  return evaluateExpression(ast(text), ctx);
}
test("overflow is distinct from intentional truncation and casts preserve unsigned widths", () => {
  for (const text of ["4'h1f", "3'b1000", "2'd4", "true ? 4'h1f : 0"]) {
    expect(evaluate(text)).toMatchObject({
      ok: false,
      error: { code: "expression.literal-overflow" },
    });
  }
  for (const type of ["longint", "longint unsigned"])
    expect(evaluate(type + "'(8'hff)")).toEqual({
      ok: true,
      value: { kind: "integer", value: 255n, width: 64 },
    });
  expect(evaluate("4'(8'hff)")).toEqual({
    ok: true,
    value: { kind: "integer", value: 15n, width: 4 },
  });
  expect(evaluate("boolean'(0)")).toEqual({ ok: true, value: { kind: "boolean", value: false } });
  expect(evaluate("bit'(true)")).toEqual({
    ok: true,
    value: { kind: "integer", value: 1n, width: 1 },
  });
  expect(evaluate("1 << 64'hffffffffffffffff")).toEqual({
    ok: true,
    value: { kind: "integer", value: 0n, width: 64 },
  });
  for (const text of ["1000001'(1)", "{1000001{1'b1}}", "1000000'(3) ** ~1000000'(0)"]) {
    expect(evaluate(text)).toMatchObject({ ok: false, error: { code: "expression.resource" } });
  }
});
test("a base parameter keeps the derived value but hides derived members", () => {
  const v = evaluate("Derived'{constructor:1,toString:2,__proto__:3}");
  assert(v.ok && v.value.kind === "struct");
  expect(Object.getPrototypeOf(v.value.fields)).toBeNull();
  const base = coerceValue("Base", v.value, {
    isSubtype: (d, b) => d === "Derived" && b === "Base",
  });
  assert(base.ok && base.value.kind === "struct");
  expect(base.value.fields).toBe(v.value.fields);
  const ctx: ExpressionContext = {
    resolve: () => base.value,
    hasMember: (type, name) => type === "Base" && name === "constructor",
  };
  expect(evaluate("p.constructor", ctx)).toEqual({
    ok: true,
    value: { kind: "integer", value: 1n, width: 64 },
  });
  expect(evaluate("p.__proto__", ctx)).toMatchObject({
    ok: false,
    error: { code: "expression.name" },
  });
  const text = "S'{data:a.b[IDX]->reset, mode:E::M}";
  expect(
    collectExpressionReferences(ast(text)).map((r) => text.slice(r.range.start, r.range.end)),
  ).toEqual(["S", "data", "a", "b", "IDX", "reset", "mode", "E", "M"]);
});
test("nested unary chains reach the evaluation depth limit without exhausting the parser stack", () => {
  const text = ("!".repeat(64) + "(").repeat(20) + "1" + ")".repeat(20);
  expect(evaluate(text)).toMatchObject({ ok: false, error: { code: "expression.resource" } });
  expect(parseExpression("1+1").ok).toBe(true);
});

test("struct equality requires own fields on both operands", () => {
  const member = { kind: "boolean", value: true } as const;
  const right = { other: member };
  Object.setPrototypeOf(right, { flag: member });
  const result = evaluate("a == b", {
    resolve: (name) => ({
      kind: "struct",
      structType: "S",
      fields: name === "a" ? { flag: member } : right,
    }),
  });
  expect(result).toEqual({ ok: true, value: { kind: "boolean", value: false } });
});
