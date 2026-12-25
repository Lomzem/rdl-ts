import {
  deepFreeze,
  freezeNew,
  none,
  type ComponentKind,
  type SourceRange,
} from "../source/index.js";
import type { PropertyOrigin, PropertyValue, RdlValue } from "../map/index.js";
import type { AssignmentNode, ExpressionNode, ExpressionSyntax } from "../syntax/index.js";
import { integerValue, reservedEnumValue, smallDecimal } from "../values/index.js";
import { FieldProperties, unset } from "./field-properties.js";
import { builtinProperties } from "./properties.js";
import {
  builtin,
  COST,
  enabled,
  identifier,
  instancePath,
  value,
  type Session,
} from "./session.js";
import { evaluate, numberOf, toNumber } from "./expressions.js";
import { convert } from "./structs.js";
import type { Draft, Setter } from "./types.js";
import type { Scope } from "./scope.js";
import { ADDRESS_LIMIT, countOf } from "./allocation.js";

const initialEntries = new Map<ComponentKind, [string, PropertyValue][]>();
for (const [key, rule] of Object.entries(builtinProperties)) {
  const initial: PropertyValue = rule.default
    ? { state: "known", origin: "builtin", value: rule.default }
    : unset;
  for (const kind of rule.components) {
    const entries = initialEntries.get(kind) ?? [];
    entries.push([key, deepFreeze(initial)]);
    initialEntries.set(kind, entries);
  }
}
/**
 * V8 keeps an object from `fromEntries` or a spread in its fast layout. An object that starts without
 * a prototype, or gets its properties one at a time, becomes a hash table. That makes each copy about
 * four times slower and five times larger.
 */
const initialProperties = new Map(
  [...initialEntries].map(([kind, entries]) => [kind, Object.freeze(Object.fromEntries(entries))]),
);

const initialField = initialProperties.get("field") ?? {};

export function defaults(kind: ComponentKind, name: string): Record<string, PropertyValue> {
  const known: PropertyValue = Object.freeze({
    state: "known",
    origin: "builtin",
    value: Object.freeze({ kind: "string", value: name }),
  });
  if (kind === "field") return new FieldProperties(initialField, known);
  const props: Record<string, PropertyValue> = { ...initialProperties.get(kind), name: known };
  Object.setPrototypeOf(props, null);
  return props;
}
export function setProperty(d: Draft, name: string, value: PropertyValue) {
  const old = d.properties[name];
  const initial = !old || old === unset || (old.state === "known" && old.origin === "builtin");
  if (initial) d.assigned.push(name);
  if (value.state === "known") freezeNew(value.value);
  d.properties[name] = Object.freeze(value);
}
const NONSTICKY = "nonsticky";
/** The other properties of each exclusive group. */
const rivals = new Map<string, readonly string[]>();
for (const [name, { group }] of Object.entries(builtinProperties))
  if (group && group !== "donttest dontcompare")
    rivals.set(
      name,
      group.split(" ").filter((other) => other !== name),
    );
const stickiness = ["sticky", "stickybit", NONSTICKY];
for (const name of stickiness)
  rivals.set(
    name,
    stickiness.filter((other) => other !== name),
  );
/**
 * Replaces the rivals of a property that another body set, or the same body in another way. Bodies
 * take effect from the outside in for defaults, and then from the inside out.
 */
function replaceRivals(d: Draft, name: string, setter: Setter) {
  const others = rivals.get(name);
  if (!others) return;
  const setters = (d.setters ??= new Map<string, Setter>());
  for (const rival of others) {
    const other = setters.get(rival);
    if (!other || (other.body === setter.body && other.origin === setter.origin)) continue;
    setters.delete(rival);
    if (rival === NONSTICKY) {
      d.nonsticky = false;
      continue;
    }
    d.properties[rival] = initialProperties.get(d.kind)?.[rival] ?? unset;
    d.assigned = d.assigned.filter((assigned) => assigned !== rival);
  }
  setters.set(name, setter);
}
function setAssigned(
  d: Draft,
  name: string,
  value: PropertyValue & { state: "known" },
  body: Scope,
) {
  replaceRivals(d, name, { origin: value.origin, body });
  setProperty(d, name, value);
}
export const derivedTrue: PropertyValue = deepFreeze({
  state: "known",
  origin: "derived",
  value: { kind: "boolean", value: true },
});
const allows = (components: readonly string[], kind: ComponentKind) =>
  components.includes("all") || components.includes(kind);
