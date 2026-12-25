import { ok } from "../source/index.js";
import { pathAt, parseDocument, type SyntaxNode, type InstanceNode } from "../syntax/index.js";
import type { SourceDocument } from "../project/index.js";
import { failure, sameRange, type Changes, type Outcome } from "./changes.js";
import { assign, override, editDeclaration } from "./properties.js";
import { rename } from "./rename.js";
import { isPart, removePart, setBitRange, setPart } from "./instance.js";
import { render } from "./render.js";
import { declare, use } from "./declare.js";
import type { EditCommand } from "./types.js";
type Command<K extends EditCommand["kind"]> = Extract<EditCommand, { kind: K }>;

function create(changes: Changes, c: Command<"createDocument">): Outcome {
  if (changes.documents.has(c.documentId) || changes.updatedText.has(c.documentId))
    return failure("duplicate-document", "New document identity must be unique.");
  for (const id of c.roots ?? []) {
    const config = changes.configurations.find((item) => item.id === id);
    if (!config) return failure("unknown-configuration", "Unknown root configuration: " + id);
    config.roots.push(c.documentId);
  }
  const text = (c.components ?? []).map((item) => render(item).join("\n")).join("\n\n");
  changes.updatedText.set(c.documentId, text ? text + "\n" : "");
  for (const component of c.components ?? []) use(changes, c.documentId, 0, component);
  return ok(undefined);
}
function insert(
  changes: Changes,
  c: Command<"insertComponent" | "insertInstance" | "declareProperty">,
): Outcome {
  const doc = changes.documents.get(c.documentId);
  if (!doc) return failure("missing-document", "Select an existing document.");
  if (c.kind === "declareProperty") return declare(changes, doc, c.property);
  const { parent, before } = c;
  for (const node of [parent, before]) {
    if (node === undefined) continue;
    const checked = changes.lookup(node);
    if (!checked.ok) return checked;
    if (checked.value !== doc)
      return failure("invalid-target", "Select a node in the insertion document.");
  }
  if (parent && (parent.kind !== "component" || !parent.bodyRange))
    return failure("invalid-target", "Select a component body.");
  if (before) {
    const siblings = parent?.kind === "component" ? parent.body : doc.nodes;
    if (
      !siblings.includes(before) ||
      (before.kind === "instance" && doc.text[before.range.end - 1] !== ";")
    )
      return failure("invalid-anchor", "Select a direct statement in this body.");
  }
  const spec = c.kind === "insertComponent" ? c.component : c.instance;
  const lines = render(spec);
  const parsed = parseDocument(lines.join("\n"));
  if (parsed.diagnostics.length || parsed.nodes.length !== 1)
    return failure("invalid-component", "Invalid component or instance.");
  const offset = (parent ?? before)?.range.start ?? doc.text.length;
  use(changes, doc.id, offset, spec);
  return changes.insert(doc, lines, parent, before?.range.start);
}
function slot(node: SyntaxNode, key: Command<"replaceExpression">["slot"]) {
  if (!key || key === "expression") {
    if (node.kind === "assignment") return node.expression;
    if (node.kind === "enumMember") return node.value;
    return;
  }
  if (typeof key === "object") {
    if ("dimension" in key)
      return node.kind === "instance" ? node.dimensions[key.dimension] : undefined;
    if ("parameter" in key && node.kind === "component") {
      const matches = node.parameters.filter((p) => p.name === key.parameter);
      if (matches.length === 1) return matches[0]?.value;
    }
    if ("argument" in key && node.kind === "instance") {
      const matches = node.arguments.filter((p) => p.name === key.argument);
      if (matches.length === 1) return matches[0]?.value;
    }
    return;
  }
  if (node.kind === "instance" && (key === "lsb" || key === "msb")) return node.bitRange?.[key];
}
function deleteInstance(changes: Changes, doc: SourceDocument, node: InstanceNode): Outcome {
  const path = pathAt(doc, node.range.start),
    parent = path[path.indexOf(node) - 1];
  const owner =
    parent?.kind === "component" && parent.instances.includes(node) ? parent : undefined;
  const type = node.typeRange;
  let siblings: readonly SyntaxNode[] = [node];
  if (owner) siblings = owner.instances;
  else if (type)
    siblings = (parent?.children ?? doc.nodes).filter(
      (n) => n.kind === "instance" && n.typeRange && sameRange(n.typeRange, type),
    );
  if (owner?.recovered || siblings.some((n) => n.recovered))
    return failure("uncertain-target", "Unreliable instance list boundaries.");
  const index = siblings.indexOf(node);
  const next = siblings[index + 1],
    previous = siblings[index - 1];
  if (next) return changes.add({ ...node.range, end: next.range.start }, "", true);
  if (previous) return changes.add({ ...node.range, start: previous.range.end }, "", true);
  const range = owner?.anonymous ? owner.range : node.range;
  return changes.add(range, "", true);
}
function duplicate(changes: Changes, doc: SourceDocument, node: SyntaxNode, name: string): Outcome {
  if ((node.kind !== "component" && node.kind !== "instance") || !node.nameRange)
    return failure("invalid-target", "Select a named component or instance.");
  const { start, end } = node.range;
  const body = node.kind === "component" && node.instances.length && node.bodyRange;
  const stop = body ? body.end + 1 : end;
  const replacements = [{ range: node.nameRange, text: name }];
  for (const c of doc.comments)
    if (c.range.start >= start && c.range.end <= stop)
      replacements.push({ range: c.range, text: " " });
  let copy = doc.text.slice(start, stop);
  for (const r of replacements.sort((a, b) => b.range.start - a.range.start))
    copy = copy.slice(0, r.range.start - start) + r.text + copy.slice(r.range.end - start);
  if (body) copy += ";";
  const inline = node.kind === "instance" && doc.text[end - 1] !== ";";
  const newline = doc.text.includes("\r\n") ? "\r\n" : "\n";
  return changes.add({ ...node.range, start: end }, (inline ? ", " : newline) + copy);
}
export function execute(changes: Changes, c: EditCommand): Outcome {
  if (c.kind === "createDocument") return create(changes, c);
  if (c.kind === "insertComponent" || c.kind === "insertInstance" || c.kind === "declareProperty")
    return insert(changes, c);
  if (c.kind === "setInstanceProperty" || c.kind === "removeInstanceProperty")
    return override(changes, c);
  const node = c.target;
  const found = changes.lookup(node);
  if (!found.ok) return found;
  const doc = found.value;
  switch (c.kind) {
    case "delete":
      return node.kind === "instance"
        ? deleteInstance(changes, doc, node)
        : changes.add(node.range, "", true);
    case "duplicate":
      return duplicate(changes, doc, node, c.name);
    case "rename":
      return rename(changes, c);
    case "setProperty":
    case "removeProperty":
      return assign(changes, doc, node, c);
    case "editPropertyDeclaration":
      return editDeclaration(changes, doc, node, c.property);
    case "removeExpression":
      return removePart(changes, doc, node, c.slot ?? "expression");
    case "setBitRange":
      return setBitRange(changes, doc, node, c);
    case "replaceExpression": {
      if (node.kind === "instance" && isPart(c.slot))
        return setPart(changes, doc, node, c.slot, c.expression);
      const expr = slot(node, c.slot);
      return expr
        ? changes.add(expr.range, c.expression)
        : failure("invalid-expression", "Select an existing expression.");
    }
  }
}
