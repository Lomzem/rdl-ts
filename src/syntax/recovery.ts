import type { ComponentKind, Diagnostic } from "../source/index.js";
import type { SyntaxNode } from "./types.js";
import { ExpressionBuilder } from "./expr-ast.js";
import type { Place } from "./expression-reader.js";
import { Ranges } from "./cst.js";
import { parse } from "./definition.js";
import { Issues } from "./issues.js";
import type { TokenList } from "./lexer.js";
import { CLOSE, Reader } from "./reader.js";
import { Records } from "./records.js";
import { parserInput } from "./tokens.js";

class ItemReaderAt extends Reader {
  constructor(tokens: TokenList, place: Place, issues: Issues, last: number) {
    super(tokens, place, false, issues);
    this.limit = last + 1;
  }
}
/** A statement, or the part of a source that a malformed statement takes. */
export interface Extent {
  readonly first: number;
  readonly last: number;
  /** Where the next statement starts, or the end of the source. */
  readonly end: number;
  /** The number of syntax errors in the source before it. */
  readonly errors: number;
}
/**
 * Reads the tokens of a malformed statement. Adds each error and keeps the structure around it. The
 * reader is the one that failed, so that it does not try again what failed.
 */
export function recoverStatement(
  tokens: TokenList,
  place: Place,
  diagnostics: Diagnostic[],
  { first, last, end, errors }: Extent,
  reader: Reader,
): SyntaxNode[] {
  const ranges = new Ranges(tokens.text, place, end);
  const items = new Map<number, { index: number; nodes: readonly SyntaxNode[]; end: number }>();
  let index = first;
  const [follower] =
    last > first && tokens.kinds[last + 1] === CLOSE ? parserInput(tokens, last + 1, last + 1) : [];
  const readItem = (start: number) => {
    while ((tokens.starts[index] ?? 0) < start) index++;
    const nodes = reader.itemAt(index, true);
    if (!nodes) return;
    const final = reader.position - 1;
    const end = (tokens.ends[final] ?? start) - place.origin;
    items.set(start - place.origin, { index, nodes, end });
    return tokens.starts[final];
  };
  const input = parserInput(tokens, first, last);
  const cst = parse(input, ranges, diagnostics, { readItem, follower, errors });
  const issues = new Issues(diagnostics);
  const second = new ItemReaderAt(tokens, place, issues, last);
  return new Records(ranges, issues, diagnostics, (start) => {
    const item = items.get(start);
    const { documentId } = place;
    return item && issues.any({ documentId, start, end: item.end })
      ? second.itemAt(item.index, false)
      : item?.nodes;
  }).items(cst);
}
/** The tokens of a component around its body, which was read apart. */
export interface Shell extends Extent {
  readonly kind: ComponentKind;
  readonly open: number;
  readonly close: number;
}
/** Reads a component whose text before or after its body is malformed. */
export function recoverComponent(
  tokens: TokenList,
  place: Place,
  diagnostics: Diagnostic[],
  { kind, first, open, close, last, end, errors }: Shell,
  body: readonly SyntaxNode[],
): SyntaxNode[] {
  const ranges = new Ranges(tokens.text, place, end);
  const input = [...parserInput(tokens, first, open), ...parserInput(tokens, close, last)];
  const cst = parse(input, ranges, diagnostics, { errors });
  const nodes = new Records(ranges, new Issues(diagnostics), diagnostics).items(cst);
  const owner = nodes.find((node) => node.kind === "component" && node.componentKind === kind);
  const own = (tokens.ends[last] ?? 0) - place.origin;
  return nodes.map((node) => {
    if (node !== owner || node.kind !== "component") return node;
    const range = { ...node.range, end: Math.max(node.range.end, own) };
    const children = [...body, ...node.instances];
    return { ...node, range, body, children, recovered: true };
  });
}
export function recoverExpression(tokens: TokenList, place: Place, diagnostics: Diagnostic[]) {
  const ranges = new Ranges(tokens.text, place, tokens.text.length);
  const cst = parse(parserInput(tokens), ranges, diagnostics, { rule: "expression" });
  if (!diagnostics.length) return new ExpressionBuilder(ranges, diagnostics).build(cst);
}
