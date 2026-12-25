import { none } from "../source/index.js";
import type { ComponentNode, SyntaxNode } from "./types.js";
import { tokenize } from "./lexer.js";
import { StatementReader, type Statement, type Statements } from "./statements.js";

const CHUNK = 8192;
/** Makes a copy that does not keep the whole text in memory, as a slice does. */
export function detached(text: string, start: number, end: number) {
  const parts: string[] = [];
  for (let i = start; i < end; i += CHUNK) {
    const codes = Array.from({ length: Math.min(CHUNK, end - i) }, (_, k) =>
      text.charCodeAt(i + k),
    );
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join("");
}
/** The component of a group without the statements in its body. */
export function shellOf({ shell, nodes, body, settled }: Statement): ComponentNode | undefined {
  if (shell) return shell;
  const node = nodes?.[0];
  if (body && settled && node?.kind === "component") return { ...node, body: none, children: none };
}
export function withStatements(shell: ComponentNode, body: readonly SyntaxNode[]): ComponentNode {
  const { instances } = shell;
  return { ...shell, body, children: instances.length ? body.concat(instances) : body };
}
function readAgain(text: string, start: number, { id, length }: Statement) {
  const tokens = tokenize(detached(text, start, start + length));
  const reading = { balance: 0, rename: () => id, depthLimit: Infinity, frozen: false };
  const reader = new StatementReader(tokens, { documentId: id, origin: 0 }, none, reading);
  return nodesOf(reader.statements().items);
}
/** Reads a statement without its nodes again, with ranges in the document. */
export function readPlaced(text: string, start: number, { length }: Statement, documentId: string) {
  const tokens = tokenize(text.slice(start, start + length));
  const reading = { balance: 0, depthLimit: Infinity, frozen: true };
  const reader = new StatementReader(tokens, { documentId, origin: -start }, none, reading);
  return nodesOf(reader.statements().items);
}
/** The nodes of a statement that starts at this offset of the text. */
export function nodesAt(text: string, start: number, item: Statement): readonly SyntaxNode[] {
  const { nodes, body, shell } = item;
  if (nodes) return nodes;
  if (body && shell) return [withStatements(shell, nodesIn(text, body, start))];
  return readAgain(text, start, item);
}
export function nodesIn(text: string, { items, starts }: Statements, base = 0) {
  const all: SyntaxNode[] = [];
  for (const [i, item] of items.entries())
    for (const node of nodesAt(text, base + (starts[i] ?? 0), item)) all.push(node);
  return all;
}
/** The nodes of statements that still have them. */
export function nodesOf(items: readonly Statement[]) {
  const all: SyntaxNode[] = [];
  for (const { nodes } of items) for (const node of nodes ?? none) all.push(node);
  return all;
}
/** Drops the nodes that `nodesIn` can read again, because they take most of the memory. */
export function dropNodes(items: readonly Statement[]) {
  for (const item of items) {
    if (!item.nodes || !item.settled) continue;
    const shell = shellOf(item);
    if (item.body) dropNodes(item.body.items);
    else if (item.faulty || item.dependent) continue;
    if (item.body && !shell) continue;
    item.shell = shell;
    item.nodes = undefined;
  }
}
