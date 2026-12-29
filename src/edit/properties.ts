import { ok } from "../source/index.js";
import {
  isName,
  tokenizeExpression,
  unescapeName,
  type AssignmentNode,
  type SyntaxNode,
} from "../syntax/index.js";
import type { Instance } from "../map/index.js";
import { inputOf, type SourceDocument } from "../project/index.js";
import {
  builtinProperties,
  isDynamicallyAssignable,
  type ExternalProperty,
} from "../elaborate/index.js";
import type { EditCommand } from "./types.js";
import { use } from "./declare.js";
import { attributes } from "./render.js";
import { failure, type Changes, type Outcome } from "./changes.js";

function valueRange(doc: SourceDocument, node: AssignmentNode) {
  if (node.expression) return node.expression.range;
  const { start, end } = node.range;
  const tokens = tokenizeExpression(doc.text.slice(start, end));
  const first = tokens[2],
    last = tokens.at(-2);
  if (first && last && tokens[1]?.text === "=")
    return { ...node.range, start: start + first.start, end: start + last.end };
}
export function editDeclaration(
  changes: Changes,
  doc: SourceDocument,
  node: SyntaxNode,
  p: ExternalProperty,
): Outcome {
  if (node.kind !== "property" || node.name !== p.name)
    return failure(
      "invalid-target",
      "Select the property declaration. Use rename to change its name.",
    );
  const place = { documentId: doc.id, offset: node.range.start };
  changes.declared.set(p.name, { property: p, place });
  for (const [name, value] of Object.entries(attributes(p))) {
    const matches = node.attributes.filter((a) => a.property === name);
    const attr = matches[0];
    if (matches.length > 1 || attr?.recovered)
      return failure("ambiguous-target", "Ambiguous property attribute.");
    if (!attr && !value) continue;
    if (!attr) {
      const text = name + " = " + value + ";";
      changes.assign(node, { property: name, text, names: [], own: false });
      continue;
    }
    const range = valueRange(doc, attr);
    if (!range) return failure("uncertain-target", "Missing attribute expression.");
    if (value && doc.text.slice(range.start, range.end) === value) continue;
    const edited = value ? changes.add(range, value) : changes.removeStatement(attr.range);
    if (!edited.ok) return edited;
  }
  return ok(undefined);
}
/** A path as the source writes it, where a reserved word needs an escape to be a name (4.3). */
const escaped = (path: string) =>
  path
    .split(".")
    .map((name) => (isName(name) ? name : "\\" + name))
    .join(".");
export function assign(
  changes: Changes,
  doc: SourceDocument,
  node: SyntaxNode,
  command: Extract<
    EditCommand,
    { kind: "setProperty" | "removeProperty" | "setInstanceProperty" | "removeInstanceProperty" }
  >,
  target?: string,
): Outcome {
  if (node.kind !== "component" || !node.bodyRange)
    return failure("invalid-target", "Select a component body.");
  const { property } = command;
  const matches = changes.assignments(node, property, target);
  if (matches.length > 1) return failure("ambiguous-target", "Multiple assignments match.");
  const a = matches[0];
  if (a?.recovered) return failure("uncertain-target", "Unreliable assignment boundaries.");
  if (command.kind === "removeProperty" || command.kind === "removeInstanceProperty")
    return a
      ? changes.removeStatement(a.range)
      : failure("missing-target", "No explicit assignment here.");
  use(changes, doc.id, node.range.start, property);
  const value = command.expression;
  const suffix = value === undefined ? "" : " = " + value;
  if (!a) {
    const text = (target ? escaped(target) + "->" : "") + property + suffix + ";";
    const names = tokenizeExpression(value ?? "").map((token) => unescapeName(token.text));
    changes.assign(node, { property, text, names, own: target === undefined });
    return ok(undefined);
  }
  if (!a.expression && value === undefined) return ok(undefined);
  if (!a.nameRange) return failure("uncertain-target", "Missing property name.");
  if (!a.expression) return changes.add({ ...a.nameRange, start: a.nameRange.end }, suffix);
  if (value !== undefined) return changes.add(a.expression.range, value);
  return changes.add({ ...a.expression.range, start: a.nameRange.end }, "", "suffix");
}
function dynamic(changes: Changes, i: Instance, property: string) {
  const external = inputOf(changes.project)?.externalProperties ?? [];
  const declared = Array.from(changes.declared.values(), (d) => d.property);
  if (isDynamicallyAssignable(property, i.kind, [...external, ...declared])) return true;
  return !builtinProperties[property] && changes.isDeclared(property, i.kind);
}
export function override(
  changes: Changes,
  command: Extract<EditCommand, { kind: "setInstanceProperty" | "removeInstanceProperty" }>,
): Outcome {
  const { target: i, property } = command;
  const maps = changes.analyses.flatMap((a) => (a.status === "failed" ? [] : [a.map]));
  const map = maps.find((item) => typeof i?.path === "string" && item.find(i.path) === i);
  if (!map) return failure("stale-target", "Select an instance from a selected configuration.");
  if (!map.complete) return failure("analysis-required", "Instance edits require valid analysis.");
  const unsupported = failure(
    "unsupported-transformation",
    "Cannot edit this property at the selected instance.",
  );
  const assignable = command.kind === "removeInstanceProperty" || dynamic(changes, i, property);
  const source = map.source(i);
  if (!assignable || i.path.includes("[") || !source || source.generated) return unsupported;
  if (!changes.nodeAt("instance", source.range)) return unsupported;
  const root = map.roots.find((r) => i.path.startsWith(r.path + "."));
  const definition = root && map.definition(root);
  if (!root || !definition || definition.generated) return unsupported;
  const doc = changes.documents.get(definition.range.documentId);
  const owner = changes.nodeAt("component", definition.range);
  if (!doc || !owner) return unsupported;
  return assign(changes, doc, owner, command, i.path.slice(root.path.length + 1));
}
