import { EOF, type CstNode, type IToken } from "chevrotain";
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
export function unescape(name: string): string {
  return name.startsWith("\\") ? name.slice(1) : name;
}

export function clean(text: string) {
  return text
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}
export function targetName(text: string) {
  return clean(text).replace(/[\s\\]/gu, "");
}
/** Builds every range that comes from the parser, which marks virtual input with offset -1. */
export class Ranges {
  constructor(
    readonly documentId: string,
    private readonly length: number,
  ) {}
  token(t: IToken): SourceRange {
    const { documentId, length } = this;
    if (t.tokenType === EOF) return { documentId, start: length, end: length };
    const last = t.endOffset ?? t.startOffset + t.image.length - 1;
    return { documentId, start: t.startOffset, end: last + 1 };
  }
  node({ location }: CstNode): SourceRange {
    const { startOffset, endOffset = NaN } = location ?? { startOffset: NaN };
    return { documentId: this.documentId, start: startOffset, end: endOffset + 1 };
  }
  /** Moves each node that consumed no input to the token that stopped it. */
  placeEmptyNodes(root: CstNode, input: readonly IToken[]) {
    const visit = (node: CstNode, from: number): number => {
      const { location } = node;
      let reached = location && location.startOffset >= 0 ? location.startOffset : from;
      for (const entry of Object.values(node.children).flat()) {
        if ("children" in entry) reached = visit(entry, reached);
        else if (!entry.isInsertedInRecovery) reached = this.token(entry).end;
      }
      if (!location || location.startOffset >= 0) return reached;
      const position = input[firstFrom(input, reached)]?.startOffset ?? this.length;
      location.startOffset = position;
      location.endOffset = position - 1;
      return reached;
    };
    visit(root, 0);
  }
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
