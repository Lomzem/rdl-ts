import type { Diagnostic } from "../source/index.js";
import { unaryOperators } from "./expr-ast.js";
import type { Place } from "./expression-reader.js";
import { Kind, kindOf, type TokenList } from "./lexer.js";

/** A token that is not valid, or that the language analysis does not cover. */
export interface Mark {
  readonly start: number;
  readonly end: number;
  readonly diagnostic: Omit<Diagnostic, "range">;
}
export function marksOf(tokens: TokenList): Mark[] {
  const marks: Mark[] = [];
  for (const { start, end } of tokens.invalid)
    marks.push({
      start,
      end,
      diagnostic: {
        code: "syntax.invalid-token",
        severity: "error",
        phase: "syntax",
        message: `Invalid or unterminated source token ${JSON.stringify(tokens.text.slice(start, Math.min(end, start + 40)))}.`,
      },
    });
  for (let i = 0; i < tokens.length; i++) {
    const kind = tokens.kinds[i] ?? 0;
    if (kind < Kind.Perl || kind > Kind.Macro) continue;
    const perl = kind === Kind.Perl || kind === Kind.BrokenPerl;
    marks.push({
      start: tokens.starts[i] ?? 0,
      end: tokens.ends[i] ?? 0,
      diagnostic: {
        code: perl ? "unsupported.perl" : "syntax.preprocessing-required",
        severity: "warning",
        phase: "syntax",
        message: perl
          ? "Embedded Perl is retained without execution."
          : "This source construct requires preprocessing before language analysis.",
      },
    });
  }
  return marks.length > 1 ? marks.sort((a, b) => a.start - b.start) : marks;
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
/** The first token at which the nesting that starts at a level exceeds a limit. */
export function nestingDepth(
  { kinds }: TokenList,
  first: number,
  last: number,
  level: number,
  limit: number,
): number | undefined {
  let nesting = level;
  let prefixes = 0;
  let conditionals = 0;
  for (let i = first; i <= last; i++) {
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
export function depthDiagnostic(
  { starts, ends }: TokenList,
  { documentId, origin }: Place,
  index: number,
  limit: number,
): Diagnostic {
  return {
    code: "resource.syntax-depth",
    severity: "error",
    phase: "resource",
    message: `Source exceeds the parser nesting limit of ${limit}.`,
    range: { documentId, start: (starts[index] ?? 0) - origin, end: (ends[index] ?? 0) - origin },
  };
}
