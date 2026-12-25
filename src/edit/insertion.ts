import { countLeading, ok, type SourceRange } from "../source/index.js";
import { pathAt, tokenizeExpression, type SyntaxNode } from "../syntax/index.js";
import type { SourceDocument } from "../project/index.js";
import { failure, indentation, newline, sameRange, type Changes, type Outcome } from "./changes.js";

/** An assignment stays on the line of a body only if the line is not longer. */
const LONGEST_LINE = 100;
function lastIndex(nodes: readonly SyntaxNode[], test: (node: SyntaxNode) => boolean) {
  let last = nodes.length - 1;
  for (let node = nodes[last]; node && !test(node); node = nodes[last]) last--;
  return last;
}
const directNames = (node: SyntaxNode) => [
  ...("name" in node && node.name ? [node.name] : []),
  ...(node.kind === "component" ? node.instances.map(({ name }) => name) : []),
];
type Offsets = Pick<SourceRange, "start" | "end">;
/** The statements of a body or of a document, and the offsets around them. */
interface Body extends Offsets {
  readonly nodes: readonly SyntaxNode[];
}
export function bodyOf(doc: SourceDocument, parent?: SyntaxNode): Body {
  const { start, end } = parent?.bodyRange ?? { start: 0, end: doc.text.length };
  const own = parent?.kind === "component" ? parent.body : parent?.children;
  return { nodes: own ?? doc.nodes, start, end };
}
/** The first `;` from an offset on that is not in a comment. */
function semicolon({ text, comments }: SourceDocument, offset: number) {
  let at = text.indexOf(";", offset);
  for (let i = countLeading(comments, (c) => c.range.end <= offset); ; i++) {
    const comment = comments[i]?.range;
    if (at < 0 || !comment || at < comment.start) return at;
    if (at < comment.end) at = text.indexOf(";", comment.end);
  }
}
/** The statement of a node. Each instance in a list has a node, without the type and the `;`. */
export function statementOf(
  doc: SourceDocument,
  { nodes, start }: Body,
  node: SyntaxNode,
): Offsets {
  const { text } = doc;
  const type = node.kind === "instance" ? node.typeRange : undefined;
  if (!type || text[node.range.end - 1] === ";") return node.range;
  const inList = (n?: SyntaxNode) =>
    n?.kind === "instance" && n.typeRange !== undefined && sameRange(n.typeRange, type);
  let first = nodes.indexOf(node);
  while (inList(nodes[first - 1])) first--;
  // The statement can start with a storage or an alias, which has no node.
  const from = nodes[first - 1]?.range.end ?? start;
  const head = tokenizeExpression(text.slice(from, type.start)).find((t) => t.text !== ";");
  const end = semicolon(doc, node.range.end) + 1;
  return { start: head ? from + head.start : type.start, end };
}
/** Includes the comments that describe a statement: before it on its line, or on lines above it. */
function withCommentsBefore({ text, comments }: SourceDocument, { start }: Offsets) {
  for (let i = countLeading(comments, (c) => c.range.end <= start) - 1; i >= 0; i--) {
    const comment = comments[i];
    if (!comment || !/^[ \t]*(?:\r?\n[ \t]*)?$/.test(text.slice(comment.range.end, start))) break;
    const line = text.slice(text.lastIndexOf("\n", comment.range.start - 1) + 1, start);
    const isAbove = /^[ \t]*$/.test(line.slice(0, comment.range.start - start));
    if (!isAbove && line.includes("\n")) break;
    start = comment.range.start;
  }
  return start;
}
/** The end of a statement with the comments after it, if nothing else is on that line. */
function withCommentsAfter(doc: SourceDocument, body: Body, { end }: Pick<Offsets, "end">) {
  const { text, comments } = doc;
  let last = end;
  for (let i = countLeading(comments, (c) => c.range.start < end); ; i++) {
    const comment = comments[i];
    if (!comment || /\S|\n/.test(text.slice(last, comment.range.start))) break;
    last = comment.range.end;
  }
  return /^[ \t]*(?:\r?\n|$)/.test(text.slice(last, body.end)) ? last : end;
}
export interface Appended {
  readonly doc: SourceDocument;
  readonly parent?: SyntaxNode;
  /** The lines of each statement. */
  readonly statements: (readonly string[])[];
}
/** Puts a statement at the end of a body or of a document, after those of other commands. */
export function append(
  changes: Changes,
  doc: SourceDocument,
  lines: readonly string[],
  parent?: SyntaxNode,
): Outcome {
  const known = changes.appended.get(parent ?? doc);
  if (known) known.statements.push(lines);
  else changes.appended.set(parent ?? doc, { doc, parent, statements: [lines] });
  return ok(undefined);
}
export function placeAppended(changes: Changes): Outcome {
  for (const { doc, parent, statements } of changes.appended.values()) {
    const { id: documentId, text } = doc,
      end = parent?.bodyRange?.end ?? text.length;
    const feed = newline(text, end),
      pad = parent ? indentation(text, parent.range.start) : "",
      indent = parent ? changes.innerIndentation(doc, parent) : "";
    const lines = statements.flat().map((line) => indent + line + feed);
    let start = end;
    while (/[ \t]/.test(text[start - 1] ?? "")) start--;
    // Another edit can already have written the last line of the body.
    const isWritten = changes.edits.some(
      (edit) => edit.documentId === documentId && edit.end === end && edit.start < end,
    );
    const isJoined = !isWritten && start > 0 && text[start - 1] !== "\n";
    if (isWritten) lines[0] = lines[0]?.slice(pad.length) ?? "";
    const added = (isJoined ? feed : "") + lines.join("") + pad;
    const placed = changes.add({ documentId, start: isWritten ? end : start, end }, added);
    if (!placed.ok) return placed;
  }
  return ok(undefined);
}
export function insertBefore(
  changes: Changes,
  { id: documentId, text }: SourceDocument,
  statement: readonly string[],
  offset: number,
): Outcome {
  const line = newline(text, offset) + indentation(text, offset),
    prefix = /\w/.test(text[offset - 1] ?? "") ? newline(text, offset) : "";
  const added = prefix + statement.join(line) + line;
  return changes.add({ documentId, start: offset, end: offset }, added);
}
/** Puts a statement before or after another one, which keeps the comments that describe it. */
export function insertBeside(
  changes: Changes,
  doc: SourceDocument,
  lines: readonly string[],
  { parent, before, after }: Partial<Readonly<Record<"parent" | "before" | "after", SyntaxNode>>>,
): Outcome {
  const body = bodyOf(doc, parent),
    anchor = before ?? after;
  const path = anchor ? pathAt(doc, anchor.range.start) : [];
  // An instance of an anonymous component stands for the statement of the component.
  const node = path[parent ? path.indexOf(parent) + 1 : 0];
  const isDirect =
    node === anchor || (node?.kind === "component" && node.instances.some((i) => i === anchor));
  if (!node || (before && after) || !isDirect || !body.nodes.includes(node))
    return failure("invalid-anchor", "Select one direct statement in this body.");
  const statement = statementOf(doc, body, node);
  if (before) return insertBefore(changes, doc, lines, withCommentsBefore(doc, statement));
  const at = withCommentsAfter(doc, body, statement);
  const indent = newline(doc.text, at) + indentation(doc.text, statement.start);
  const text = lines.map((line) => indent + line).join("");
  return changes.add({ documentId: doc.id, start: at, end: at }, text);
}
/** A new assignment in a body. */
export interface Assignment {
  readonly property: string;
  readonly text: string;
  /** What the value names. */
  readonly names: readonly string[];
  /** False for an assignment to an instance, which comes after all of them. */
  readonly own: boolean;
}
const orders = ["name", "desc"];
const orderOf = ({ own, property }: Assignment) => {
  const order = own ? orders.indexOf(property) : -1;
  return order < 0 ? orders.length : order;
};
/** The statement after which an assignment goes, or -1 for the start of the body. */
function anchorOf(nodes: readonly SyntaxNode[], assignment: Assignment) {
  const { own, property, names } = assignment;
  if (!own) return nodes.length - 1;
  const isAssigned = (node: SyntaxNode, name?: string) =>
    node.kind === "assignment" &&
    node.target === undefined &&
    (name === undefined || node.property === name);
  const order = orders.indexOf(property);
  let anchor = -1;
  if (order < 0) {
    anchor = lastIndex(nodes, (node) => isAssigned(node));
    if (anchor < 0) anchor = nodes.findIndex((node) => node.kind !== "assignment") - 1;
  } else if (order > 0) anchor = nodes.findIndex((node) => isAssigned(node, "name"));
  const needed = new Set([property, ...names]);
  const declared = lastIndex(nodes, (node) => directNames(node).some((n) => needed.has(n)));
  return Math.max(anchor, declared);
}
/** Puts assignments with one anchor into a body, on its line or on lines of their own. */
function place(
  changes: Changes,
  doc: SourceDocument,
  parent: SyntaxNode,
  anchor: number,
  assignments: readonly string[],
): Outcome {
  const body = bodyOf(doc, parent),
    { text } = doc,
    { nodes } = body;
  const content = text.slice(body.start, body.end),
    joined = assignments.join(" ");
  const after = (i: number) => {
    const node = nodes[i];
    const end = node ? statementOf(doc, body, node).end : body.start;
    return withCommentsAfter(doc, body, { end });
  };
  const add = (start: number, end: number, added: string) =>
    changes.add({ documentId: doc.id, start, end }, added);
  if (!content.includes("\n") && lineLength(text, body.start) + joined.length < LONGEST_LINE) {
    const at = after(anchor);
    if (nodes[anchor] || /^\s/.test(content)) return add(at, at, " " + joined);
    return add(at, at, content ? joined + " " : ` ${joined} `);
  }
  while (
    nodes[anchor + 1] &&
    !text.slice(after(anchor), nodes[anchor + 1]?.range.start).includes("\n")
  ) {
    if (anchor < 0) break;
    anchor++;
  }
  const at = after(anchor),
    feed = newline(text, at);
  const indent = changes.innerIndentation(doc, parent);
  const lines = assignments.map((line) => feed + indent + line).join("");
  const blank = /^[ \t]*/.exec(text.slice(at, body.end))?.[0].length ?? 0;
  if (at + blank === body.end)
    return add(at, body.end, lines + feed + indentation(text, parent.range.start));
  if (/[\r\n]/.test(text[at + blank] ?? "")) return add(at, at, lines);
  return add(at, at + blank, lines + feed + indent);
}
function lineLength(text: string, offset: number) {
  const end = text.indexOf("\n", offset);
  return (end < 0 ? text.length : end) - text.lastIndexOf("\n", offset - 1) - 1;
}
/** Adds the new assignments of all commands. Those with one anchor become one edit. */
export function placeAssignments(changes: Changes): Outcome {
  for (const [parent, assignments] of changes.added) {
    const doc = changes.documents.get(parent.documentId);
    if (!doc) continue;
    const { nodes } = bodyOf(doc, parent);
    const groups = new Map<number, string[]>();
    for (const assignment of [...assignments].sort((a, b) => orderOf(a) - orderOf(b))) {
      const anchor = anchorOf(nodes, assignment);
      groups.set(anchor, [...(groups.get(anchor) ?? []), assignment.text]);
    }
    for (const [anchor, texts] of groups) {
      const placed = place(changes, doc, parent, anchor, texts);
      if (!placed.ok) return placed;
    }
  }
  return ok(undefined);
}
