import { freezeNew, named, type SourceRange } from "../source/index.js";
import {
  parseExpression,
  type ExpressionNode,
  type EnumNode,
  type ExpressionSyntax,
} from "../syntax/index.js";
import {
  collectExpressionReferences,
  evaluateExpression,
  integerValue,
  isReservedEnumType,
  smallDecimal,
  reservedEnumValue,
  type RdlValue,
  type EnumMemberValue,
} from "../values/index.js";
import {
  COST,
  lookup,
  identifier,
  parameterScope,
  pathTo,
  placeOf,
  type Session,
} from "./session.js";
import type { Draft } from "./types.js";
import { isReferenceable } from "./references.js";
import { convert, literal, members } from "./structs.js";
import type { EnumDefinition } from "../map/index.js";
import type { Scope } from "./scope.js";
import { ADDRESS_LIMIT } from "./allocation.js";
import { builtinProperties } from "./properties.js";

export function parseOption(run: Session, text: string) {
  const parsed = parseExpression(text, run.input.limits);
  if (parsed.ok) return parsed.value;
  run.report(parsed.error.code, parsed.error.message);
}
function enumProperties(run: Session, s: Scope, node: EnumNode) {
  for (const m of node.members) {
    const seen = new Set<string>();
    for (const p of m.properties) {
      if (p.kind !== "assignment" || !["desc", "name"].includes(p.property)) {
        run.report("property.component", "Invalid enumerator property.", p.range);
        continue;
      }
      if (seen.has(p.property))
        run.report("property.duplicate", "Duplicate enumerator property.", p.range);
      seen.add(p.property);
      const v = evaluate(run, s, p.expression?.ast);
      if (v) convert(run, s, "string", v, p.range);
      else if (!p.expression) run.report("property.value", "Expected a string.", p.range);
    }
  }
}
export function enumeration(run: Session, s: Scope, node: EnumNode) {
  const cached = s.enums.get(node.name);
  return cached ?? run.within(s, node, () => enumerate(run, s, node));
}
function enumerate(run: Session, s: Scope, node: EnumNode) {
  if (run.evaluating.has(node) || run.evaluating.size >= 128) {
    run.report("expression.cycle", "Circular or deeply nested enumeration.", node.range);
    return;
  }
  const properties = node.members.reduce((sum, m) => sum + m.properties.length, 0);
  if (!run.spend((node.members.length + properties) * COST.value, node.range)) return;
  run.evaluating.add(node);
  let next = 0n;
  const items: EnumMemberValue[] = [],
    names = new Set<string>(),
    seen = new Set<bigint>();
  for (const m of node.members) {
    if (names.has(m.name))
      run.report("enum.duplicate-name", "Duplicate enumerator '" + m.name + "'.", m.range);
    names.add(m.name);
    const v = m.value ? numberValue(run, s, m.value) : integerValue(next);
    if (v?.kind !== "integer") {
      if (v) run.report("enum.type", "Expected an integer.", m.range);
      continue;
    }
    if (seen.has(v.value))
      run.report("enum.duplicate-value", "Enumeration values must be unique.", m.range);
    seen.add(v.value);
    next = v.value + 1n;
    items.push({
      name: m.name,
      value: v.value,
      width: v.width,
      ...(v.sized && { sized: true }),
    });
  }
  const result = { name: node.name, members: items };
  s.setEnum(result);
  if (run.isShared(s)) (run.part.enums ??= []).push(result);
  enumProperties(run, s, node);
  run.evaluating.delete(node);
  return result;
}
const enumTypes = new WeakMap<EnumDefinition, RdlValue>();
/** Gives one value for each definition, because the comparison of two long lists takes long. */
function enumType(definition: EnumDefinition) {
  let known = enumTypes.get(definition);
  if (!known) {
    const { name, members: list } = definition;
    known = freezeNew<RdlValue>({ kind: "enumType", name, members: list });
    enumTypes.set(definition, known);
  }
  return known;
}
function resolve(
  run: Session,
  s: Scope,
  name: string,
  typeOnly: boolean,
  use?: SourceRange,
): RdlValue | undefined {
  if (!typeOnly) {
    const place = placeOf(run, s, name, use);
    if (place) return { kind: "reference", path: pathTo(run, place.outer, name) };
  }
  const found = lookup(run, s, name, use, typeOnly);
  if (found?.node.kind === "enum") {
    const def = enumeration(run, found.scope, found.node);
    if (def) return enumType(def);
  }
}
export function evaluate(
  run: Session,
  s: Scope,
  ast?: ExpressionNode,
  physical = true,
  expected?: string,
) {
  if (!ast || run.exhausted) return;
  const decimal = ast.kind === "number" ? smallDecimal(ast.raw, run.input.limits) : undefined;
  if (decimal) return decimal;
  if (ast.kind === "number" || ast.kind === "boolean" || ast.kind === "string") {
    if (ast.kind !== "boolean" && !run.spend(ast.raw.length * COST.character)) return;
    const constant = evaluateExpression(ast, run.input);
    if (constant.ok) return constant.value;
  }
  return evaluateInScope(run, s, ast, physical, expected);
}
/** Apart from `evaluate`, because its closures cost more than most constants. */
function evaluateInScope(
  run: Session,
  s: Scope,
  ast: ExpressionNode,
  physical: boolean,
  expected?: string,
) {
  const use = physical ? ast.range : undefined;
  const typeOnly = expected === "enumtype" && ast.kind === "identifier";
  if (physical) indexExpression(run, s, ast, 0, typeOnly);
  let runtime = false,
    unset: string | undefined,
    unresolved: string | undefined;
  const result = evaluateExpression(ast, {
    limits: run.input.limits,
    spend: (steps, bits) => run.spend(steps * COST.step + bits * COST.character),
    resolve: (name, qualifier = false) => {
      if (!run.spend(s.depth * COST.scope)) return;
      const owner = qualifier || typeOnly ? undefined : parameterScope(run, s, name, ast.range);
      const v = owner
        ? owner.parameters.get(name)
        : resolve(run, s, name, qualifier || typeOnly, use);
      if (owner && !v) unset = name;
      // The evaluation asks again for a name with its selection.
      if (!v) unresolved ??= name;
      runtime ||= v?.kind === "reference";
      return v;
    },
    struct: (name, fields) => literal(run, s, name, fields, use),
    readsNumber: (v) => void toNumber(run, "longint", v, physical ? ast.range : undefined),
    hasMember: (name, key) => members(run, s, name, use).has(key),
  });
  if (result.ok) return result.value;
  const { message, range } = result.error;
  if (unset !== undefined) {
    run.report("parameter.value", `Parameter '${unset}' has no value.`, range);
    return;
  }
  if (unresolved !== undefined && result.error.code === "expression.name") {
    run.unknown(result.error.code, "identifier", unresolved, physical ? range : undefined);
    return;
  }
  const code =
    runtime && result.error.code === "expression.type"
      ? "expression.nonconstant"
      : result.error.code;
  const runtimeReference = code === "expression.nonconstant";
  run.report(
    runtimeReference ? "unsupported.runtime-reference" : code,
    message,
    physical ? range : undefined,
    runtimeReference || code === "expression.resource",
  );
}
/** Replaces an enumerator by its number if the type needs a number. */
export function toNumber(run: Session, type: string, v: RdlValue, range?: SourceRange) {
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
function numberValue(run: Session, s: Scope, e?: ExpressionSyntax) {
  const v = evaluate(run, s, e?.ast);
  return v && toNumber(run, "longint", v, e?.range);
}
export function numberOf(run: Session, s: Scope, e?: ExpressionSyntax) {
  const v = numberValue(run, s, e);
  if (v?.kind === "integer") {
    if (v.value < ADDRESS_LIMIT) return v.value;
    run.report("layout.range", "Expected a number of at most 64 bits.", e?.range);
    return;
  }
  if (v) run.report("layout.integer", "Expected an integer.", e?.range);
}
interface Selection {
  /** Has no draft if no instance exists yet. */
  instance?: { readonly draft?: Draft };
  type?: string;
}
function indexName(
  run: Session,
  s: Scope,
  name: string,
  range: SourceRange,
  typeOnly = false,
): Selection {
  if (!run.spend(s.depth * COST.scope)) return {};
  if (!typeOnly) {
    const scope = parameterScope(run, s, name, range);
    // A component without an instance knows only the names of its parameters.
    if (scope && !scope.owner) return {};
    const { owner } = scope ?? s;
    const p = owner && named(owner.declaration.parameters, name);
    if (p) {
      run.use(name, p.nameRange ?? p.range, range);
      return { type: p.type.replace(/\[\]$/u, "") };
    }
    const place = placeOf(run, s, name, range);
    if (place) {
      const draft = place.isUnused ? undefined : run.paths.child(place.outer, name);
      run.use(name, identifier(draft?.syntax ?? place.node), range);
      return { instance: { draft } };
    }
  }
  const found = lookup(run, s, name, range, typeOnly);
  if (found) run.use(name, identifier(found.node), range);
  return { type: name };
}
export function indexExpression(
  run: Session,
  s: Scope,
  ast: ExpressionNode,
  depth = 0,
  typeOnly = false,
): Selection {
  if (depth > 256 || !run.spend(COST.step)) return {};
  const visit = (child: ExpressionNode) => indexExpression(run, s, child, depth + 1);
  switch (ast.kind) {
    case "identifier":
      if (!ast.escaped && !typeOnly && reservedEnumValue(ast.name)) return {};
      return indexName(run, s, ast.name, ast.range, typeOnly);
    case "parenthesized":
      return indexExpression(run, s, ast.expression, depth + 1, typeOnly);
    case "select": {
      const base = indexExpression(run, s, ast.base, depth + 1, ast.operator === "::");
      if (ast.operator === "->") {
        const udp = run.udps.get(ast.name);
        if (udp?.range) run.use(ast.name, udp.range, ast.nameRange);
        break;
      }
      if (base.instance) {
        const outer = base.instance.draft;
        const draft = outer && run.paths.child(outer, ast.name);
        if (draft) run.reference(ast.name, identifier(draft.syntax), ast.nameRange);
        return { instance: { draft } };
      }
      const type = base.type ?? "",
        node = lookup(run, s, type, ast.range, ast.operator === "::")?.node;
      const m =
        node?.kind === "enum"
          ? named(node.members, ast.name)
          : members(run, s, type, ast.range).get(ast.name);
      if (m) run.reference(ast.name, identifier(m), ast.nameRange);
      if (m?.kind === "structMember") return { type: m.memberType };
      break;
    }
    case "struct": {
      indexName(run, s, ast.typeName, ast.typeRange, true);
      const fields = members(run, s, ast.typeName, ast.typeRange);
      for (const entry of ast.entries) {
        const m = fields.get(entry.name);
        if (m) run.reference(m.name, identifier(m), entry.range);
        visit(entry.value);
      }
      return { type: ast.typeName };
    }
    case "index":
      visit(ast.index);
      if (ast.endIndex) visit(ast.endIndex);
      return visit(ast.base);
    case "array":
    case "concat":
      ast.elements.forEach(visit);
      break;
    case "binary":
      visit(ast.left);
      visit(ast.right);
      break;
    case "cast":
      visit(ast.target);
      visit(ast.operand);
      break;
    case "conditional":
      visit(ast.condition);
      visit(ast.consequent);
      visit(ast.alternate);
      break;
    case "unary":
      visit(ast.operand);
      break;
    case "replication":
      visit(ast.count);
      visit(ast.value);
      break;
    case "boolean":
    case "string":
    case "number":
      break;
  }
  return {};
}
/** Reports each name without a meaning in an expression whose value nothing may need. */
export function checkNames(run: Session, s: Scope, ast: ExpressionNode, typeOnly: boolean) {
  indexExpression(run, s, ast, 0, typeOnly);
  for (const reference of collectExpressionReferences(ast)) {
    if (!run.spend(s.depth * COST.scope)) return;
    const { kind, name, range, of } = reference;
    if (kind === "property") {
      if (isReferenceable(run, name)) continue;
      if (builtinProperties[name])
        run.report("reference.property", `No referenceable property '${name}'.`, range);
      else run.unknown("property.unknown", "property", name, range);
      continue;
    }
    if (kind === "member") {
      const node = of && lookup(run, s, of.name, of.range, true)?.node;
      if (node?.kind === "enum" && !named(node.members, name))
        run.report("expression.name", `Unknown selection '${name}'.`, of?.range);
      continue;
    }
    const isType = typeOnly || kind !== "identifier";
    if (!isType && (parameterScope(run, s, name, range) ?? placeOf(run, s, name))) continue;
    const node = lookup(run, s, name, range, isType)?.node;
    if (node?.kind !== (kind === "struct" ? "struct" : "enum"))
      run.unknown("expression.name", "identifier", name, range);
  }
}
