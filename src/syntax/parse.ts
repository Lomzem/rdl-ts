import { EOF, type IToken } from "chevrotain";
import {
  DEFAULT_LIMITS,
  deepFreeze,
  ok,
  err,
  type Diagnostic,
  type Limits,
  type Result,
  type SourceRange,
} from "../source/index.js";
import type { SyntaxNode, ParsedDocument } from "./types.js";
import { ExpressionBuilder, type ExpressionNode } from "./expr-ast.js";
import { endOf, placeEmptyNodes } from "./cst.js";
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
  return vocabulary()
    .lexer.tokenize(text)
    .tokens.map((t) => ({ text: t.image, start: t.startOffset, end: endOf(t) }));
}

function scan(text: string, documentId: string, limits: Partial<Limits>) {
  const { lexer, opaque, Perl, BrokenPerl } = vocabulary();
  const lexed = lexer.tokenize(text);
  const diagnostics: Diagnostic[] = [];
  const range = (start: number, end: number): SourceRange => ({ documentId, start, end });
  for (const t of lexed.groups.invalid ?? [])
    diagnostics.push({
      code: "syntax.invalid-token",
      severity: "error",
      phase: "syntax",
      message: `Invalid or unterminated source token ${JSON.stringify(t.image.slice(0, 40))}.`,
      range: range(t.startOffset, endOf(t)),
    });
  for (const error of lexed.errors)
    diagnostics.push({
      code: "syntax.lexical",
      severity: "error",
      phase: "syntax",
      message: error.message,
      range: range(error.offset, error.offset + error.length),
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
        range: range(t.startOffset, endOf(t)),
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
      range: range(depth.startOffset, endOf(depth)),
    });
  }
  return { lexed, diagnostics, depth };
}
function recognize(text: string, documentId: string, limits: Partial<Limits>, expression: boolean) {
  const { lexed, diagnostics, depth } = scan(text, documentId, limits);
  const comments = (lexed.groups.comments ?? []).map((t) => ({
    range: { documentId, start: t.startOffset, end: endOf(t) },
    text: t.image,
  }));
  if (depth || (expression && diagnostics.length)) return { diagnostics, comments };
  const parser = grammar();
  parser.input = lexed.tokens;
  const cst = expression ? parser.expression() : parser.document();
  for (const { message, token } of parser.errors) {
    const missing = token.tokenType === EOF;
    diagnostics.push({
      code: "syntax.parse",
      severity: "error",
      phase: "syntax",
      message,
      range: {
        documentId,
        start: missing ? text.length : token.startOffset,
        end: missing ? text.length : endOf(token),
      },
    });
  }
  if (parser.errors.length) placeEmptyNodes(cst, lexed.tokens, text.length);
  return { cst, diagnostics, comments };
}
export function parseDocument(
  text: string,
  documentId = "main",
  limits: Partial<Limits> = {},
): ParsedDocument {
  const { cst, diagnostics, comments } = recognize(text, documentId, limits, false);
  const nodes = cst ? new Records(text, documentId, diagnostics).items(cst) : [];
  const document = deepFreeze({ id: documentId, text, nodes, diagnostics, comments });
  for (const node of walkSyntax(nodes)) owners.set(node, document);
  return document;
}
export function parseExpression(
  text: string,
  limits: Partial<Limits> = {},
): Result<ExpressionNode, Diagnostic> {
  const documentId = "expression";
  const { cst, diagnostics } = recognize(text, documentId, limits, true);
  const issue = diagnostics[0];
  if (issue) return err({ ...issue, severity: "error" });
  const ast = new ExpressionBuilder(documentId).build(cst);
  if (ast) return ok(deepFreeze(ast));
  return err({
    code: "syntax.expression",
    message: "Expected a complete expression.",
    severity: "error",
    phase: "syntax",
    range: { documentId, start: 0, end: text.length },
  });
}
