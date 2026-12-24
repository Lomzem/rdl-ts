import { tokenizeExpression, type SyntaxNode } from "../syntax/index.js";
import { isBuiltinPropertyType, type ExternalProperty } from "../elaborate/index.js";
import type { SourceDocument } from "../project/index.js";
import type { Changes, Outcome } from "./changes.js";
import { declaration } from "./render.js";

function directive(node: SyntaxNode | undefined) {
  const parts = node?.kind === "unknown" && /^`(\w+)[ \t]*("[^"]*"|\S*)/.exec(node.text);
  return parts ? { name: parts[1], argument: parts[2] } : undefined;
}
const isType = (node: SyntaxNode, names: ReadonlySet<string>) =>
  (node.kind === "enum" || node.kind === "struct") && names.has(node.name);

/** Whether the node declares one of the types, itself or through the files that it includes. */
function supplies(
  changes: Changes,
  node: SyntaxNode,
  types: ReadonlySet<string>,
  seen = new Set<string>(),
): boolean {
  if (isType(node, types)) return true;
  const command = directive(node);
  if (command?.name !== "include") return false;
  const bindings = changes.configurations.flatMap((c) => c.includes ?? []);
  for (const { from, request, to } of bindings) {
    if (from !== node.documentId || `"${request}"` !== command.argument || seen.has(to)) continue;
    seen.add(to);
    const nodes = changes.documents.get(to)?.nodes ?? [];
    if (nodes.some((child) => supplies(changes, child, types, seen))) return true;
  }
  return false;
}
/** The number of open conditional blocks before each node. */
function nesting(nodes: readonly SyntaxNode[]) {
  let depth = 0;
  return nodes.map((node) => {
    const before = depth,
      name = directive(node)?.name;
    if (name === "ifdef" || name === "ifndef" || name === "if") depth++;
    else if (name === "endif") depth--;
    return before;
  });
}
function hasIncludeGuard(nodes: readonly SyntaxNode[], depths: readonly number[]) {
  const [first, second, last] = [nodes[0], nodes[1], nodes.at(-1)].map(directive);
  return (
    first?.name === "ifndef" &&
    second?.name === "define" &&
    first.argument === second.argument &&
    last?.name === "endif" &&
    depths.indexOf(0, 1) < 0
  );
}
/**
 * The first statement after every type that the property needs. A declaration before it precedes
 * all uses in this file and in its includes. A conditional block could hide the declaration, but an
 * include guard must contain it.
 */
function anchor(changes: Changes, { nodes }: SourceDocument, p: ExternalProperty) {
  const type = p.type.replace(/\[\]$/, "");
  const types = new Set([type, ...tokenizeExpression(p.default ?? "").map((t) => t.text)]);
  const own = new Set([type]);
  let generated =
    !isBuiltinPropertyType(type) &&
    ![...changes.documents.values()].some((doc) => doc.nodes.some((node) => isType(node, own)));
  const depths = nesting(nodes);
  const [base, start] = hasIncludeGuard(nodes, depths) ? [1, 2] : [0, 0];
  let found: SyntaxNode | undefined;
  for (const [i, node] of nodes.entries()) {
    if (i < start) continue;
    if (depths[i] === base) found ??= node;
    generated &&= node.kind !== "component";
    if (generated || supplies(changes, node, types)) found = undefined;
  }
  return found;
}
export function declare(changes: Changes, doc: SourceDocument, p: ExternalProperty): Outcome {
  changes.declared.push(p);
  return changes.insert(doc, [declaration(p)], undefined, anchor(changes, doc, p));
}
