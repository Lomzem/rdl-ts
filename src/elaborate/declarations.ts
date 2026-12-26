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
  nearerAnonymous,
  parameterScope,
  type Session,
} from "./session.js";
import { pathOf, typeName } from "./parts.js";
import { checkContent } from "./nesting.js";
import { reportRivals } from "./rivals.js";
import type { Udp } from "./types.js";
import { slotOf, type Scope } from "./scope.js";
import { builtinProperties, isBuiltinPropertyType } from "./properties.js";
import { checkNames, evaluate, parseOption, enumeration, toNumber } from "./expressions.js";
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
      decl = lookup(run, p.scope, type, p.typeRange)?.node;
    if (!isBuiltinPropertyType(type) && decl?.kind !== "enum" && decl?.kind !== "struct")
      run.unknown("udp.type", "property type", type, p.range);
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
  run.each(nodes, (node) => {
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
      run.spend(s.defaults.size * COST.scope);
      if (!s.setDefault(node))
        run.report(
          "property.duplicate-default",
          "Duplicate default for '" + node.property + "'.",
          node.range,
        );
    }
    if (node.kind === "constraint")
      run.report(
        "unsupported.constraint",
        "Constraint blocks are not evaluated.",
        node.range,
        true,
      );
    if (node.kind === "unknown" || node.recovered)
      run.gap("syntax.recovery", "Uncertain source structure.", node.range);
    if (node.kind === "property") registerUdp(run, s, node);
  });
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
    const type =
      kind === "identifier" || kind === "type" ? lookup(run, s, name, ast.range) : undefined;
    return type?.node.kind === "enum" && hasUnknownParameter(type.scope);
  });
}
/** Whether the source shows that a path goes to nothing. It does not look into a type in a type. */
function isMissing(run: Session, s: Scope, target: ExpressionNode) {
  const [head = "", ...tail] = pathOf(target);
  const { instance, inline } = s.name(head) ?? {};
  if (!instance) return true;
  let type: SyntaxNode | undefined =
    inline ?? lookup(run, s, instance.typeName, instance.range)?.node;
  for (const name of tail) {
    if (type?.kind !== "component" || !run.spend(type.body.length)) return false;
    type = type.body.find(
      (n) =>
        (n.kind === "instance" && n.name === name) ||
        (n.kind === "component" && n.instances.some((i) => i.name === name)),
    );
    if (!type) return true;
  }
  return false;
}
function auditUninstantiated(
  run: Session,
  s: Scope,
  component: ComponentNode,
  node: AssignmentNode,
) {
  const rule = builtinProperties[node.property] ?? run.udps.get(node.property),
    ast = node.expression?.ast;
  if (rule && ast) checkNames(run, s, ast, rule.type === "enumtype");
  if (node.targetAst) {
    let base = node.targetAst;
    while (base.kind === "select" || base.kind === "index") base = base.base;
    if (base.kind !== "identifier") return;
    const first = s.name(base.name)?.instance;
    if (isMissing(run, s, node.targetAst))
      run.unknown("reference.missing", "dynamic target", String(node.target), node.targetRange);
    else if (first && !run.before(identifier(first), node.range))
      run.report(
        "dynamic.order",
        "Dynamic assignment precedes '" + first.name + "'.",
        node.targetRange,
      );
    return;
  }
  if (!rule) return;
  if (!node.default && !rule.components.some((c) => c === "all" || c === component.componentKind))
    run.report("property.component", "Invalid property '" + node.property + "'.", node.range);
  if (!ast || isUnknown(run, s, ast)) return;
  const v = evaluate(run, s, ast, true, rule.type);
  const known = v && toNumber(run, rule.type, v, node.range);
  if (known) convert(run, "scope" in rule ? rule.scope : s, rule.type, known, node.range, s);
}
/** Checks the names around an instance that no layout and no argument evaluates. */
function auditInstance(run: Session, s: Scope, node: InstanceNode) {
  const { dimensions, bitRange, reset, address, stride, alignment } = node;
  const expressions = [
    ...dimensions,
    ...node.arguments.map(({ value }) => value),
    bitRange?.msb,
    bitRange?.lsb,
    reset,
    address,
    stride,
    alignment,
  ];
  for (const { ast } of expressions.filter((expression) => expression !== undefined))
    if (ast) checkNames(run, s, ast, false);
}
export function audit(
  run: Session,
  s: Scope,
  nodes: readonly SyntaxNode[],
  unused?: ComponentNode,
) {
  let done: Set<StructNode> | undefined;
  const assigned = new Set<string>();
  reportRivals(run, nodes);
  run.each(nodes, (node) => {
    if (node.kind === "component") checkParameters(run, s, node);
    if (node.kind === "component" || node.kind === "instance") checkContent(run, s, node, unused);
    if (unused) for (const instance of instancesOf(node)) auditInstance(run, s, instance);
    if (node.kind === "struct") checkStruct(run, s, node, (done ??= new Set()));
    if (node.kind === "enum" && (!unused || !hasUnknownParameter(s))) enumeration(run, s, node);
    if (node.kind === "instance") {
      const decl = lookup(run, s, node.typeName, node.range);
      if (decl) run.use(node.typeName, identifier(decl.node), node.typeRange);
      if (decl?.node.kind !== "component")
        run.unknown("instance.type", "component", node.typeName, node.typeRange ?? node.range);
      else if (decl.node.anonymous || nearerAnonymous(run, s, node.typeName, node.range))
        run.warn(
          "type.tool-dependent",
          decl.node.anonymous
            ? `systemrdl-compiler refuses '${node.typeName}' as a type, because its component is anonymous.`
            : `'${node.typeName}' is the declared type. A tool can also take the nearer anonymous component of this name (5.1.1).`,
          { range: node.typeRange ?? node.range },
        );
      const target = node.alias && s.name(node.alias)?.instance;
      if (target) run.use(target.name, identifier(target), node.aliasRange);
    }
    if (node.kind !== "assignment") return;
    if (!node.default) {
      const key = (node.target ? node.target + "->" : "") + slotOf(node);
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
    if (!builtin && !udp) run.unknown("property.unknown", "property", node.property, node.range);
    if (udp?.range) run.use(node.property, udp.range, node.nameRange);
    if (unused) auditUninstantiated(run, s, unused, node);
  });
}
