import { none } from "../source/index.js";
import type { ComponentNode, InstanceNode, SyntaxNode, ExpressionSyntax } from "../syntax/index.js";
import { smallDecimal, type RdlValue } from "../values/index.js";
import { COST, lookup, type Session } from "./session.js";
import { typeName } from "./parts.js";
import { audit, register, instancesOf } from "./declarations.js";
import { defaults, bind, bindConstants, dynamic } from "./assignments.js";
import { checkNames, evaluate, parseOption, indexExpression, toNumber } from "./expressions.js";
import { builtinProperties } from "./properties.js";
import { convert } from "./structs.js";
import type { Draft } from "./types.js";
import { Scope } from "./scope.js";
import { unplaced } from "./allocation.js";
import { checkSuffix } from "./nesting.js";

/** Values can share parts, so the search in a small value can take long. */
function containsReference(run: Session, v: RdlValue): boolean {
  if (!run.spend(COST.scope)) return false;
  if (v.kind === "array") return v.elements.some((item) => containsReference(run, item));
  if (v.kind === "struct")
    return Object.values(v.fields).some((item) => containsReference(run, item));
  return v.kind === "reference";
}
function parameters(run: Session, d: Draft, caller: Scope) {
  const params = d.declaration.parameters,
    given = d.syntax.kind === "instance" ? d.syntax.arguments : none;
  const overrides =
    !d.parent && d.kind === "addrmap" ? run.input.configuration.parameters : undefined;
  if (!params.length && !given.length && !overrides) return;
  const args = new Map<string, ExpressionSyntax>();
  const names = new Set(params.map((p) => p.name));
  for (const key of Object.keys(overrides ?? {}))
    if (!names.has(key)) run.unknown("configuration.parameter", "top parameter", key);
  for (const a of given) {
    if (!names.has(a.name)) run.unknown("parameter.unknown", "parameter", a.name, a.range);
    if (args.has(a.name))
      run.report("parameter.duplicate", "Duplicate argument '" + a.name + "'.", a.range);
    args.set(a.name, a.value);
  }
  for (const p of params) {
    const arg = args.get(p.name);
    const override = overrides && Object.hasOwn(overrides, p.name) ? overrides[p.name] : undefined;
    const range = override === undefined ? (arg ?? p).range : undefined;
    const origin = arg || override !== undefined ? caller : d.scope;
    if ((arg || override !== undefined) && p.value?.ast) indexExpression(run, d.scope, p.value.ast);
    const ast = override === undefined ? (arg ?? p.value)?.ast : parseOption(run, override);
    let v = evaluate(run, origin, ast, override === undefined);
    if (v && containsReference(run, v)) {
      run.report("parameter.reference", "Parameters cannot contain component references.", range);
      v = undefined;
    }
    const known = v && toNumber(run, p.type, v, range);
    d.scope.setParameter(p.name, known && convert(run, d.scope, p.type, known, range, origin));
  }
}
const workOf = ({ parameters, body }: ComponentNode) =>
  COST.instance + parameters.length * COST.parameter + body.length * COST.statement;
function auditUnused(run: Session, s: Scope, nodes: readonly SyntaxNode[]) {
  run.each(nodes, (node) => {
    if (node.kind !== "component" || run.instantiated.has(node)) return;
    if (!run.spend(workOf(node) + node.instances.length * COST.statement, node.range)) return;
    const inner = new Scope(s);
    for (const { name } of node.parameters) inner.setParameter(name);
    register(run, inner, node.body);
    for (const { value } of node.parameters)
      if (value?.ast) checkNames(run, inner, value.ast, false);
    audit(run, inner, node.body, node);
    auditUnused(run, inner, node.body);
  });
}
function plainRange(run: Session, syntax: InstanceNode | ComponentNode) {
  const range = syntax.kind === "instance" ? syntax.bitRange : undefined;
  const msb = range?.msb.ast,
    lsb = range?.lsb.ast;
  if (msb?.kind !== "number" || lsb?.kind !== "number") return;
  const left = smallDecimal(msb.raw, run.input.limits)?.value,
    right = smallDecimal(lsb.raw, run.input.limits)?.value;
  if (left !== undefined && right !== undefined) return { left, right };
}
const workOfUse = (use: InstanceNode | ComponentNode) =>
  use.kind === "instance"
    ? use.arguments.length * COST.parameter + use.dimensions.length * COST.value
    : 0;
