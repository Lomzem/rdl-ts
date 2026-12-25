import type { IToken } from "chevrotain";
import {
  DEFAULT_LIMITS,
  deepFreeze,
  ok,
  err,
  type Diagnostic,
  type Limits,
  type Result,
} from "../source/index.js";
import type { SyntaxNode, ParsedDocument } from "./types.js";
import { ExpressionBuilder, type ExpressionNode } from "./expr-ast.js";
import { Ranges } from "./cst.js";
import { Records } from "./records.js";
import { grammar } from "./grammar.js";
import { vocabulary } from "./tokens.js";
const owners = new WeakMap<SyntaxNode, ParsedDocument>();
export function documentOfNode(node: SyntaxNode) {
  return owners.get(node);
}
export function* walkSyntax(input: ParsedDocument | readonly SyntaxNode[]): Generator<SyntaxNode> {
  for (const node of "nodes" in input ? input.nodes : input) {
    yield node;
    yield* walkSyntax(node.children);
  }
}
function excessiveDepth(input: readonly IToken[], limit: number): IToken | undefined {
  let nesting = 0;
  let prefixes = 0;
  let conditionals = 0;
  for (const entry of input) {
    const image = entry.image;
    if (["(", "[", "{"].includes(image)) nesting++;
    if ([")", "]", "}"].includes(image)) nesting = Math.max(0, nesting - 1);
    if (["+", "-", "!", "~", "&", "|", "^", "~&", "~|", "~^", "^~"].includes(image)) prefixes++;
    else prefixes = 0;
    if (image === "?") conditionals++;
    if (image === ";") conditionals = 0;
    if (nesting > limit || prefixes > limit || conditionals > limit) return entry;
  }
  return undefined;
}

/** Offsets are UTF-16 code units in the input. */
export function tokenizeExpression(
  text: string,
): readonly { readonly text: string; readonly start: number; readonly end: number }[] {
  const ranges = new Ranges("expression", text.length);
  return vocabulary()
    .lexer.tokenize(text)
    .tokens.map((t) => {
      const { start, end } = ranges.token(t);
      return { text: t.image, start, end };
    });
}

function scan(text: string, ranges: Ranges, limits: Partial<Limits>) {
  const { lexer, opaque, Perl, BrokenPerl } = vocabulary();
  const lexed = lexer.tokenize(text);
  const diagnostics: Diagnostic[] = [];
  for (const t of lexed.groups.invalid ?? [])
    diagnostics.push({
      code: "syntax.invalid-token",
      severity: "error",
      phase: "syntax",
      message: `Invalid or unterminated source token ${JSON.stringify(t.image.slice(0, 40))}.`,
      range: ranges.token(t),
    });
  for (const error of lexed.errors)
    diagnostics.push({
      code: "syntax.lexical",
      severity: "error",
      phase: "syntax",
      message: error.message,
      range: {
        documentId: ranges.documentId,
        start: error.offset,
        end: error.offset + error.length,
      },
    });
  for (const t of lexed.tokens)
    if (opaque.includes(t.tokenType))
      diagnostics.push({
        code:
          t.tokenType === Perl || t.tokenType === BrokenPerl
            ? "unsupported.perl"
            : "syntax.preprocessing-required",
        severity: "warning",
        phase: "syntax",
        message:
          t.tokenType === Perl || t.tokenType === BrokenPerl
            ? "Embedded Perl is retained without execution."
            : "This source construct requires preprocessing before language analysis.",
        range: ranges.token(t),
      });
  const limit = Math.min(
    limits.syntaxDepth && Number.isSafeInteger(limits.syntaxDepth)
      ? limits.syntaxDepth
      : DEFAULT_LIMITS.syntaxDepth,
    DEFAULT_LIMITS.syntaxDepth,
  );
  const depth = excessiveDepth(lexed.tokens, limit);
  if (depth) {
    diagnostics.push({
      code: "resource.syntax-depth",
      severity: "error",
      phase: "resource",
      message: `Source exceeds the parser nesting limit of ${limit}.`,
      range: ranges.token(depth),
    });
  }
  return { lexed, diagnostics, depth };
}
function recognize(text: string, ranges: Ranges, limits: Partial<Limits>, expression: boolean) {
  const { lexed, diagnostics, depth } = scan(text, ranges, limits);
  const comments = (lexed.groups.comments ?? []).map((t) => ({
    range: ranges.token(t),
    text: t.image,
  }));
  if (depth || (expression && diagnostics.length)) return { diagnostics, comments };
  const parser = grammar();
  parser.input = lexed.tokens;
  const cst = expression ? parser.expression() : parser.document();
  for (const { message, token } of parser.errors)
    diagnostics.push({
      code: "syntax.parse",
      severity: "error",
      phase: "syntax",
      message,
      range: ranges.token(token),
    });
  if (parser.errors.length) ranges.placeEmptyNodes(cst, lexed.tokens);
  return { cst, diagnostics, comments };
}
export function parseDocument(
  text: string,
  documentId = "main",
  limits: Partial<Limits> = {},
): ParsedDocument {
  const ranges = new Ranges(documentId, text.length);
  const { cst, diagnostics, comments } = recognize(text, ranges, limits, false);
  const nodes = cst ? new Records(text, ranges, diagnostics).items(cst) : [];
  const document = deepFreeze({ id: documentId, text, nodes, diagnostics, comments });
  for (const node of walkSyntax(nodes)) owners.set(node, document);
  return document;
}
export function parseExpression(
  text: string,
  limits: Partial<Limits> = {},
): Result<ExpressionNode, Diagnostic> {
  const documentId = "expression";
  const ranges = new Ranges(documentId, text.length);
  const { cst, diagnostics } = recognize(text, ranges, limits, true);
  const issue = diagnostics[0];
  if (issue) return err({ ...issue, severity: "error" });
  const ast = new ExpressionBuilder(ranges).build(cst);
  if (ast) return ok(deepFreeze(ast));
  return err({
    code: "syntax.expression",
    message: "Expected a complete expression.",
    severity: "error",
    phase: "syntax",
    range: { documentId, start: 0, end: text.length },
  });
}
