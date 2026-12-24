import type { CstNode, IToken } from "chevrotain";
import type { Diagnostic, SourceRange } from "../source/index.js";
import type { SyntaxNode } from "./types.js";
import { ExpressionBuilder } from "./expr-ast.js";
import { Ranges } from "./cst.js";
import { grammar, type ItemReader } from "./grammar.js";
import { Issues } from "./issues.js";
import type { TokenList } from "./lexer.js";
import { Reader } from "./reader.js";
import { Records } from "./records.js";
import { parserInput } from "./tokens.js";

function parse(
  input: IToken[],
  ranges: Ranges,
  diagnostics: Diagnostic[],
  rule: "document" | "expression",
  readItem?: ItemReader,
): CstNode {
  const parser = grammar();
  parser.input = input;
  parser.readItem = readItem;
  const cst = parser[rule]();
  parser.readItem = undefined;
  for (const { message, token } of parser.errors)
    diagnostics.push({
      code: "syntax.parse",
      severity: "error",
      phase: "syntax",
      message,
      range: ranges.token(token),
    });
  if (parser.errors.length) ranges.placeEmptyNodes(cst, input);
  return cst;
}

/** Reads a declaration that the item reader does not cover. Returns undefined if it is malformed. */
export function readDefinition(
  tokens: TokenList,
  documentId: string,
  known: readonly Diagnostic[],
  first: number,
  last: number,
): readonly SyntaxNode[] | undefined {
  const ranges = new Ranges(documentId, tokens.text.length);
  const diagnostics = [...known];
  const cst = parse(parserInput(tokens, first, last), ranges, diagnostics, "document");
  const nodes = new Records(tokens.text, ranges, diagnostics).items(cst);
  if (diagnostics.length === known.length) return nodes;
}

interface ReadItem {
  readonly index: number;
  readonly nodes: readonly SyntaxNode[];
  readonly range: SourceRange;
}
/** Adds each syntax error to the diagnostics and keeps the structure around it. */
export function recoverDocument(
  tokens: TokenList,
  documentId: string,
  diagnostics: Diagnostic[],
): SyntaxNode[] {
  const ranges = new Ranges(documentId, tokens.text.length);
  const reader = new Reader(tokens, documentId, false, new Issues(diagnostics));
  const items = new Map<number, ReadItem>();
  let index = 0;
  const cst = parse(parserInput(tokens), ranges, diagnostics, "document", (start) => {
    while ((tokens.starts[index] ?? 0) < start) index++;
    const nodes = reader.itemAt(index);
    if (!nodes) return;
    const last = reader.position - 1;
    const range = { documentId, start, end: tokens.ends[last] ?? start };
    items.set(start, { index, nodes, range });
    return tokens.starts[last];
  });
  const issues = new Issues(diagnostics);
  const second = new Reader(tokens, documentId, false, issues);
  return new Records(tokens.text, ranges, diagnostics, (start) => {
    const item = items.get(start);
    return item && issues.any(item.range) ? second.itemAt(item.index) : item?.nodes;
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
