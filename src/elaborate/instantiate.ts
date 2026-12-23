import { DEFAULT_LIMITS } from "../source/index.js";
import type { ComponentNode, InstanceNode, SyntaxNode, ExpressionSyntax } from "../syntax/index.js";
import type { RdlValue } from "../values/index.js";
import { lookup, scope, typeName, type Session } from "./session.js";
import { audit, register, instancesOf } from "./declarations.js";
import { defaults, bind, dynamic } from "./assignments.js";
import { evaluate, parseOption, indexExpression } from "./expressions.js";
import { convert } from "./structs.js";
import type { Draft, Scope } from "./types.js";

function containsReference(v: RdlValue): boolean {
  if (v.kind === "array") return v.elements.some(containsReference);
  if (v.kind === "struct") return Object.values(v.fields).some(containsReference);
  return v.kind === "reference";
}
function parameters(run: Session, d: Draft, caller: Scope) {
  const args = new Map<string, ExpressionSyntax>(),
    params = d.declaration.parameters;
  const overrides =
    !d.parent && d.kind === "addrmap" ? run.input.configuration.parameters : undefined;
  const names = new Set(params.map((p) => p.name));
  for (const key of Object.keys(overrides ?? {}))
    if (!names.has(key))
      run.report("configuration.parameter", "Unknown top parameter '" + key + "'.");
  for (const a of d.syntax.kind === "instance" ? d.syntax.arguments : []) {
    if (!names.has(a.name))
      run.report("parameter.unknown", "Unknown parameter '" + a.name + "'.", a.range);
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
    const v = evaluate(run, origin, ast, override === undefined);
    if (!v) {
      if (!ast && override === undefined)
        run.report("parameter.value", "Parameter '" + p.name + "' requires a value.", range);
      continue;
    }
    if (containsReference(v)) {
      run.report("parameter.reference", "Parameters cannot contain component references.", range);
      continue;
    }
    const converted = convert(run, d.scope, p.type, v, range, origin);
    if (converted) d.scope.parameters.set(p.name, converted);
  }
}
function auditUnused(run: Session, s: Scope, nodes: readonly SyntaxNode[]) {
  for (const node of nodes) {
    if (node.kind !== "component" || run.instantiated.has(node)) continue;
    const inner = scope(s);
    register(run, inner, node.body);
    audit(run, inner, node.body, node);
    auditUnused(run, inner, node.body);
  }
}
function instantiate(
  run: Session,
  decl: ComponentNode,
  syntax: InstanceNode | ComponentNode,
  caller: Scope,
): Draft | undefined {
  if (++run.count > (run.input.limits?.instances ?? DEFAULT_LIMITS.instances)) {
    run.report("resource.instances", "Instance analysis limit exceeded.", syntax.range, true);
    return;
  }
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
  run.instantiated.add(decl);
  const parent = caller.owner,
    kind = decl.componentKind,
    name = syntax.name ?? "top";
  const nameOfType = typeName(decl) ?? "";
  const definition =
    (decl.anonymous && caller.anonymous.get(nameOfType)) || lookup(caller, nameOfType);
  const local = scope(definition?.scope ?? caller),
    path = parent ? parent.path + "." + name : name;
  const storage = syntax.storage ?? decl.storage;
  const external = storage
    ? storage === "external"
    : !!parent && parent.external && ["reg", "mem", "regfile"].includes(parent.kind);
  const d: Draft = {
    name,
    path,
    kind,
    parent,
    scope: local,
    declaration: decl,
    syntax,
    external,
    properties: defaults(kind, name),
    children: [],
    dimensions: [],
    address: 0n,
    size: 0n,
    occupiedSize: 0n,
    msb: 0n,
    lsb: 0n,
  };
  local.owner = d;
  run.paths.set(path, d);
  if (syntax.kind === "instance" && syntax.alias) {
    d.alias = syntax.alias;
    d.primary = run.paths.get((parent ? parent.path + "." : "") + syntax.alias);
    if (!storage && d.primary) d.external = d.primary.external;
  }
  parameters(run, d, caller);
  register(run, local, decl.body);
  audit(run, local, decl.body);
  d.children = children(run, local, decl.body);
  auditUnused(run, local, decl.body);
  run.building.delete(decl);
  return d;
}
function children(run: Session, s: Scope, nodes: readonly SyntaxNode[]) {
  const result: Draft[] = [];
  for (const node of nodes) {
    for (const inst of instancesOf(node)) {
      const decl = node.kind === "component" ? node : lookup(s, inst.typeName)?.node;
      if (decl?.kind !== "component") continue;
      if (!s.owner && decl.componentKind !== "signal") {
        run.report("root.instance", "Only signals may be instantiated at root scope.", inst.range);
        continue;
      }
      const d = instantiate(run, decl, inst, s);
      if (d) result.push(d);
    }
  }
  return result;
}
function properties(run: Session, d: Draft, caller: Scope) {
  bind(run, d, caller);
  for (const child of d.children) properties(run, child, d.scope);
  for (const node of d.declaration.body)
    if (node.kind === "assignment" && node.dynamic) dynamic(run, d.scope, node);
}
export function build(run: Session, nodes: readonly SyntaxNode[]) {
  const roots = children(run, run.root, nodes);
  const top = run.input.configuration.top;
  const selected =
    top === undefined
      ? [...nodes].reverse().find((n) => n.kind === "component" && n.componentKind === "addrmap")
      : lookup(run.root, top)?.node;
  if (!selected) {
    if (top !== undefined && run.root.instances.has(top))
      run.report("configuration.top-kind", "The top must be an address map.");
    else if (top !== undefined) run.report("top.unknown", "Unknown top '" + top + "'.");
    else if (!roots.length && !run.diagnostics.some((d) => d.severity === "error"))
      run.report("top.missing", "No address map is available.");
  } else if (selected.kind !== "component" || selected.componentKind !== "addrmap")
    run.report("configuration.top-kind", "The top must be an address map.", selected.range);
  else {
    const d = instantiate(run, selected, selected, run.root);
    if (d) roots.push(d);
  }
  auditUnused(run, run.root, nodes);
  for (const d of roots) properties(run, d, run.root);
  for (const node of nodes)
    if (node.kind === "assignment" && node.dynamic) dynamic(run, run.root, node);
  return { roots, selected };
}
