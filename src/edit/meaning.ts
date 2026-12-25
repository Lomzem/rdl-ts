import { pathAt, tokenizeExpression, type SyntaxNode } from "../syntax/index.js";
import type { SourceDocument } from "../project/index.js";
import type { SourceRange } from "../source/index.js";
import type { Certainty, Scopes } from "./scopes.js";

/** What the syntax around a name says about it. */
type Role =
  /** The name in a declaration, or the name of an argument. */
  | { readonly kind: "own" }
  | { readonly kind: "property" }
  | { readonly kind: "type" }
  | { readonly kind: "value" }
  /** The key of a value in a struct literal. */
  | { readonly kind: "key" }
  /** A name after `::`. */
  | { readonly kind: "member"; readonly type: string }
  /** An instance with the names before it, which it needs as a target or in a longer path. */
  | { readonly kind: "path"; readonly names: readonly string[] };
const own: Role = { kind: "own" },
  property: Role = { kind: "property" },
  type: Role = { kind: "type" },
  value: Role = { kind: "value" };
const contains = (range: SourceRange | undefined, { start }: SourceRange) =>
  range !== undefined && range.start <= start && start < range.end;
const unescaped = (image: string) => image.replace(/^\\/u, "");

type Tokens = ReturnType<typeof tokenizeExpression>;
/** The names of a path up to a token. Undefined for a path that is not only names and indices. */
function pathUpTo(tokens: Tokens, last: number) {
  const names: string[] = [];
  for (let i = last; ; i -= 2) {
    for (let depth = 0; tokens[i]?.text === "]" || depth > 0; i--) {
      if (tokens[i]?.text === "]") depth++;
      if (tokens[i]?.text === "[") depth--;
      if (i < 0) return;
    }
    const image = unescaped(tokens[i]?.text ?? "");
    if (!/^\w+$/u.test(image)) return;
    names.unshift(image);
    if (tokens[i - 1]?.text !== ".") return names;
  }
}
function roleInExpression(tokens: Tokens, index: number): Role | undefined {
  const before = tokens[index - 1]?.text ?? "",
    after = tokens[index + 1]?.text ?? "";
  if (before === "->") return property;
  if (before === "::") return { kind: "member", type: unescaped(tokens[index - 2]?.text ?? "") };
  if (after === "::" || after === "'") return type;
  if (after === ":" && (before === "{" || before === ",")) return { kind: "key" };
  if (before !== "." && !/^(?:\.|->|\[)$/.test(after)) return value;
  const names = pathUpTo(tokens, index);
  return names && { kind: "path", names };
}
/** Undefined if only the preprocessor or the elaboration can tell what the name is. */
function roleOf(doc: SourceDocument, range: SourceRange): Role | undefined {
  const path = pathAt(doc, range.start),
    node = path.at(-1),
    parent = path.at(-2);
  if (!node || node.recovered || node.kind === "unknown" || node.kind === "constraint") return;
  if (node.nameRange?.start === range.start) return node.kind === "assignment" ? property : own;
  if ("typeRange" in node && contains(node.typeRange, range)) return type;
  if (parent?.kind === "property" && node.kind === "assignment" && node.property === "type")
    return type;
  if (node.kind === "struct") return contains(node.baseRange, range) ? type : undefined;
  if (node.kind === "component") {
    const parameter = node.parameters.find((p) => contains(p.range, range));
    if (!parameter) return;
    if (parameter.nameRange?.start === range.start) return own;
    if (contains(parameter.typeRange, range)) return type;
  }
  if (node.kind === "instance") {
    const argument = node.arguments.find((a) => contains(a.range, range));
    if (argument && !contains(argument.value.range, range)) return own;
  }
  const tokens = tokenizeExpression(doc.text.slice(node.range.start, node.range.end));
  const index = tokens.findIndex(({ start }) => start === range.start - node.range.start);
  if (index < 0) return;
  // Only here does a name alone mean an enumeration before an instance.
  const isWhole = tokens[index - 1]?.text === "=" && /^;?$/.test(tokens[index + 1]?.text ?? "");
  if (isWhole && node.kind === "assignment" && node.property === "encode") return type;
  return roleInExpression(tokens, index);
}
/** Whether a name in the source means a declaration, as far as the source alone can tell. */
export function meaningOf(
  scopes: Scopes,
  doc: SourceDocument,
  range: SourceRange,
  target: SyntaxNode,
): Certainty {
  const role = roleOf(doc, range);
  if (!role) return "maybe";
  switch (target.kind) {
    case "property":
      return role.kind === "property" ? scopes.property(target) : "no";
    case "component":
      // Only the root names a component in a path, which is the top.
      if (role.kind === "path") return pathAt(doc, range.start).length < 2 ? "maybe" : "no";
      return role.kind === "type" ? scopes.type(range, target.name ?? "", target) : "no";
    case "enum": {
      if (role.kind === "type") return scopes.type(range, target.name, target);
      if (role.kind !== "value" || scopes.isHidden(range, target.name)) return "no";
      return scopes.type(range, target.name, target) === "no" ? "no" : "maybe";
    }
    case "struct":
      return role.kind === "type" ? scopes.type(range, target.name, target) : "no";
    case "enumMember":
      return role.kind === "member" ? scopes.member(range, role.type, target) : "no";
    case "structMember":
      return role.kind === "key" || role.kind === "path" ? "maybe" : "no";
    case "instance": {
      if (role.kind === "type") return scopes.anonymous(range, target);
      if (role.kind === "value") return scopes.instance(range, target);
      if (role.kind !== "path") return "no";
      if (role.names.length === 1) return scopes.instance(range, target);
      return scopes.path(range, role.names, target);
    }
    case "assignment":
    case "constraint":
    case "unknown":
      return "maybe";
  }
}
