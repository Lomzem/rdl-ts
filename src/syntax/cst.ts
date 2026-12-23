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
  const start = cst.location?.startOffset ?? NaN,
    end = cst.location?.endOffset ?? NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { documentId, start: 0, end: 0 };
  return { documentId, start, end: end + 1 };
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
