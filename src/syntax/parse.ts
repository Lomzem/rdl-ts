import {
  countLeading,
  freezeNew,
  ok,
  err,
  type Diagnostic,
  type Limits,
  type Result,
  type SourceRange,
} from "../source/index.js";
import type { SyntaxNode, ParsedDocument } from "./types.js";
import type { ExpressionNode } from "./expr-ast.js";
import { ExpressionReader } from "./expression-reader.js";
import { tokenize } from "./lexer.js";
import { depthDiagnostic, marksOf, nestingDepth } from "./marks.js";
import { balanceOf, depthLimit, diagnosticsOf } from "./outline.js";
import { recoverExpression } from "./recovery.js";
import { nodesOf } from "./nodes.js";
import { StatementReader } from "./statements.js";

/** True if a document contains this node, and not only an equal one. Accepts any object. */
export function hasNode(document: ParsedDocument, node: SyntaxNode): boolean {
  const target: SourceRange | null | undefined = node.range;
  if (!target) return false;
  let level: readonly SyntaxNode[] = document.nodes;
  while (level.length) {
    const found = level[countLeading(level, ({ range }) => range.start <= target.start) - 1];
    if (found === node) return true;
    level = found?.children ?? [];
  }
  return false;
}
/** The nodes around an offset, from the outermost one. It reads no other parts of the document. */
export function pathAt(document: ParsedDocument, offset: number): readonly SyntaxNode[] {
  const path: SyntaxNode[] = [];
  let level: readonly SyntaxNode[] = document.nodes;
  for (;;) {
    const found = level[countLeading(level, ({ range }) => range.start <= offset) - 1];
    if (!found || offset >= found.range.end) return path;
    path.push(found);
    level = found.children;
  }
}
export function* walkSyntax(input: ParsedDocument | readonly SyntaxNode[]): Generator<SyntaxNode> {
  for (const node of "nodes" in input ? input.nodes : input) {
    yield node;
    yield* walkSyntax(node.children);
  }
}
/** Offsets are UTF-16 code units in the input. */
export function tokenizeExpression(
  text: string,
): readonly { readonly text: string; readonly start: number; readonly end: number }[] {
  const tokens = tokenize(text);
  return Array.from({ length: tokens.length }, (_, i) => ({
    text: tokens.image(i),
    start: tokens.starts[i] ?? 0,
    end: tokens.ends[i] ?? 0,
  }));
}

export function parseDocument(
  text: string,
  documentId = "main",
  limits: Partial<Limits> = {},
): ParsedDocument {
  const tokens = tokenize(text);
  const reading = { balance: balanceOf(tokens), depthLimit: depthLimit(limits), frozen: true };
  const reader = new StatementReader(tokens, { documentId, origin: 0 }, marksOf(tokens), reading);
  const { items } = reader.statements();
  const comments = tokens.comments.map(({ start, end }) => ({
    range: { documentId, start, end },
    text: text.slice(start, end),
  }));
  const nodes = reader.blocked ? [] : nodesOf(items);
  return freezeNew({ id: documentId, text, nodes, diagnostics: diagnosticsOf(items), comments });
}
export function parseExpression(
  text: string,
  limits: Partial<Limits> = {},
): Result<ExpressionNode, Diagnostic> {
  const documentId = "expression";
  const tokens = tokenize(text);
  const place = { documentId, origin: 0 };
  const diagnostics = marksOf(tokens).map(({ start, end, diagnostic }): Diagnostic => ({
    ...diagnostic,
    range: { documentId, start, end },
  }));
  const limit = depthLimit(limits);
  const deep = nestingDepth(tokens, 0, tokens.length - 1, 0, limit);
  if (deep !== undefined) diagnostics.push(depthDiagnostic(tokens, place, deep, limit));
  const ast = diagnostics.length
    ? undefined
    : (new ExpressionReader(tokens, place, true).complete() ??
      recoverExpression(tokens, place, diagnostics));
  const issue = diagnostics[0];
  if (issue) return err({ ...issue, severity: "error" });
  if (ast) return ok(freezeNew(ast));
  return err({
    code: "syntax.expression",
    message: "Expected a complete expression.",
    severity: "error",
    phase: "syntax",
    range: { documentId, start: 0, end: text.length },
  });
}
