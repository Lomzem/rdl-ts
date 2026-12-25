import { EOF, type CstNode, type IToken } from "chevrotain";
import type { SourceRange } from "../source/index.js";
import type { Place } from "./expression-reader.js";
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
  readonly recovered = new Set<CstNode>();
  /** The input ends at `length`, which is an offset in the text. */
  constructor(
    readonly text: string,
    private readonly place: Place,
    private readonly length: number,
  ) {}
  get documentId() {
    return this.place.documentId;
  }
  private range(start: number, end: number): SourceRange {
    const { documentId, origin } = this.place;
    return { documentId, start: start - origin, end: end - origin };
  }
  slice({ start, end }: SourceRange) {
    const { origin } = this.place;
    return this.text.slice(start + origin, end + origin);
  }
  token(t: IToken): SourceRange {
    const { length } = this;
    if (t.tokenType === EOF) return this.range(length, length);
    const last = t.endOffset ?? t.startOffset + t.image.length - 1;
    return this.range(t.startOffset, last + 1);
  }
  node({ location }: CstNode): SourceRange {
    const { startOffset, endOffset = NaN } = location ?? { startOffset: NaN };
    return this.range(startOffset, endOffset + 1);
  }
  /**
   * Finds the nodes that the parser recovered, and moves each node that consumed no input to the token
   * that stopped it.
   */
  readRecovery(root: CstNode, input: readonly IToken[]) {
    let recovered = false;
    const visit = (node: CstNode, from: number): number => {
      const { location, children } = node;
      let reached = location && location.startOffset >= 0 ? location.startOffset : from;
      const outside = recovered;
      recovered = node.recoveredNode === true;
      for (const name in children)
        for (const entry of children[name] ?? [])
          if ("children" in entry) reached = visit(entry, reached);
          else if (entry.isInsertedInRecovery) recovered = true;
          else reached = this.token(entry).end + this.place.origin;
      if (recovered) this.recovered.add(node);
      recovered ||= outside;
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
