import type { CstNode, IToken } from "chevrotain";
import type { Diagnostic } from "../source/index.js";
import type { SyntaxNode } from "./types.js";
import { Ranges } from "./cst.js";
import { grammar, type ItemReader } from "./grammar.js";
import type { Issues } from "./issues.js";
import type { TokenList } from "./lexer.js";
import { Records } from "./records.js";
import { parserInput } from "./tokens.js";

/** The parser does not read what follows this number of errors. */
const MOST_ERRORS = 1_000;
export function parse(
  input: IToken[],
  ranges: Ranges,
  diagnostics: Diagnostic[],
  rule: "document" | "expression",
  readItem?: ItemReader,
): CstNode {
  const parser = grammar();
  parser.input = input;
  parser.readItem = readItem;
  parser.messages.left = MOST_ERRORS;
  const cst = parser[rule]();
  parser.readItem = undefined;
  const { errors } = parser;
  const last = errors[MOST_ERRORS - 1];
  for (const { message, token } of errors.slice(0, MOST_ERRORS))
    diagnostics.push({
      code: "syntax.parse",
      severity: "error",
      phase: "syntax",
      message,
      range: ranges.token(token),
    });
  if (last)
    diagnostics.push({
      code: "resource.syntax-errors",
      severity: "error",
      phase: "resource",
      message: `The parser stopped after ${MOST_ERRORS} syntax errors.`,
      range: ranges.token(last.token),
    });
  if (errors.length) ranges.readRecovery(cst, input);
  return cst;
}

/** Reads a declaration that the item reader does not cover. Returns undefined if it is malformed. */
export function readDefinition(
  tokens: TokenList,
  documentId: string,
  issues: Issues,
  first: number,
  last: number,
): readonly SyntaxNode[] | undefined {
  const ranges = new Ranges(documentId, tokens.text.length);
  const diagnostics: Diagnostic[] = [];
  const cst = parse(parserInput(tokens, first, last), ranges, diagnostics, "document");
  if (diagnostics.length) return;
  const nodes = new Records(tokens.text, ranges, issues, diagnostics).items(cst);
  if (!diagnostics.length) return nodes;
}
