import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { parseExpression } from "../../src/syntax/index.js";
import { evaluateExpression } from "../../src/values/index.js";
function evaluate(text: string) {
  const parsed = parseExpression(text);
  return parsed.ok ? evaluateExpression(parsed.value) : parsed;
}
function value(text: string) {
  const result = evaluate(text);
  assert(result.ok, text);
  return result.value;
}
test("exact unsigned arithmetic and expression widths", () => {
  expect(value("64'hffffffffffffffff")).toEqual({
    kind: "integer",
    value: 0xffffffffffffffffn,
    width: 64,
    sized: true,
  });
  expect(value("8'hff + 8'h01")).toEqual({ kind: "integer", value: 0n, width: 8 });
  expect(value("-8'h01")).toEqual({ kind: "integer", value: 255n, width: 8 });
  expect(value("(8'hff + 8'h01) + 16'h0000")).toEqual({ kind: "integer", value: 256n, width: 16 });
  expect(value("2 ** 63")).toEqual({ kind: "integer", value: 1n << 63n, width: 64 });
});
test("casts and operand-controlled shifts", () => {
  expect(value("4'(8'hff)")).toEqual({ kind: "integer", value: 15n, width: 4 });
  expect(value("boolean'(0)")).toEqual({ kind: "boolean", value: false });
  expect(value("longint unsigned'(true)")).toEqual({ kind: "integer", value: 1n, width: 64 });
  expect(value("8'hff << 8")).toEqual({ kind: "integer", value: 0n, width: 8 });
});
test("logical operators, comparison, conditional and reductions", () => {
  expect(value("2 + 3 * 4 == 14 && !false")).toEqual({ kind: "boolean", value: true });
  expect(value("true ? 7 : 1 / 0")).toEqual({ kind: "integer", value: 7n, width: 64 });
  expect(value("&4'hf")).toEqual({ kind: "boolean", value: true });
  expect(value("^4'b1011")).toEqual({ kind: "boolean", value: true });
  expect(value("~^4'b1011")).toEqual({ kind: "boolean", value: false });
});
test("concatenation replication arrays and strings", () => {
  expect(value("{4'ha,4'hb}")).toEqual({ kind: "integer", value: 171n, width: 8 });
  expect(value("{3{4'ha}}")).toEqual({ kind: "integer", value: 2730n, width: 12 });
  expect(value("'{1,2,3}[1]")).toEqual({ kind: "integer", value: 2n, width: 64 });
  expect(value('{"hello", " world"}')).toEqual({ kind: "string", value: "hello world" });
});
test("invalid expressions are values", () => {
  for (const expression of ["1 / 0", "1; 2", "missing", "0'(1)", "2 **", '1 + "x"'])
    expect(!evaluate(expression).ok).toBe(true);
});

test("conditional branches determine width and require compatible types", () => {
  expect(value("true ? 8'hff + 8'h01 : 16'h0000")).toEqual({
    kind: "integer",
    value: 256n,
    width: 16,
  });
  expect(value("(8'hff + 8'hff) == 16'h1fe")).toEqual({ kind: "boolean", value: true });
  expect(!evaluate('true ? 1 : "wrong"').ok).toBe(true);
});
test("long arithmetic chains do not repeatedly evaluate the same subexpression", () => {
  expect(value(Array.from({ length: 150 }, () => "1").join("+"))).toEqual({
    kind: "integer",
    value: 150n,
    width: 64,
  });
});

test("large replication and reductions bound bigint work", () => {
  expect(value("{1000000{1'b1}}")).toEqual({
    kind: "integer",
    value: (1n << 1_000_000n) - 1n,
    width: 1_000_000,
  });
  expect(value("^(~1000000'(0))")).toEqual({ kind: "boolean", value: false });
  expect(value("^(~999999'(0))")).toEqual({ kind: "boolean", value: true });
  expect(value("{5{3'b101}}")).toEqual({ kind: "integer", value: 0b101101101101101n, width: 15 });
});
test("exponentiation limits work and resolves modular zero without multiplication", () => {
  const rejected = evaluate("1000000'(3) ** ~1000000'(0)");
  expect(!rejected.ok).toBe(true);
  if (!rejected.ok) expect(rejected.error.code).toBe("expression.resource");
  expect(value("1000000'(2) ** ~1000000'(0)")).toEqual({
    kind: "integer",
    value: 0n,
    width: 1_000_000,
  });
  expect(value("0 ** 0")).toEqual({ kind: "integer", value: 1n, width: 64 });
  expect(value("3 ** 127")).toEqual({
    kind: "integer",
    value: BigInt.asUintN(64, 3n ** 127n),
    width: 64,
  });
});
