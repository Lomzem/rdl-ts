import { DEFAULT_LIMITS, err, ok, type Limits } from "../source/index.js";
import type {
  BooleanValue,
  EnumValue,
  Evaluation,
  IntegerValue,
  RdlValue,
  ExpressionContext,
} from "./types.js";
export const fail = (code: string, message: string) => err({ code: "expression." + code, message });
export const invalidType = () => fail("type", "Expected compatible operand types.");
export const resource = () => fail("resource", "Expression exceeds the work or bit width limit.");
export class Budget {
  private remaining: number;
  readonly width: number;
  constructor(limits?: Partial<Limits>) {
    this.remaining = limits?.expressionWork ?? DEFAULT_LIMITS.expressionWork;
    const width = limits?.bitWidth ?? DEFAULT_LIMITS.bitWidth;
    this.width = Number.isSafeInteger(width) ? Math.min(width, DEFAULT_LIMITS.bitWidth) : 0;
  }
  spend(work: number) {
    if (!Number.isSafeInteger(work) || work < 0 || !(this.remaining >= work)) return false;
    this.remaining -= work;
    return true;
  }
  fits(width: number) {
    return Number.isSafeInteger(width) && width >= 1 && width <= this.width;
  }
}
export function integerValue(value: bigint, width = 64): IntegerValue {
  if (!Number.isSafeInteger(width) || width < 1 || width > DEFAULT_LIMITS.bitWidth)
    return { kind: "integer", value };
  return { kind: "integer", value: BigInt.asUintN(width, value), width };
}
export function isIntegerValue(v?: RdlValue): v is IntegerValue {
  return v?.kind === "integer";
}
export const bool = (value: boolean): BooleanValue => ({ kind: "boolean", value });
const enums = new Map<string, string[]>([
  ["accesstype", ["rw", "wr", "r", "w", "rw1", "w1", "na"]],
  ["addressingtype", ["compact", "regalign", "fullalign"]],
  ["onreadtype", ["rclr", "rset", "ruser"]],
  ["onwritetype", ["woset", "woclr", "wot", "wzs", "wzc", "wzt", "wclr", "wset", "wuser"]],
  ["precedencetype", ["hw", "sw"]],
]);
export const isReservedEnumType = (type: string) => enums.has(type);
export function reservedEnumValue(memberName: string): EnumValue | undefined {
  for (const [enumName, members] of enums) {
    const index = members.indexOf(memberName);
    if (index >= 0) return { kind: "enum", enumName, memberName, value: BigInt(index) };
  }
}
export function numeric(v: RdlValue): bigint | undefined {
  if (v.kind === "boolean") return BigInt(v.value);
  if (v.kind === "integer" || (v.kind === "enum" && !enums.has(v.enumName))) return v.value;
}
export function widthOf(v: RdlValue) {
  if (v.kind === "integer" || v.kind === "enum") return v.width ?? 64;
  return 1;
}
export function literal(raw: string, budget: Budget): Evaluation {
  if (!budget.spend(raw.length)) return resource();
  const sized = /^([0-9]+)'([bBdDhH])([\da-fA-F][\da-fA-F_]*)$/u.exec(raw);
  const width = sized ? Number(sized[1]) : 64;
  if (!budget.fits(width)) return resource();
  const base = sized?.[2]?.toLowerCase();
  let digits = sized?.[3] ?? raw;
  if (base === "d" && !/^[0-9][0-9_]*$/u.test(digits))
    return fail("literal", "Invalid decimal literal.");
  if (base === "h") digits = "0x" + digits;
  if (base === "b") digits = "0b" + digits;
  if (!/^(?:0[xX][a-fA-F0-9][a-fA-F0-9_]*|0[bB][01][01_]*|[0-9][0-9_]*)$/u.test(digits))
    return fail("literal", "Invalid numeric literal.");
  const normalized = digits.replaceAll("_", "");
  if (normalized.length > budget.width + 2) return resource();
  const value = BigInt(normalized);
  if (value.toString(2).length > width)
    return fail("literal-overflow", `Literal does not fit in ${width} bits.`);
  return ok(integerValue(value, width));
}
export function coerceValue(
  type: string,
  value: RdlValue,
  ctx: ExpressionContext = {},
): Evaluation {
  type = type.trim().replace(/\s+/gu, " ");
  if (type.includes("|")) {
    for (const option of type.split("|")) {
      const choice = coerceValue(option, value, ctx);
      if (choice.ok) return choice;
    }
    return invalidType();
  }
  if (type.endsWith("[]") && value.kind === "array") {
    const elementType = type.slice(0, -2),
      elements: RdlValue[] = [];
    for (const item of value.elements) {
      const converted = coerceValue(elementType, item, ctx);
      if (!converted.ok) return converted;
      elements.push(converted.value);
    }
    return ok({ kind: "array", elements, elementType });
  }
  if (value.kind === "struct") {
    const current = value.declaredType ?? value.structType;
    if (type === current || ctx.isSubtype?.(current, type))
      return ok({ ...value, declaredType: type });
  }
  if (value.kind === "enum" && type === value.enumName) return ok(value);
  if (value.kind === "enumType" && type === "enumtype") return ok(value);
  if (
    value.kind === "reference" &&
    ["ref", "field", "signal", "reg", "regfile", "mem", "addrmap"].includes(type)
  )
    return ok(value);
  if (value.kind === "string" && type === "string") return ok(value);
  if (value.kind !== "integer" && value.kind !== "boolean") return invalidType();
  const n = BigInt(value.value);
  if (type === "boolean") return ok(bool(n !== 0n));
  if (type === "longint" || type === "longint unsigned") return ok(integerValue(n));
  if (["bit", "bit unsigned", "number"].includes(type)) return ok(integerValue(n, widthOf(value)));
  return invalidType();
}
