import type {
  SyntaxNode,
  AssignmentNode,
  ComponentNode,
  InstanceNode,
  PropertyDeclarationNode,
  StructNode,
} from "../syntax/index.js";
import { collectExpressionReferences } from "../values/index.js";
import { componentKinds, identifier, lookup, typeName, type Session } from "./session.js";
import type { Udp } from "./types.js";
import type { Scope } from "./scope.js";
import { builtinProperties } from "./properties.js";
import { evaluate, parseOption, enumeration } from "./expressions.js";
import { checkStruct, checkType, convert } from "./structs.js";

function addUdp(run: Session, udp: Udp) {
  if (run.udps.has(udp.name) || builtinProperties[udp.name])
    run.report("udp.duplicate", "Duplicate property '" + udp.name + "'.", udp.range);
  else run.udps.set(udp.name, udp);
}
function registerUdp(run: Session, s: Scope, node: PropertyDeclarationNode) {
  if (s.owner || s.parent)
    return run.report("udp.scope", "Properties must be declared at root scope.", node.range);
  const names = new Set<string>();
  for (const a of node.attributes) {
    if (
      names.has(a.property) ||
      !["component", "type", "default", "constraint"].includes(a.property)
    )
      run.report("udp.attribute", "Duplicate or unknown attribute '" + a.property + "'.", a.range);
    names.add(a.property);
  }
  if (!node.propertyType || !node.components.length)
    run.report("udp.required", "A property requires a type and components.", node.range);
  for (const c of node.components)
    if (!componentKinds.has(c) && c !== "all" && c !== "constraint")
      run.report("udp.component", "Invalid component '" + c + "'.", node.range);
  addUdp(run, {
    typeRange: node.typeRange,
    name: node.name,
    type: node.propertyType,
    components: node.components,
    default: node.defaultExpression?.ast,
    constraint: node.constraint,
    range: identifier(node),
    scope: s,
  });
}
export function externalProperties(run: Session) {
  for (const p of run.input.externalProperties ?? [])
    addUdp(run, {
      ...p,
      default: p.default === undefined ? undefined : parseOption(run, p.default),
      scope: run.root,
    });
}
export function validateUdps(run: Session) {
  for (const p of run.udps.values()) {
    const type = p.type.replace(/\[\]$/u, ""),
      decl = lookup(p.scope, type)?.node;
    if (
      (!componentKinds.has(type) || type === "signal") &&
      ![
        "number",
        "bit",
        "bit unsigned",
        "longint",
        "longint unsigned",
        "string",
        "boolean",
        "ref",
      ].includes(type) &&
      decl?.kind !== "enum" &&
      decl?.kind !== "struct"
    )
      run.report("udp.type", "Unknown property type '" + type + "'.", p.range);
    if (decl && p.typeRange) run.use(type, identifier(decl), p.typeRange);
    if (p.constraint && (p.constraint !== "componentwidth" || !["number", "bit"].includes(p.type)))
      run.report("udp.constraint", "componentwidth requires a scalar bit property.", p.range);
    const v = evaluate(run, p.scope, p.default, !!p.range);
    if (v) convert(run, p.scope, p.type, v, p.range);
  }
}
function addInstance(run: Session, s: Scope, node: InstanceNode) {
  if (s.declareInstance(node)) run.declare(node.name);
  else {
    run.paths.markAmbiguous();
    run.report("name.duplicate", "Duplicate instance '" + node.name + "'.", identifier(node));
  }
}
export function register(run: Session, s: Scope, nodes: readonly SyntaxNode[]) {
  for (const node of nodes) {
    if (node.kind === "component" || node.kind === "struct" || node.kind === "enum") {
      const name = node.kind === "component" ? typeName(node) : node.name;
      const anonymous = node.kind === "component" && node.anonymous;
      if (name && s.declareType(name, node, anonymous)) run.declare(name);
      else if (name)
        run.report("name.duplicate", "Duplicate declaration '" + name + "'.", identifier(node));
    }
    if (node.kind === "component") for (const inst of node.instances) addInstance(run, s, inst);
    if (node.kind === "instance") addInstance(run, s, node);
    if (node.kind === "assignment" && node.default) {
      if (s.defaults.has(node.property))
        run.report(
          "property.duplicate-default",
          "Duplicate default for '" + node.property + "'.",
          node.range,
        );
      s.setDefault(node);
    }
    if (node.kind === "constraint")
      run.report(
        "unsupported.constraint",
        "Constraint blocks are not evaluated.",
        node.range,
        true,
      );
    if (node.kind === "unknown" || node.recovered)
      run.gaps.push({
        code: "syntax.recovery",
        message: "Uncertain source structure.",
        range: run.provenance(node.range).range,
      });
    if (node.kind === "property") registerUdp(run, s, node);
  }
}
function checkParameters(run: Session, s: Scope, node: ComponentNode) {
  if (!node.parameters.length) return;
  const names = new Set<string>();
  const instances = new Set(node.body.flatMap((item) => instancesOf(item)).map((i) => i.name));
  for (const p of node.parameters) {
    checkType(run, s, p.type, p.typeRange ?? p.range, true);
    if (names.has(p.name))
      run.report("parameter.duplicate", "Duplicate parameter '" + p.name + "'.", p.range);
    if (instances.has(p.name))
      run.report(
        "parameter.collision",
        "Parameter conflicts with instance '" + p.name + "'.",
        p.range,
      );
    names.add(p.name);
  }
}
export function instancesOf(node: SyntaxNode): readonly InstanceNode[] {
  if (node.kind === "instance") return [node];
  return node.kind === "component" ? node.instances : [];
}
function auditUninstantiated(
  run: Session,
  s: Scope,
  component: ComponentNode,
  node: AssignmentNode,
) {
  if (node.targetAst) {
    let base = node.targetAst;
    while (base.kind === "select" || base.kind === "index") base = base.base;
    const first = base.kind === "identifier" && s.name(base.name)?.instance;
    if (first && !run.before(identifier(first), node.range))
      run.report(
        "dynamic.order",
        "Dynamic assignment precedes '" + first.name + "'.",
        node.targetRange,
      );
    return;
  }
  const udp = run.udps.get(node.property);
  const rule = builtinProperties[node.property] ?? udp;
  if (!rule) return;
  if (!node.default && !rule.components.some((c) => c === "all" || c === component.componentKind))
    run.report("property.component", "Invalid property '" + node.property + "'.", node.range);
  const ast = node.expression?.ast;
  if (!ast) return;
  const parameters = new Set(component.parameters.map((p) => p.name));
  if (
    parameters.size &&
    collectExpressionReferences(ast).some((r) => r.kind === "identifier" && parameters.has(r.name))
  )
    return;
  const v = evaluate(run, s, ast, true, rule.type);
  if (v) convert(run, udp?.scope ?? s, rule.type, v, node.range, s);
}
const noNodes: ReadonlySet<SyntaxNode> = new Set();
function repeatedAssignments(nodes: readonly SyntaxNode[]): ReadonlySet<SyntaxNode> {
  let repeated: Set<SyntaxNode> | undefined;
  const pairwise = nodes.length <= 16;
  const seen = pairwise ? undefined : new Set<string>();
  for (const node of nodes) {
    if (node.kind !== "assignment" || node.default) continue;
    const key = seen && (node.target ?? "") + "->" + node.property;
    if (seen && key ? seen.has(key) : followsSame(nodes, node)) (repeated ??= new Set()).add(node);
    if (key) seen?.add(key);
  }
  return repeated ?? noNodes;
}
function followsSame(nodes: readonly SyntaxNode[], node: AssignmentNode) {
  for (const other of nodes) {
    if (other === node) return false;
    if (other.kind !== "assignment" || other.default || other.property !== node.property) continue;
    if ((other.target ?? "") === (node.target ?? "")) return true;
  }
}
export function audit(
  run: Session,
  s: Scope,
  nodes: readonly SyntaxNode[],
  unused?: ComponentNode,
) {
  let done: Set<StructNode> | undefined;
  const repeated = repeatedAssignments(nodes);
  for (const node of nodes) {
    if (node.kind === "component") checkParameters(run, s, node);
    if (node.kind === "struct") checkStruct(run, s, node, (done ??= new Set()));
    if (node.kind === "enum" && (!unused || !unused.parameters.length)) enumeration(run, s, node);
    if (node.kind === "instance") {
      const decl = lookup(s, node.typeName);
      if (decl) run.use(node.typeName, identifier(decl.node), node.typeRange);
      if (decl?.node.kind !== "component")
        run.report(
          "instance.type",
          "Unknown component '" + node.typeName + "'.",
          node.typeRange ?? node.range,
        );
      const target = node.alias && s.name(node.alias)?.instance;
      if (target) run.use(target.name, identifier(target), node.aliasRange);
    }
    if (node.kind !== "assignment") continue;
    if (repeated.has(node))
      run.report(
        "property.duplicate",
        "Duplicate assignment to '" + node.property + "'.",
        node.range,
      );
    const builtin = builtinProperties[node.property],
      udp = run.udps.get(node.property);
    if (!builtin && !udp)
      run.report("property.unknown", "Unknown property '" + node.property + "'.", node.range);
    if (udp?.range) run.use(node.property, udp.range, node.nameRange);
    if (unused) auditUninstantiated(run, s, unused, node);
  }
}
