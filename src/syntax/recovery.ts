import type { Diagnostic, SourceRange } from "../source/index.js";
import type { SyntaxNode } from "./types.js";
import { ExpressionBuilder } from "./expr-ast.js";
import { Ranges } from "./cst.js";
import { parse } from "./definition.js";
import { Issues } from "./issues.js";
import type { TokenList } from "./lexer.js";
import { Reader } from "./reader.js";
import { Records } from "./records.js";
import { parserInput } from "./tokens.js";

interface ReadItem {
  readonly index: number;
  readonly nodes: readonly SyntaxNode[];
  readonly range: SourceRange;
}
/**
 * Adds each syntax error to the diagnostics and keeps the structure around it. The reader is one that
 * did not read the whole document, so that it does not try again what failed.
 */
export function recoverDocument(
  tokens: TokenList,
  documentId: string,
  diagnostics: Diagnostic[],
  reader: Reader,
): SyntaxNode[] {
  const ranges = new Ranges(documentId, tokens.text.length);
  const items = new Map<number, ReadItem>();
  let index = 0;
  const cst = parse(parserInput(tokens), ranges, diagnostics, "document", (start) => {
    while ((tokens.starts[index] ?? 0) < start) index++;
    const nodes = reader.itemAt(index, true);
    if (!nodes) return;
    const last = reader.position - 1;
    const range = { documentId, start, end: tokens.ends[last] ?? start };
    items.set(start, { index, nodes, range });
    return tokens.starts[last];
  });
  const issues = new Issues(diagnostics);
  const second = new Reader(tokens, documentId, false, issues);
  return new Records(tokens.text, ranges, issues, diagnostics, (start) => {
    const item = items.get(start);
    return item && issues.any(item.range) ? second.itemAt(item.index, false) : item?.nodes;
  }).items(cst);
}
export function recoverExpression(
  tokens: TokenList,
  documentId: string,
  diagnostics: Diagnostic[],
) {
  const ranges = new Ranges(documentId, tokens.text.length);
  const cst = parse(parserInput(tokens), ranges, diagnostics, "expression");
  if (!diagnostics.length) return new ExpressionBuilder(ranges).build(cst);
}
