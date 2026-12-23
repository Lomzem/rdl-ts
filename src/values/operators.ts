import { ok } from "../source/index.js";
import type { BinaryOperator, UnaryOperator } from "../syntax/index.js";
import type { Evaluation, RdlValue } from "./types.js";
import {
  type Budget,
  integerValue,
  numeric,
  widthOf,
  fail,
  invalidType,
  resource,
  bool,
} from "./scalars.js";

function power(base: bigint, exponent: bigint, width: number, budget: Budget): Evaluation {
  if (exponent < 0n) return invalidType();
  if (exponent === 0n || base === 1n) return ok(integerValue(1n, width));
  if (base === 0n || ((base & 1n) === 0n && exponent >= BigInt(width)))
    return ok(integerValue(0n, width));
  if (!budget.spend(exponent.toString(2).length * width)) return resource();
  let result = 1n;
  while (exponent > 0n) {
    if (exponent & 1n) result = BigInt.asUintN(width, result * base);
    base = BigInt.asUintN(width, base * base);
    exponent >>= 1n;
  }
  return ok(integerValue(result, width));
}
export function unary(op: UnaryOperator, v: RdlValue, width: number, budget: Budget): Evaluation {
  if (!budget.fits(width) || !budget.spend(width)) return resource();
  const n = numeric(v);
  if (n === undefined) return invalidType();
  switch (op) {
    case "!":
      return ok(bool(n === 0n));
    case "+":
      return ok(integerValue(n, width));
    case "-":
      return ok(integerValue(-n, width));
    case "~":
      return ok(integerValue(~n, width));
    case "&":
    case "~&":
      return ok(bool((n === BigInt.asUintN(width, -1n)) === (op === "&")));
    case "|":
    case "~|":
      return ok(bool((n !== 0n) === (op === "|")));
    case "^":
    case "~^":
    case "^~": {
      let parity = false;
      for (const bit of n.toString(2)) if (bit === "1") parity = !parity;
      return ok(bool(parity === (op === "^")));
    }
  }
}
function equal(a: RdlValue, b: RdlValue, budget: Budget, depth = 0): boolean | undefined {
  if (depth > 256 || !budget.spend(1) || a.kind === "reference" || b.kind === "reference") return;
  if (a.kind === "enum" && b.kind === "enum")
    return a.enumName === b.enumName && a.memberName === b.memberName;
  if (a.kind === "string" && b.kind === "string") return a.value === b.value;
  if (a.kind === "struct" && b.kind === "struct") {
    if (
      a.structType !== b.structType ||
      Object.keys(a.fields).length !== Object.keys(b.fields).length
    )
      return false;
    for (const [name, v] of Object.entries(a.fields)) {
      if (!Object.hasOwn(b.fields, name)) return false;
      const other = b.fields[name];
      if (!other) return false;
      const same = equal(v, other, budget, depth + 1);
      if (!same) return same;
    }
    return true;
  }
  if (a.kind === "array" && b.kind === "array") {
    if (a.elements.length !== b.elements.length) return false;
    for (const [i, v] of a.elements.entries()) {
      const other = b.elements[i];
      if (!other) return false;
      const same = equal(v, other, budget, depth + 1);
      if (!same) return same;
    }
    return true;
  }
  if (
    a.kind === "enum" ||
    b.kind === "enum" ||
    numeric(a) === undefined ||
    numeric(b) === undefined
  )
    return;
  return numeric(a) === numeric(b);
}
export function binary(
  op: BinaryOperator,
  left: RdlValue,
  right: RdlValue,
  width: number,
  budget: Budget,
): Evaluation {
  if (!budget.fits(width) || !budget.spend(width)) return resource();
  if (op === "==" || op === "!=") {
    const same = equal(left, right, budget);
    return same === undefined ? invalidType() : ok(bool(same === (op === "==")));
  }
  if (left.kind === "enum" && right.kind === "enum" && left.enumName !== right.enumName)
    return invalidType();
  const a = numeric(left),
    b = numeric(right);
  if (a === undefined || b === undefined) {
    if (left.kind === "reference" || right.kind === "reference")
      return fail("nonconstant", "Runtime references cannot be evaluated as integers.");
    return invalidType();
  }
  let result: bigint;
  switch (op) {
    case "<":
      return ok(bool(a < b));
    case ">":
      return ok(bool(a > b));
    case "<=":
      return ok(bool(a <= b));
    case ">=":
      return ok(bool(a >= b));
    case "&&":
      return ok(bool(a !== 0n && b !== 0n));
    case "||":
      return ok(bool(a !== 0n || b !== 0n));
    case "**":
      return power(a, b, width, budget);
    case "+":
      result = a + b;
      break;
    case "-":
      result = a - b;
      break;
    case "*":
      result = a * b;
      break;
    case "/":
    case "%":
      if (b === 0n) return fail("zero", "Division by zero.");
      result = op === "/" ? a / b : a % b;
      break;
    case "&":
      result = a & b;
      break;
    case "|":
      result = a | b;
      break;
    case "^":
      result = a ^ b;
      break;
    case "~^":
    case "^~":
      result = ~(a ^ b);
      break;
    case "<<":
    case ">>":
      if (b < 0n) return invalidType();
      if (b >= BigInt(width)) return ok(integerValue(0n, width));
      result = op === "<<" ? a << b : a >> b;
      break;
  }
  return ok(integerValue(result, width));
}
export function concatenate(parts: readonly RdlValue[], count: bigint, budget: Budget): Evaluation {
  if (count < 1n || count > BigInt(budget.width)) return resource();
  const copies = Number(count);
  if (parts.every((v) => v.kind === "string")) {
    const length = parts.reduce((sum, v) => sum + v.value.length, 0) * copies;
    if (length > budget.width || !budget.spend(length)) return resource();
    return ok({
      kind: "string",
      value: parts
        .map((v) => v.value)
        .join("")
        .repeat(copies),
    });
  }
  let width = 0;
  const bits: string[] = [];
  for (const part of parts) {
    const n = numeric(part),
      size = widthOf(part);
    if (n === undefined) return invalidType();
    width += size;
    if (!budget.fits(size) || !budget.fits(width * copies) || !budget.spend(size * copies))
      return resource();
    bits.push(BigInt.asUintN(size, n).toString(2).padStart(size, "0"));
  }
  if (!width) return invalidType();
  return ok(integerValue(BigInt("0b" + bits.join("").repeat(copies)), width * copies));
}
