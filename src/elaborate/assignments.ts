import { nullRecord, type ComponentKind, type SourceRange } from "../source/index.js";
import type { PropertyValue, RdlValue } from "../map/index.js";
import type { AssignmentNode, ExpressionSyntax } from "../syntax/index.js";
import { integerValue } from "../values/index.js";
import { builtinProperties } from "./properties.js";
import { builtin, identifier, instancePath, value, type Session } from "./session.js";
import { evaluate, numberOf } from "./expressions.js";
import { convert } from "./structs.js";
import type { Draft, Scope } from "./types.js";

const initialProperties = new Map<ComponentKind, Record<string, PropertyValue>>();
for (const [key, rule] of Object.entries(builtinProperties)) {
  const initial: PropertyValue = rule.default
    ? { state: "known", origin: "builtin", value: rule.default }
    : { state: "unset" };
  for (const kind of rule.components) {
    const group = initialProperties.get(kind) ?? nullRecord<PropertyValue>();
    group[key] = initial;
    initialProperties.set(kind, group);
  }
}

export function defaults(kind: ComponentKind, name: string) {
  const props = Object.assign(nullRecord<PropertyValue>(), initialProperties.get(kind));
  props.name = { state: "known", origin: "builtin", value: { kind: "string", value: name } };
  return props;
}
interface Assignment {
  property: string;
  range: SourceRange;
  expression?: ExpressionSyntax;
  modifier?: AssignmentNode["modifier"];
}
export function assign(
  run: Session,
  d: Draft,
  s: Scope,
  node: Assignment,
  origin: "default" | "assignment" | "dynamic",
) {
  const name = node.property,
    b = builtinProperties[name],
    udp = run.udps.get(name),
    rule = b ?? udp;
  if (!rule) return;
  if (!rule.components.some((k) => k === "all" || k === d.kind)) {
    if (origin !== "default")
      run.report(
        name === "bridge" ? "bridge.invalid" : "property.component",
        "Property '" + name + "' is not allowed on " + d.kind + ".",
        node.range,
      );
    return;
  }
  if (origin === "dynamic" && b && !b.dynamic)
    return run.report(
      "property.dynamic",
      "Property '" + name + "' cannot be assigned dynamically.",
      node.range,
    );
  let v: RdlValue | undefined;
  if (node.expression) v = evaluate(run, s, node.expression.ast, true, rule.type);
  else if (b) {
    if (b.type.includes("boolean")) v = { kind: "boolean", value: true };
    else run.report("property.value", "Property '" + name + "' requires a value.", node.range);
  } else if (udp?.default) {
    origin = "default";
    s = udp.scope;
    v = evaluate(run, s, udp.default, !!udp.range);
  }
  if (v) v = convert(run, udp?.scope ?? s, rule.type, v, node.expression?.range ?? node.range, s);
  if (node.modifier) {
    if (name !== "intr")
      run.report("interrupt.modifier", "Interrupt modifiers require intr.", node.range);
    else if (node.modifier === "nonsticky") d.nonsticky = true;
    else d.interruptType = node.modifier;
  }
  if (v)
    d.properties[name] = {
      state: "known",
      origin,
      value: v,
      provenance: run.provenance(node.range),
    };
  else if (node.expression)
    d.properties[name] = { state: "unavailable", reason: "Invalid property expression." };
  else d.properties[name] = { state: "unset" };
}
export function dynamic(run: Session, s: Scope, node: AssignmentNode) {
  if (!node.target || !node.targetAst) return;
  let head = node.targetAst;
  const tail = [];
  while (head.kind === "select") {
    tail.push(head);
    head = head.base;
  }
  if (head.kind === "index")
    return run.report(
      "unsupported.array-assignment",
      "Individual array element assignments are unsupported.",
      node.range,
      true,
    );
  if (head.kind !== "identifier") return;
  const first = instancePath(s, head.name) ?? head.name;
  let target = run.paths.get(first);
  if (target) {
    const definition = identifier(target.syntax);
    run.reference(head.name, definition, head.range);
    if (!run.before(definition, node.range))
      return run.report(
        "dynamic.order",
        "Dynamic assignment precedes '" + head.name + "'.",
        node.targetRange,
      );
  }
  for (const part of tail.reverse()) {
    if (!target) break;
    target = run.paths.get(target.path + "." + part.name);
    if (target) run.reference(part.name, identifier(target.syntax), part.nameRange);
  }
  if (!target)
    return run.report(
      "reference.missing",
      "Unknown dynamic target '" + node.target + "'.",
      node.targetRange,
    );
  assign(run, target, s, node, "dynamic");
}
export function setWidth(run: Session, d: Draft, width: bigint) {
  const name = d.kind === "field" ? "fieldwidth" : "signalwidth";
  const specified = value(d, name);
  if (!builtin(d, name) && specified?.kind === "integer" && specified.value !== width)
    run.report("component.width", "Width conflicts with predefined width.", d.syntax.range);
  d.properties[name] = {
    state: "known",
    origin: "assignment",
    value: integerValue(width),
    provenance: run.provenance(d.syntax.range),
  };
}
export function bind(run: Session, d: Draft, caller: Scope) {
  const scopes: Scope[] = [];
  for (let s = d.scope.parent; s; s = s.parent) scopes.unshift(s);
  for (const s of scopes)
    for (const entry of s.defaults.values()) assign(run, d, entry.scope, entry.node, "default");
  for (const node of d.declaration.body)
    if (node.kind === "assignment" && !node.default && !node.dynamic)
      assign(run, d, d.scope, node, "assignment");
  const syntax = d.syntax;
  if (syntax.kind !== "instance") return;
  if (syntax.reset)
    assign(
      run,
      d,
      caller,
      { property: "reset", expression: syntax.reset, range: syntax.range },
      "assignment",
    );
  for (const dim of syntax.dimensions) {
    const n = numberOf(run, caller, dim);
    if (!n) run.report("array.dimension", "Dimensions must be positive integers.", dim.range);
    else d.dimensions.push(n);
  }
  if (syntax.stride && !d.dimensions.length)
    run.report("array.stride", "A stride requires an array.", syntax.range);
  if (syntax.address && syntax.alignment)
    run.report("address.conflict", "Fixed address and alignment cannot be combined.", syntax.range);
  if (d.kind === "field" || d.kind === "signal") {
    if (d.dimensions.length > 1)
      run.report("field.array", "Multiple dimensions are invalid.", syntax.range);
    if (d.dimensions[0]) setWidth(run, d, d.dimensions[0]);
    d.dimensions = [];
    if (d.kind === "field" && syntax.address)
      run.report("field.placement", "Fields cannot have addresses.", syntax.range);
    if (d.kind === "signal" && syntax.bitRange)
      run.report("signal.range", "Signals cannot have bit ranges.", syntax.range);
  }
}