function instantiate(
  run: Session,
  decl: ComponentNode,
  syntax: InstanceNode | ComponentNode,
  caller: Scope,
  /** Has the names that the component sees, and its defaults (5.1.3.2). */
  outer: Scope,
): Draft | undefined {
  const { body } = decl;
  if (!run.spend(workOf(decl) + workOfUse(syntax), syntax.range, 1)) return;
  if (run.building.size >= 128) {
    run.report(
      "resource.instantiation-depth",
      "Component nesting limit exceeded.",
      syntax.range,
      true,
    );
    return;
  }
  if (run.building.has(decl)) {
    run.report("instance.cycle", "Recursive component instantiation.", syntax.range);
    return;
  }
  run.building.add(decl);
  const known = run.instantiated.size;
  if (run.instantiated.add(decl).size === known) run.repeated.add(decl);
  const parent = caller.owner,
    kind = decl.componentKind,
    name = syntax.name ?? "top";
  if (run.isShared(outer)) run.part.use(decl.range.documentId);
  const local = new Scope(outer),
    path = parent ? parent.path + "." + name : name;
  const storage = syntax.storage ?? decl.storage;
  const own = storage ? storage === "external" : undefined,
    imposed = ["reg", "regfile"].includes(kind) ? parent?.imposed : undefined;
  const inherited = !!parent && parent.external && ["reg", "mem", "regfile"].includes(parent.kind);
  const d: Draft = {
    name,
    path,
    kind,
    parent,
    part: run.part,
    scope: local,
    declaration: decl,
    syntax,
    typeName: typeName(decl),
    bound: 0,
    settled: false,
    plainRange: plainRange(run, syntax),
    present: true,
    external: imposed ?? own ?? inherited,
    imposed: kind === "regfile" ? (imposed ?? own) : undefined,
    properties: defaults(kind, name, syntax.range, decl.range),
    assigned: [],
    children: none,
    dimensions: none,
    placement: unplaced,
    accessWidth: 0n,
    address: 0n,
    size: 0n,
    occupiedSize: 0n,
    msb: 0n,
    lsb: 0n,
  };
  local.owner = d;
  if (!parent && kind === "addrmap") run.top = d;
  run.paths.add(d);
  if (syntax.kind === "instance" && syntax.alias) {
    d.alias = syntax.alias;
    d.primary = run.paths.child(parent, syntax.alias);
    if ((imposed ?? own) === undefined && d.primary) d.external = d.primary.external;
  }
  if (syntax.kind === "instance") checkSuffix(run, kind, syntax);
  parameters(run, d, caller);
  register(run, local, body);
  audit(run, local, body);
  bindConstants(run, d);
  d.children = children(run, local, body);
  auditUnused(run, local, body);
  run.building.delete(decl);
  return d;
}
/** The scope of a component in the body where it is declared. A repeated name has no entry. */
function scopeOf(s: Scope, node: ComponentNode) {
  const { type, anonymous } = s.name(typeName(node) ?? "") ?? {};
  return [type, anonymous].find((known) => known?.node === node)?.scope ?? s;
}
function children(run: Session, s: Scope, nodes: readonly SyntaxNode[]) {
  let result: Draft[] | undefined;
  run.each(nodes, (node) => {
    for (const inst of instancesOf(node)) {
      const { node: decl, scope } =
        node.kind === "component"
          ? { node, scope: scopeOf(s, node) }
          : (lookup(run, s, inst.typeName, inst.range) ?? {});
      if (decl?.kind !== "component" || !scope) continue;
      if (!s.owner && decl.componentKind !== "signal") {
        // Its component gives messages of its own only while no other instance uses it.
        run.crosses = true;
        run.report("root.instance", "Only signals may be instantiated at root scope.", inst.range);
        continue;
      }
      const d = instantiate(run, decl, inst, s, scope);
      if (d) (result ??= []).push(d);
    }
  });
  return result ?? none;
}
function properties(run: Session, d: Draft, caller: Scope) {
  run.part = d.part;
  if (!d.settled) bind(run, d, caller);
  for (const child of d.children) properties(run, child, d.scope);
  run.part = d.part;
  if (!d.settled) assignmentsIn(run, d.scope, d.declaration.body);
}
/** Runs the dynamic assignments of a body, and checks its defaults, which nothing may take. */
function assignmentsIn(run: Session, s: Scope, nodes: readonly SyntaxNode[]) {
  run.each(nodes, (node) => {
    if (node.kind !== "assignment") return;
    if (node.dynamic) dynamic(run, s, node);
    const ast = node.default ? node.expression?.ast : undefined;
    if (ast) checkNames(run, s, ast, builtinProperties[node.property]?.type === "enumtype");
  });
}
export function build(run: Session, nodes: readonly SyntaxNode[]) {
  const roots = [...children(run, run.root, nodes)];
  const top = run.input.configuration.top;
  const selected =
    top === undefined
      ? [...nodes].reverse().find((n) => n.kind === "component" && n.componentKind === "addrmap")
      : lookup(run, run.root, top)?.node;
  if (!nodes.length && !run.failed) run.report("source.empty", "The source has no statements.");
  else if (!selected) {
    if (top !== undefined && run.root.name(top)?.instance)
      run.report("configuration.top-kind", "The top must be an address map.");
    else if (top !== undefined) run.unknown("top.unknown", "top", top);
    else if (!roots.length && !run.failed)
      run.report("top.missing", "No address map is available.");
  } else if (selected.kind !== "component" || selected.componentKind !== "addrmap")
    run.report("configuration.top-kind", "The top must be an address map.", selected.range);
  else {
    if (roots.some((d) => d.name === (selected.name ?? "top"))) run.paths.markAmbiguous();
    const d = instantiate(run, selected, selected, run.root, scopeOf(run.root, selected));
    if (d) roots.push(d);
  }
  auditUnused(run, run.root, nodes);
  for (const d of roots) properties(run, d, run.root);
  assignmentsIn(run, run.root, nodes);
  return { roots, selected };
}
