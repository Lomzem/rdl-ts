import type { CstNode, IToken } from "chevrotain";
import type { SourceRange } from "../source/index.js";
export function nodes(cst: CstNode, name: string): CstNode[] {
  return (cst.children[name] ?? []).filter((child): child is CstNode => "children" in child);
}
export function tokens(cst: CstNode, name: string): IToken[] {
  return (cst.children[name] ?? cst.children[`K_${name.toLowerCase()}`] ?? []).filter(
    (child): child is IToken => "tokenType" in child,
  );
}
export function token(cst: CstNode, name: string): IToken | undefined {
  return tokens(cst, name)[0];
}
export function child(cst: CstNode, name: string): CstNode | undefined {
  return nodes(cst, name)[0];
}
export function endOf(t: IToken): number {
  return (t.endOffset ?? t.startOffset + t.image.length - 1) + 1;
}
export function unescape(name: string): string {
  return name.startsWith("\\") ? name.slice(1) : name;
}

export function span(cst: CstNode, documentId: string): SourceRange {
  const { startOffset, endOffset = NaN } = cst.location ?? { startOffset: NaN };
  return { documentId, start: startOffset, end: endOffset + 1 };
}
/**
 * The parser gives a node that consumed no input an offset of -1. Moves each such node to the token
 * that stopped it, or to the end of the text.
 */
export function placeEmptyNodes(root: CstNode, input: readonly IToken[], length: number) {
  function visit(node: CstNode, from: number): number {
    const { location } = node;
    let reached = location && location.startOffset >= 0 ? location.startOffset : from;
    for (const entry of Object.values(node.children).flat()) {
      if ("children" in entry) reached = visit(entry, reached);
      else if (!entry.isInsertedInRecovery) reached = endOf(entry);
    }
    if (!location || location.startOffset >= 0) return reached;
    const position = input[firstFrom(input, reached)]?.startOffset ?? length;
    location.startOffset = position;
    location.endOffset = position - 1;
    return reached;
  }
  visit(root, 0);
}
function firstFrom(input: readonly IToken[], offset: number) {
  let low = 0,
    high = input.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((input[mid]?.startOffset ?? Infinity) < offset) low = mid + 1;
    else high = mid;
  }
  return low;
}
export function firstToken(cst?: CstNode): IToken | undefined {
  if (cst)
    for (const entries of Object.values(cst.children)) {
      const entry = entries[0];
      if (entry && "tokenType" in entry) return entry;
    }
}
export function hasRecovery(cst: CstNode): boolean {
  const cached = recoveries.get(cst);
  if (cached !== undefined) return cached;
  const recovered =
    cst.recoveredNode === true ||
    Object.values(cst.children).some((entries) =>
      entries.some((e) => ("children" in e ? hasRecovery(e) : e.isInsertedInRecovery === true)),
    );
  recoveries.set(cst, recovered);
  return recovered;
}
const recoveries = new WeakMap<CstNode, boolean>();
