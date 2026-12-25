import type { CstNode, IToken } from "chevrotain";
import type { Diagnostic } from "../source/index.js";
import type { SyntaxNode } from "./types.js";
import { Ranges } from "./cst.js";
import type { Place } from "./expression-reader.js";
import { grammar, type ItemReader } from "./grammar.js";
import type { Issues } from "./issues.js";
import type { TokenList } from "./lexer.js";
import { Records } from "./records.js";
import { parserInput } from "./tokens.js";

/** The parser does not read what follows this number of errors. */
export const MOST_ERRORS = 1_000;
interface Options {
  readonly rule?: "document" | "expression";
  readonly readItem?: ItemReader;
  /** The token after the input. A message that names it helps more than one that says "end". */
  readonly follower?: IToken;
  /** The number of errors in the source before the input. */
  readonly errors?: number;
}
export function parse(
  input: IToken[],
  ranges: Ranges,
  diagnostics: Diagnostic[],
  { rule = "document", readItem, follower, errors: before = 0 }: Options = {},
): CstNode {
  const parser = grammar(),
    most = MOST_ERRORS - before;
  parser.input = follower ? [...input, follower] : input;
  parser.readItem = readItem;
  parser.messages.left = most;
  parser.messages.expected.clear();
  const cst = parser[rule]();
  parser.readItem = undefined;
  const { errors } = parser;
  const last = errors[most - 1];
  for (const { name, message, token } of errors.slice(0, most)) {
    if (token === follower && name === "NotAllInputParsedException") continue;
    const expected = parser.messages.expected.get(message);
    diagnostics.push({
      code: "syntax.parse",
      severity: "error",
      phase: "syntax",
      message,
      range: ranges.token(token),
      ...(expected && { expected }),
    });
  }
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
  place: Place,
  issues: Issues,
  first: number,
  last: number,
): readonly SyntaxNode[] | undefined {
  const ranges = new Ranges(tokens.text, place, tokens.text.length);
  const diagnostics: Diagnostic[] = [];
  const cst = parse(parserInput(tokens, first, last), ranges, diagnostics);
  if (diagnostics.length) return;
  const nodes = new Records(ranges, issues, diagnostics).items(cst);
  if (!diagnostics.length) return nodes;
}
