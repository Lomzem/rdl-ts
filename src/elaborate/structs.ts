import { none, nullRecord, type SourceRange } from "../source/index.js";
import type { StructNode, StructMemberNode } from "../syntax/index.js";
import {
  coerceValue,
  integerValue,
  isReservedEnumType,
  reservedEnumValue,
  type RdlValue,
  type StructValue,
} from "../values/index.js";
import { componentKinds, COST, identifier, lookup, type Session } from "./session.js";
import type { Scope } from "./scope.js";

export function memberType(m: StructMemberNode) {
  return m.memberType + (m.isArray ? "[]" : "");
}
const scalarTypes = new Set([
  "boolean",
  "string",
  "longint",
  "longint unsigned",
  "bit",
  "bit unsigned",
  "accesstype",
  "addressingtype",
  "onreadtype",
  "onwritetype",
  "ref",
]);
export function checkType(
  run: Session,
  s: Scope,
  type: string,
  range: SourceRange,
  parameter = false,
) {
  const name = type.replace(/\[\]$/u, "");
  if (scalarTypes.has(name)) return;
  if (componentKinds.has(name) && !parameter) return;
  const found = lookup(run, s, name, range, true);
  if (found && found.node.kind !== "component") {
    run.use(name, identifier(found.node), range);
    return found;
  }
  const unsupported =
    parameter ||
    componentKinds.has(name) ||
    ["precedencetype", "number", "enumtype"].includes(name);
  run.report(
    unsupported ? "type.unsupported" : "struct.member-type",
    "Invalid declared type '" + name + "'.",
    range,
  );
}
export function members(run: Session, s: Scope, type: string, use?: SourceRange) {
  const fields = new Map<string, StructMemberNode>();
  let found = run.exhausted ? undefined : lookup(run, s, type, use, true);
  const seen = new Set<StructNode>();
  while (found?.node.kind === "struct" && !seen.has(found.node)) {
    const { node } = found;
    seen.add(node);
    for (const m of node.members) fields.set(m.name, m);
    found = node.base ? lookup(run, found.scope, node.base, node.baseRange, true) : undefined;
  }
  run.spend(fields.size * COST.statement + seen.size * COST.scope);
  return fields;
}
export function checkStruct(
  run: Session,
  s: Scope,
  node: StructNode,
  done: Set<StructNode>,
  chain = new Set<StructNode>(),
) {
  if (!done.has(node)) run.within(s, node, () => checkMembers(run, s, node, done, chain));
}
function checkMembers(
  run: Session,
  s: Scope,
  node: StructNode,
  done: Set<StructNode>,
  chain: Set<StructNode>,
) {
  if (!run.spend(node.members.length * COST.value)) return;
  if (chain.has(node))
    return run.report("struct.cycle", "Circular struct composition or inheritance.", node.range);
  if (chain.size >= 256)
    return run.report("resource.struct-depth", "Struct nesting limit exceeded.", node.range, true);
  chain.add(node);
  const names = new Set<string>();
  if (node.base) {
    const base = lookup(run, s, node.base, node.baseRange, true);
    if (base?.node.kind !== "struct")
      run.unknown("struct.base", "base struct", node.base, node.range);
    else {
      run.use(node.base, identifier(base.node), node.baseRange);
      checkStruct(run, base.scope, base.node, done, chain);
      for (const name of members(run, s, node.base, node.baseRange).keys()) names.add(name);
    }
  }
  for (const m of node.members) {
    if (names.has(m.name))
      run.report("struct.duplicate", "Duplicate struct member '" + m.name + "'.", m.range);
    names.add(m.name);
    const field = checkType(run, s, m.memberType, m.typeRange ?? m.range);
    if (field?.node.kind === "struct") checkStruct(run, field.scope, field.node, done, chain);
  }
  done.add(node);
  chain.delete(node);
}
function subtype(run: Session, s: Scope, current: string, expected: string, use?: SourceRange) {
  const base = lookup(run, s, expected, use, true)?.node;
  let found = lookup(run, s, current, use, true);
  const seen = new Set<StructNode>();
  while (found?.node.kind === "struct" && !seen.has(found.node)) {
    if (found.node === base || !run.spend(COST.scope)) return true;
    seen.add(found.node);
    found = found.node.base
      ? lookup(run, found.scope, found.node.base, found.node.baseRange, true)
      : undefined;
  }
  return false;
}
/** Replaces an enumerator by its number if the type needs a number (6.2.5.3). */
export function toNumber(run: Session, type: string, v: RdlValue, range?: SourceRange): RdlValue {
  if (v.kind === "array" && type.endsWith("[]")) {
    const [first] = v.elements;
    // Elements of several types stay an error, as in systemrdl-compiler.
    const isOneEnum = v.elements.every(
      (item) => item.kind === "enum" && first?.kind === "enum" && item.enumName === first.enumName,
    );
    if (!isOneEnum) return v;
    const elements = v.elements.map((item) => toNumber(run, type.slice(0, -2), item, range));
    return { ...v, elements };
  }
  if (v.kind !== "enum" || isReservedEnumType(v.enumName)) return v;
  if (!/^(?:boolean|bit|longint|number)\b/u.test(type)) return v;
  run.report(
    "property.enum",
    `'${v.memberName}' needs a cast to a number.`,
    range,
    false,
    "warning",
  );
  return integerValue(v.value, v.width, v.sized);
}
/** Gives a value the type that its place needs. */
export function convert(
  run: Session,
  s: Scope,
  type: string,
  v: RdlValue,
  range?: SourceRange,
  origin = s,
) {
  v = toNumber(run, type, v, range);
  if (v.kind === "integer" && (type.startsWith("bit|") || type.includes("|bit"))) type = "bit";
  if (v.kind === "integer" && type === "bit" && v.width !== undefined) return v;
  return coerce(run, s, type, v, range, origin);
}
/** Spends the work to copy, compare or check a value, which can contain one part many times. */
function spendOn(run: Session, v: RdlValue): boolean {
  if (v.kind === "integer" || v.kind === "enum")
    return run.spend(COST.step + (v.width ?? 64) * COST.character);
  if (v.kind === "enumType")
    return run.spend(
      v.members.reduce((sum, m) => sum + COST.step + (m.width ?? 64) * COST.character, 0),
    );
  let parts: readonly RdlValue[] = none;
  if (v.kind === "array") parts = v.elements;
  if (v.kind === "struct") parts = Object.values(v.fields);
  return run.spend(COST.step) && parts.every((part) => spendOn(run, part));
}
function coerce(
  run: Session,
  s: Scope,
  type: string,
  v: RdlValue,
  range: SourceRange | undefined,
  origin: Scope,
) {
  if (!run.spend(type.length * COST.character) || !spendOn(run, v)) return;
  const result = coerceValue(type, v, {
    isSubtype: (current, base) => subtype(run, origin, current, base, range),
  });
  let name: string | undefined;
  if (v.kind === "enum") name = v.enumName;
  if (v.kind === "struct") name = v.declaredType ?? v.structType;
  if (
    result.ok &&
    (!name ||
      lookup(run, s, type, undefined, true)?.node === lookup(run, origin, type, range, true)?.node)
  )
    return result.value;
  run.report("property.type", "Value is incompatible with '" + type + "'.", range);
}
function fallback(m: StructMemberNode): RdlValue | undefined {
  if (m.isArray) return { kind: "array", elements: [] };
  if (m.memberType === "boolean") return { kind: "boolean", value: false };
  if (m.memberType === "string") return { kind: "string", value: "" };
  if (m.memberType === "accesstype") return reservedEnumValue("rw");
  if (m.memberType === "addressingtype") return reservedEnumValue("regalign");
}
export function literal(
  run: Session,
  s: Scope,
  name: string,
  provided: Readonly<Record<string, RdlValue>>,
  range?: SourceRange,
): StructValue | undefined {
  const found = lookup(run, s, name, range, true);
  if (found?.node.kind !== "struct") return;
  if (found.node.abstract) {
    run.report("struct.abstract", "Cannot instantiate an abstract struct.", range);
    return;
  }
  const fields = nullRecord<RdlValue>();
  const definitions = members(run, s, name, range);
  for (const key of Object.keys(provided))
    if (!definitions.has(key)) run.unknown("struct.member", "member", key, range);
  for (const m of definitions.values()) {
    const v = provided[m.name] ?? fallback(m);
    if (!v) {
      run.report("struct.member", "Member '" + m.name + "' requires a value.", range);
      continue;
    }
    const converted = convert(run, found.scope, memberType(m), v, range, s);
    if (converted) fields[m.name] = converted;
  }
  return { kind: "struct", structType: name, fields };
}