interface Assignment {
  property: string;
  range: SourceRange;
  expression?: ExpressionSyntax;
  modifier?: AssignmentNode["modifier"];
}
const yes: RdlValue = Object.freeze({ kind: "boolean", value: true });
const no: RdlValue = Object.freeze({ kind: "boolean", value: false });
/** The value of an expression that is the same in every scope and has the right type. */
function constantValue(run: Session, type: string, ast: ExpressionNode): RdlValue | undefined {
  if (ast.kind === "identifier") {
    if (ast.escaped || run.input.limits?.bitWidth !== undefined) return;
    const v = reservedEnumValue(ast.name);
    return v?.enumName === type ? v : undefined;
  }
  if (ast.kind === "number" && (type === "longint unsigned" || type.startsWith("bit|")))
    return smallDecimal(ast.raw, run.input.limits);
  if (ast.kind === "boolean" && type.startsWith("boolean")) return ast.raw === "true" ? yes : no;
  if (ast.kind === "string" && type === "string") return evaluate(run, run.root, ast);
}
/** Returns false, without any effect, if the assignment needs its scope or has an error. */
function assignConstant(
  run: Session,
  d: Draft,
  s: Scope,
  node: Assignment,
  origin: PropertyOrigin,
) {
  const { property, expression } = node,
    rule = builtinProperties[property],
    ast = expression?.ast;
  if (!rule || node.modifier || !d.properties[property] || (expression && !ast)) return false;
  let known = run.constants.get(expression ?? node);
  if (!known) {
    const bare = rule.type.startsWith("boolean") ? yes : undefined;
    const v = ast ? constantValue(run, rule.type, ast) : bare;
    if (!v) return false;
    known = { state: "known", origin, value: v, provenance: run.provenance(node.range) };
    if (run.repeated.has(d.declaration)) run.constants.set(expression ?? node, known);
  }
  setAssigned(d, property, known, s);
  return true;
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
  if (!rule || !run.spend(COST.value)) return;
  if (b ? !d.properties[name] : !allows(rule.components, d.kind)) {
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
  const body = s;
  if (assignConstant(run, d, body, node, origin)) return;
  // Only a field can have a mask (table 6).
  const type = d.kind !== "field" && rule.type === "boolean|bit" ? "boolean" : rule.type;
  let v: RdlValue | undefined;
  if (node.expression) v = evaluate(run, s, node.expression.ast, true, type);
  else if (b) {
    if (b.type.includes("boolean")) v = { kind: "boolean", value: true };
    else run.report("property.value", "Property '" + name + "' requires a value.", node.range);
  } else if (udp?.default) {
    origin = "default";
    s = udp.scope;
    v = evaluate(run, s, udp.default, !!udp.range);
  }
  if (v && node.expression) v = toNumber(run, type, v, node.expression.range);
  if (v) v = convert(run, udp?.scope ?? s, type, v, node.expression?.range ?? node.range, s);
  if (node.modifier) {
    if (name !== "intr" || !enabled(v))
      run.report("interrupt.modifier", "Interrupt modifiers require intr=true.", node.range);
    else if (node.modifier === NONSTICKY) {
      replaceRivals(d, NONSTICKY, { origin, body });
      d.nonsticky = true;
    } else d.interruptType = node.modifier;
  }
  if (v)
    setAssigned(
      d,
      name,
      { state: "known", origin, value: v, provenance: run.provenance(node.range) },
      body,
    );
  else if (node.expression)
    setProperty(d, name, { state: "unavailable", reason: "Invalid property expression." });
  else setProperty(d, name, { state: "unset" });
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
  setProperty(d, name, {
    state: "known",
    origin: "assignment",
    value: integerValue(width),
    provenance: d.source,
  });
}
/** Applies the outermost defaults first. */
function inheritDefaults(run: Session, d: Draft, s?: Scope) {
  if (!s) return;
  inheritDefaults(run, d, s.parent);
  if (s.defaults.size)
    for (const entry of s.defaults.values()) assign(run, d, entry.scope, entry.node, "default");
}
/** Does the part of `bind` that needs no other instance. */
export function bindConstants(run: Session, d: Draft) {
  for (let s = d.scope.parent; s; s = s.parent) if (s.defaults.size) return;
  const { body } = d.declaration;
  for (const node of body) {
    if (node.kind === "assignment" && !node.default) {
      if (node.dynamic || !assignConstant(run, d, d.scope, node, "assignment")) return;
    }
    d.bound++;
  }
  const { syntax } = d;
  d.settled =
    syntax.kind === "instance" &&
    !syntax.reset &&
    !syntax.dimensions.length &&
    !syntax.stride &&
    !(syntax.address && (syntax.alignment || d.kind === "field")) &&
    !(d.kind === "signal" && syntax.bitRange);
}
export function bind(run: Session, d: Draft, caller: Scope) {
  inheritDefaults(run, d, d.scope.parent);
  for (const node of d.declaration.body.slice(d.bound))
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
  const dimensions: bigint[] = [];
  for (const dim of syntax.dimensions) {
    const n = numberOf(run, caller, dim);
    if (n === undefined) continue;
    if (!n) run.report("array.dimension", "Dimensions must be positive integers.", dim.range);
    else dimensions.push(n);
  }
  if (dimensions.length) d.dimensions = dimensions;
  if (countOf(d) > ADDRESS_LIMIT) {
    run.report("address.range", "The array has more than 2**64 elements.", syntax.range);
    d.dimensions = none;
  }
  if (syntax.stride && !d.dimensions.length)
    run.report("array.stride", "A stride requires an array.", syntax.range);
  if (syntax.address && syntax.alignment)
    run.report("address.conflict", "Fixed address and alignment cannot be combined.", syntax.range);
  if (d.kind === "field" || d.kind === "signal") {
    if (d.dimensions.length > 1)
      run.report("field.array", "Multiple dimensions are invalid.", syntax.range);
    if (d.dimensions[0]) setWidth(run, d, d.dimensions[0]);
    d.dimensions = none;
    if (d.kind === "field" && syntax.address)
      run.report("field.placement", "Fields cannot have addresses.", syntax.range);
    if (d.kind === "signal" && syntax.bitRange)
      run.report("signal.range", "Signals cannot have bit ranges.", syntax.range);
  }
}
