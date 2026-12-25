import type {
  SyntaxNode,
  AssignmentNode,
  ComponentNode,
  ExpressionNode,
  InstanceNode,
  PropertyDeclarationNode,
  StructNode,
} from "../syntax/index.js";
import { collectExpressionReferences } from "../values/index.js";
import {
  componentKinds,
  COST,
  hasUnknownParameter,
  identifier,
  lookup,
  parameterScope,
  typeName,
  type Session,
} from "./session.js";
import { reportRivals, rivalName, rivalsOf } from "./rivals.js";
import type { Udp } from "./types.js";
import type { Scope } from "./scope.js";
import { builtinProperties, isBuiltinPropertyType } from "./properties.js";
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
  const components = [...componentKinds, "all"].filter((kind) => node.components.includes(kind));
  addUdp(run, {
    typeRange: node.typeRange,
    name: node.name,
    type: node.propertyType,
    components,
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
    if (!isBuiltinPropertyType(type) && decl?.kind !== "enum" && decl?.kind !== "struct")
      run.report("udp.type", "Unknown property type '" + type + "'.", p.range);
    if (decl && p.typeRange) run.use(type, identifier(decl), p.typeRange);
    if (p.constraint && (p.constraint !== "componentwidth" || !["number", "bit"].includes(p.type)))
      run.report("udp.constraint", "componentwidth requires a scalar bit property.", p.range);
    const v = evaluate(run, p.scope, p.default, !!p.range);
    if (v) convert(run, p.scope, p.type, v, p.range);
  }
}
function addInstance(run: Session, s: Scope, node: InstanceNode, inline?: ComponentNode) {
  if (s.declareInstance(node, inline)) return;
  run.paths.markAmbiguous();
  run.report("name.duplicate", "Duplicate instance '" + node.name + "'.", identifier(node));
}
export function register(run: Session, s: Scope, nodes: readonly SyntaxNode[]) {
  for (const node of nodes) {
    if (node.kind === "component" || node.kind === "struct" || node.kind === "enum") {
      const name = node.kind === "component" ? typeName(node) : node.name;
      const anonymous = node.kind === "component" && node.anonymous;
      if (name && !s.declareType(name, node, anonymous))
        run.report("name.duplicate", "Duplicate declaration '" + name + "'.", identifier(node));
    }
    if (node.kind === "component")
      for (const inst of node.instances) addInstance(run, s, inst, node);
    if (node.kind === "instance") addInstance(run, s, node);
    if (node.kind === "assignment" && node.default) {
      if (s.defaults.has(node.property))
        run.report(
          "property.duplicate-default",
          "Duplicate default for '" + node.property + "'.",
          node.range,
        );
      run.spend(s.defaults.size * COST.scope);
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
/** Whether an expression needs a parameter that has no value without an instance. */
function isUnknown(run: Session, s: Scope, ast: ExpressionNode) {
  const length = ast.range.end - ast.range.start;
  if (!run.spend((length * COST.step) / 4)) return true;
  return collectExpressionReferences(ast).some(({ kind, name }) => {
    if (!run.spend(s.depth * COST.scope)) return true;
    if (kind === "identifier") {
      const scope = parameterScope(run, s, name, ast.range);
      if (scope) return scope.parameters.get(name) === undefined;
    }
    const type = kind === "identifier" || kind === "type" ? lookup(s, name) : undefined;
    return type?.node.kind === "enum" && hasUnknownParameter(type.scope);
  });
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
  if (!ast || isUnknown(run, s, ast)) return;
  const v = evaluate(run, s, ast, true, rule.type);
  if (v) convert(run, udp?.scope ?? s, rule.type, v, node.range, s);
}
export function audit(
  run: Session,
  s: Scope,
  nodes: readonly SyntaxNode[],
  unused?: ComponentNode,
) {
  let done: Set<StructNode> | undefined;
  const assigned = new Set<string>(),
    exclusive = new Set<string>();
  for (const node of nodes) {
    if (node.kind === "component") checkParameters(run, s, node);
    if (node.kind === "struct") checkStruct(run, s, node, (done ??= new Set()));
    if (node.kind === "enum" && (!unused || !hasUnknownParameter(s))) enumeration(run, s, node);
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
    if (!node.default) {
      const { modifier, property } = node;
      // An interrupt can have an edge and `nonsticky`, but one assignment takes only one of them.
      const part = modifier && (modifier === "nonsticky" ? " nonsticky" : " edge");
      const key = (node.target ? node.target + "->" : "") + property + (part ?? "");
      if (assigned.has(key))
        run.report(
          "property.duplicate",
          "Duplicate assignment to '" + node.property + "'.",
          node.range,
        );
      assigned.add(key);
    }
    const builtin = builtinProperties[node.property],
      udp = run.udps.get(node.property);
    if (!builtin && !udp)
      run.report("property.unknown", "Unknown property '" + node.property + "'.", node.range);
    if (udp?.range) run.use(node.property, udp.range, node.nameRange);
    if (!unused) continue;
    auditUninstantiated(run, s, unused, node);
    if (node.default) continue;
    const place = node.target ? node.target + "->" : "",
      own = rivalName(node);
    const rival = rivalsOf(own)?.find((name) => exclusive.has(place + name));
    if (rival) reportRivals(run, own, rival, node.range);
    exclusive.add(place + own);
  }
}
