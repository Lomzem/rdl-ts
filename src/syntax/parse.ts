import {
  DEFAULT_LIMITS,
  freezeNew,
  ok,
  err,
  type Diagnostic,
  type Limits,
  type Result,
  type SourceRange,
} from "../source/index.js";
import type { SyntaxNode, ParsedDocument } from "./types.js";
import { unaryOperators, type ExpressionNode } from "./expr-ast.js";
import { ExpressionReader } from "./expression-reader.js";
import { Kind, kindOf, tokenize, type TokenList } from "./lexer.js";
import { Issues } from "./issues.js";
import { Reader } from "./reader.js";
import { readDefinition, recoverDocument, recoverExpression } from "./recovery.js";

/** True if a document contains this node, and not only an equal one. Accepts any object. */
export function hasNode(document: ParsedDocument, node: SyntaxNode): boolean {
  const target: SourceRange | null | undefined = node.range;
  if (!target) return false;
  const { start, end } = target;
  let level: readonly SyntaxNode[] = document.nodes;
  while (level.length) {
    if (level.includes(node)) return true;
    level = level
      .filter(({ range }) => range.start <= start && end <= range.end)
      .flatMap((parent) => parent.children);
  }
  return false;
}
export function* walkSyntax(input: ParsedDocument | readonly SyntaxNode[]): Generator<SyntaxNode> {
  for (const node of "nodes" in input ? input.nodes : input) {
    yield node;
    yield* walkSyntax(node.children);
  }
}
const OPENS = 1,
  CLOSES = 2,
  PREFIX = 3;
const nestingRole = new Uint8Array(256);
for (const image of ["(", "[", "{"]) nestingRole[kindOf(image)] = OPENS;
for (const image of [")", "]", "}"]) nestingRole[kindOf(image)] = CLOSES;
for (const image of unaryOperators) nestingRole[kindOf(image)] = PREFIX;
const question = kindOf("?"),
  semicolon = kindOf(";");
function excessiveDepth({ kinds, length }: TokenList, limit: number): number | undefined {
  let nesting = 0;
  let prefixes = 0;
  let conditionals = 0;
  for (let i = 0; i < length; i++) {
    const kind = kinds[i] ?? 0;
    const role = nestingRole[kind];
    if (role === OPENS) nesting++;
    if (role === CLOSES) nesting = Math.max(0, nesting - 1);
    if (role === PREFIX) prefixes++;
    else prefixes = 0;
    if (kind === question) conditionals++;
    if (kind === semicolon) conditionals = 0;
    if (nesting > limit || prefixes > limit || conditionals > limit) return i;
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

function scan(text: string, documentId: string, limits: Partial<Limits>) {
  const tokens = tokenize(text);
  const diagnostics: Diagnostic[] = [];
  const range = (start: number, end: number): SourceRange => ({ documentId, start, end });
  for (const { start, end } of tokens.invalid)
    diagnostics.push({
      code: "syntax.invalid-token",
      severity: "error",
      phase: "syntax",
      message: `Invalid or unterminated source token ${JSON.stringify(text.slice(start, Math.min(end, start + 40)))}.`,
      range: range(start, end),
    });
  for (let i = 0; i < tokens.length; i++) {
    const kind = tokens.kinds[i] ?? 0;
    if (kind < Kind.Perl || kind > Kind.Macro) continue;
    const perl = kind === Kind.Perl || kind === Kind.BrokenPerl;
    diagnostics.push({
      code: perl ? "unsupported.perl" : "syntax.preprocessing-required",
      severity: "warning",
      phase: "syntax",
      message: perl
        ? "Embedded Perl is retained without execution."
        : "This source construct requires preprocessing before language analysis.",
      range: range(tokens.starts[i] ?? 0, tokens.ends[i] ?? 0),
    });
  }
  const limit = Math.min(
    limits.syntaxDepth && Number.isSafeInteger(limits.syntaxDepth)
      ? limits.syntaxDepth
      : DEFAULT_LIMITS.syntaxDepth,
    DEFAULT_LIMITS.syntaxDepth,
  );
  const depth = excessiveDepth(tokens, limit);
  if (depth !== undefined)
    diagnostics.push({
      code: "resource.syntax-depth",
      severity: "error",
      phase: "resource",
      message: `Source exceeds the parser nesting limit of ${limit}.`,
      range: range(tokens.starts[depth] ?? 0, tokens.ends[depth] ?? 0),
    });
  return { tokens, diagnostics, blocked: depth !== undefined };
}
function read(text: string, documentId: string, limits: Partial<Limits>, frozen: boolean) {
  const { tokens, diagnostics, blocked } = scan(text, documentId, limits);
  if (blocked) return { tokens, diagnostics, nodes: [] };
  const known = [...diagnostics];
  const reader = new Reader(tokens, documentId, frozen, new Issues(known), (first, last) => {
    const nodes = readDefinition(tokens, documentId, known, first, last);
    return frozen ? freezeNew(nodes) : nodes;
  });
  const nodes = reader.document() ?? recoverDocument(tokens, documentId, diagnostics);
  return { tokens, diagnostics, nodes };
}
/** Skips the cost of freezing nodes. For callers that do not expose the nodes. */
export function readSyntax(
  text: string,
  documentId: string,
  limits: Partial<Limits> = {},
): Pick<ParsedDocument, "nodes" | "diagnostics"> {
  return read(text, documentId, limits, false);
}
export function parseDocument(
  text: string,
  documentId = "main",
  limits: Partial<Limits> = {},
): ParsedDocument {
  const { tokens, diagnostics, nodes } = read(text, documentId, limits, true);
  const comments = tokens.comments.map(({ start, end }) => ({
    range: { documentId, start, end },
    text: text.slice(start, end),
  }));
  return freezeNew({ id: documentId, text, nodes, diagnostics, comments });
}
export function parseExpression(
  text: string,
  limits: Partial<Limits> = {},
): Result<ExpressionNode, Diagnostic> {
  const documentId = "expression";
  const { tokens, diagnostics } = scan(text, documentId, limits);
  const ast = diagnostics.length
    ? undefined
    : (new ExpressionReader(tokens, documentId, true).complete() ??
      recoverExpression(tokens, documentId, diagnostics));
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
