import { named, nullRecord, ok, err } from "../source/index.js";
import type { ExpressionNode } from "../syntax/index.js";
import type { Evaluation, ExpressionContext, RdlValue } from "./types.js";
import {
  Budget,
  bool,
  coerceValue,
  fail,
  integerValue,
  invalidType,
  literal,
  numeric,
  reservedEnumValue,
  isReservedEnumType,
  isSized,
  resource,
  widthOf,
} from "./scalars.js";
import { binary, unary, concatenate } from "./operators.js";

type NodeOf<K extends ExpressionNode["kind"]> = Extract<ExpressionNode, { kind: K }>;
type Inference = Shape | Extract<Evaluation, { ok: false }>;
interface Shape {
  kind: RdlValue["kind"];
  width: number;
  sized?: boolean;
  type?: string;
}
const booleanShape: Shape = { kind: "boolean", width: 1 };
function shapeOf(v: RdlValue): Shape {
  let type: string | undefined;
  if (v.kind === "enum") type = v.enumName;
  if (v.kind === "struct") type = v.declaredType ?? v.structType;
  return { kind: v.kind, width: widthOf(v), sized: isSized(v), type };
}
/** Marks a result of 64 bits if an operand gives it that width. */
function withSize(result: Evaluation, sized = false): Evaluation {
  if (!sized || !result.ok || result.value.kind !== "integer") return result;
  return ok(integerValue(result.value.value, result.value.width, true));
}
const texts = new WeakMap<ExpressionNode, string>();
/** Reads the escapes of a string once, however many instances use it. */
function textOf(node: NodeOf<"string">) {
  if (!node.raw.includes("\\")) return node.raw.slice(1, -1);
  let text = texts.get(node);
  if (text === undefined) {
    text = node.raw
      .slice(1, -1)
      .replace(/\\([\\"ntr])/gu, (_, c: string) => ({ n: "\n", t: "\t", r: "\r" })[c] ?? c);
    texts.set(node, text);
  }
  return text;
}
const widest = (a: Shape, b: Shape) => ({
  width: Math.max(a.width, b.width),
  sized: a.sized || b.sized,
});
const comparison = ["==", "!=", "<", ">", "<=", ">=", "&&", "||"];
const leftSized = ["**", "<<", ">>"];
const leaves = new Set<ExpressionNode["kind"]>(["number", "boolean", "string", "identifier"]);
class Evaluator {
  readonly budget: Budget;
  private cache?: Map<ExpressionNode, Map<number, Evaluation>>;
  private shapes?: Map<ExpressionNode, Inference>;
  constructor(readonly ctx: ExpressionContext) {
    this.budget = new Budget(ctx.limits);
  }
  /** Reads a value as a number, which an enumerator is only after a cast. */
  private number(v: RdlValue) {
    if (v.kind === "enum") this.ctx.readsNumber?.(v);
    return numeric(v);
  }
  evaluate(node: ExpressionNode, width = 0, depth = 0, typeOnly = false): Evaluation {
    if (depth > 256 || !this.budget.spend(1)) return resource();
    if (
      node.kind !== "binary" &&
      node.kind !== "unary" &&
      node.kind !== "conditional" &&
      node.kind !== "parenthesized"
    )
      width = 0;
    if (!depth && leaves.has(node.kind))
      return this.checked(node, width, depth, typeOnly) ?? resource();
    this.cache ??= new Map();
    let byWidth = this.cache.get(node);
    if (!byWidth) {
      byWidth = new Map();
      this.cache.set(node, byWidth);
    }
    const key = typeOnly ? -1 : width;
    const cached = byWidth.get(key);
    if (cached) return cached;
    const result = this.checked(node, width, depth, typeOnly);
    if (result) byWidth.set(key, result);
    return result ?? resource();
  }
  /** Undefined if the value does not fit in its own width. */
  private checked(node: ExpressionNode, width: number, depth: number, typeOnly: boolean) {
    const computed = this.compute(node, width, depth + 1, typeOnly);
    if (!computed.ok)
      return computed.error.range ? computed : err({ ...computed.error, range: node.range });
    const value = computed.value;
    if (value.kind === "integer" || value.kind === "enum") {
      const bits = widthOf(value);
      if (!this.budget.fits(bits) || value.value >> BigInt(bits) !== 0n) return;
    }
    return computed;
  }
  private shape(node: ExpressionNode, depth: number): Inference {
    if (depth > 256 || !this.budget.spend(1)) return resource();
    this.shapes ??= new Map();
    const cached = this.shapes.get(node);
    if (cached) return cached;
    const result = this.infer(node, depth + 1);
    this.shapes.set(node, result);
    return result;
  }
  private infer(node: ExpressionNode, depth: number): Inference {
    if (node.kind === "parenthesized") return this.shape(node.expression, depth);
    if (node.kind === "unary") {
      if (!["+", "-", "~"].includes(node.operator)) return booleanShape;
      const operand = this.shape(node.operand, depth);
      if ("error" in operand) return operand;
      return { ...operand, kind: "integer" };
    }
    if (node.kind === "binary") {
      if (comparison.includes(node.operator)) return booleanShape;
      const left = this.shape(node.left, depth),
        right = this.shape(node.right, depth);
      if ("error" in left) return left;
      if ("error" in right) return right;
      const { width, sized } = leftSized.includes(node.operator) ? left : widest(left, right);
      return { kind: "integer", width, sized };
    }
    if (node.kind === "conditional") {
      const a = this.shape(node.consequent, depth),
        b = this.shape(node.alternate, depth);
      if ("error" in a) return a;
      if ("error" in b) return b;
      if (a.kind === b.kind && a.type === b.type) return { ...a, ...widest(a, b) };
      if ([a.kind, b.kind].every((k) => k === "integer" || k === "boolean"))
        return { kind: "integer", ...widest(a, b) };
      return invalidType();
    }
    const value = this.evaluate(node, 0, depth);
    return value.ok ? shapeOf(value.value) : value;
  }
  private compute(
    node: ExpressionNode,
    width: number,
    depth: number,
    typeOnly: boolean,
  ): Evaluation {
    switch (node.kind) {
      case "number":
        return literal(node.raw, this.budget);
      case "boolean":
        return ok(bool(node.raw === "true"));
      case "string":
        return ok({ kind: "string", value: textOf(node) });
      case "identifier": {
        const reserved = node.escaped || typeOnly ? undefined : reservedEnumValue(node.name);
        const value = reserved ?? this.ctx.resolve?.(node.name, typeOnly);
        return value ? ok(value) : fail("name", `Unknown identifier '${node.name}'.`);
      }
      case "parenthesized":
        return this.evaluate(node.expression, width, depth, typeOnly);
      case "index":
        return this.index(node, depth);
      case "select":
        return this.select(node, depth);
      case "struct": {
        const fields = nullRecord<RdlValue>();
        for (const entry of node.entries) {
          if (Object.hasOwn(fields, entry.name))
            return fail("struct", `Duplicate member '${entry.name}'.`);
          const value = this.evaluate(entry.value, 0, depth);
          if (!value.ok) return value;
          fields[entry.name] = value.value;
        }
        const value = this.ctx.struct?.(node.typeName, fields);
        if (this.ctx.struct && !value)
          return fail("struct", `Invalid struct literal '${node.typeName}'.`);
        if (value)
          return ok({ ...value, fields: Object.assign(nullRecord<RdlValue>(), value.fields) });
        return ok({ kind: "struct", structType: node.typeName, fields });
      }
      case "array":
      case "concat": {
        const elements: RdlValue[] = [];
        for (const element of node.elements) {
          const value = this.evaluate(element, 0, depth);
          if (!value.ok) return value;
          elements.push(value.value);
        }
        return node.kind === "array" ? ok({ kind: "array", elements }) : this.join(elements, 1n);
      }
      case "replication": {
        const count = this.evaluate(node.count, 0, depth);
        if (!count.ok) return count;
        const n = this.number(count.value);
        if (n === undefined) return invalidType();
        const value = this.evaluate(node.value, 0, depth);
        return value.ok ? this.join([value.value], n) : value;
      }
      case "cast":
        return this.cast(node, depth);
      case "conditional": {
        const condition = this.evaluate(node.condition, 0, depth);
        if (!condition.ok) return condition;
        const n = this.number(condition.value);
        if (n === undefined) return invalidType();
        const shape = this.shape(node, depth);
        if ("error" in shape) return shape;
        const size = Math.max(width, shape.width);
        const selected = this.evaluate(n === 0n ? node.alternate : node.consequent, size, depth);
        if (!selected.ok || shape.kind !== "integer") return selected;
        const value = this.number(selected.value);
        return value === undefined ? invalidType() : ok(integerValue(value, size, shape.sized));
      }
      case "unary": {
        const size = ["+", "-", "~"].includes(node.operator) ? width : 0;
        const operand = this.evaluate(node.operand, size, depth);
        if (!operand.ok) return operand;
        this.number(operand.value);
        const bits = Math.max(size, widthOf(operand.value));
        return withSize(
          unary(node.operator, operand.value, bits, this.budget),
          isSized(operand.value),
        );
      }
      case "binary":
        return this.operation(node, width, depth);
    }
  }
  private operation(node: NodeOf<"binary">, width: number, depth: number): Evaluation {
    const { operator: op } = node;
    if (op === "&&" || op === "||") {
      const lhs = this.evaluate(node.left, 0, depth);
      if (!lhs.ok) return lhs;
      const n = this.number(lhs.value);
      if (n === undefined) return invalidType();
      if ((op === "&&") === (n === 0n)) return ok(bool(n !== 0n));
    }
    const lhs = this.shape(node.left, depth),
      rhs = this.shape(node.right, depth);
    if ("error" in lhs) return lhs;
    if ("error" in rhs) return rhs;
    const size = Math.max(
      comparison.includes(op) ? 0 : width,
      lhs.width,
      leftSized.includes(op) ? 0 : rhs.width,
    );
    const left = this.evaluate(node.left, size, depth);
    if (!left.ok) return left;
    const right = this.evaluate(node.right, leftSized.includes(op) ? 0 : size, depth);
    if (!right.ok) return right;
    if (op !== "==" && op !== "!=") for (const v of [left.value, right.value]) this.number(v);
    const sized = lhs.sized || (rhs.sized && !leftSized.includes(op));
    return withSize(binary(op, left.value, right.value, size, this.budget), sized);
  }
  private join(parts: readonly RdlValue[], count: bigint) {
    for (const part of parts) this.number(part);
    return withSize(concatenate(parts, count, this.budget), true);
  }
  private cast(node: NodeOf<"cast">, depth: number): Evaluation {
    const value = this.evaluate(node.operand, 0, depth);
    if (!value.ok) return value;
    const target = node.target;
    if (target.kind === "identifier" && !target.escaped) {
      const type = target.name;
      if (["boolean", "bit", "longint", "longint unsigned"].includes(type)) {
        const n = numeric(value.value);
        if (n === undefined) return invalidType();
        return coerceValue(
          type,
          integerValue(n, widthOf(value.value), isSized(value.value)),
          this.ctx,
        );
      }
      if (type === "string" || isReservedEnumType(type))
        return coerceValue(type, value.value, this.ctx);
    }
    const size = this.evaluate(target, 0, depth);
    if (!size.ok) return size;
    const n = numeric(value.value),
      bits = this.number(size.value);
    if (n === undefined || bits === undefined) return invalidType();
    const width = Number(bits);
    if (!this.budget.fits(width) || !this.budget.spend(width)) return resource();
    return ok(integerValue(n, width, true));
  }
  private index(node: NodeOf<"index">, depth: number): Evaluation {
    const base = this.evaluate(node.base, 0, depth);
    if (!base.ok) return base;
    const key = this.evaluate(node.index, 0, depth);
    if (!key.ok) return key;
    const index = this.number(key.value),
      v = base.value;
    if (index === undefined || index < 0n || node.endIndex) return invalidType();
    if (v.kind === "array") {
      const item = v.elements[Number(index)];
      if (item) return ok(item);
    }
    if (v.kind === "reference") {
      const last = v.path.at(-1);
      if (last)
        return ok({
          ...v,
          path: [...v.path.slice(0, -1), { ...last, indices: [...(last.indices ?? []), index] }],
        });
    }
    return fail("index", "Invalid array target or index.");
  }
  private select(node: NodeOf<"select">, depth: number): Evaluation {
    const { name, operator } = node;
    const base = this.evaluate(node.base, 0, depth, operator === "::");
    if (!base.ok) {
      if (node.base.kind === "identifier") {
        const resolved = this.ctx.resolve?.(node.base.name + operator + name);
        if (resolved) return ok(resolved);
      }
      return base;
    }
    const value = base.value;
    if (value.kind === "struct" && operator === ".") {
      const type = value.declaredType ?? value.structType;
      const visible = this.ctx.hasMember?.(type, name) ?? type === value.structType;
      const member = value.fields[name];
      if (visible && Object.hasOwn(value.fields, name) && member) return ok(member);
    }
    if (value.kind === "enumType" && operator === "::") {
      const member = named(value.members, name);
      if (member)
        return ok({
          kind: "enum",
          enumName: value.name,
          memberName: name,
          value: member.value,
          width: member.width,
          ...(member.sized && { sized: true }),
        });
    }
    if (value.kind === "reference" && operator !== "::") {
      const path = operator === "." ? [...value.path, { name }] : value.path;
      this.ctx.reference?.(path.map((p) => p.name).join("."));
      return ok({ kind: "reference", path, property: operator === "->" ? name : undefined });
    }
    return fail("name", `Unknown selection '${name}'.`);
  }
}
export function evaluateExpression(expr: ExpressionNode, ctx: ExpressionContext = {}): Evaluation {
  const evaluator = new Evaluator(ctx);
  const result = evaluator.evaluate(expr);
  ctx.spend?.(evaluator.budget.steps, evaluator.budget.bits);
  if (result.ok) return result;
  return err({ ...result.error, range: result.error.range ?? expr.range });
}
