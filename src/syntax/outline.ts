import { DEFAULT_LIMITS, type Diagnostic, type Limits } from "../source/index.js";
import { CLOSE, OPEN } from "./reader.js";
import { tokenize, type Open, type TokenList } from "./lexer.js";
import { marksOf } from "./marks.js";
import { StatementReader, type Statement, type Statements } from "./statements.js";

/** A source as a tree of statements. An unchanged statement is the same object after an update. */
export interface Outline extends Statements {
  readonly text: string;
  readonly balance: number;
  readonly depthLimit: number;
  readonly open: readonly Open[];
  /** Offsets of the comments in the text. */
  readonly comments: TokenList["comments"];
  /** True if the nesting limit cut off a statement. Then the source has no reliable structure. */
  readonly blocked: boolean;
  /** True if the source has more errors than the parser reports. */
  readonly stopped: boolean;
}
let names = 0;
/** A name for the ranges of one statement. No document can have it, because it is never shown. */
export const rename = () => `\0${++names}`;

export function depthLimit({ syntaxDepth }: Partial<Limits>) {
  const known = syntaxDepth && Number.isSafeInteger(syntaxDepth);
  return Math.min(known ? syntaxDepth : DEFAULT_LIMITS.syntaxDepth, DEFAULT_LIMITS.syntaxDepth);
}
export function balanceOf({ kinds, length }: TokenList) {
  let balance = 0;
  for (let i = 0; i < length; i++) {
    if (kinds[i] === OPEN) balance++;
    else if (kinds[i] === CLOSE) balance--;
  }
  return balance;
}
export function readOutline(text: string, limits: Partial<Limits> = {}): Outline {
  const tokens = tokenize(text);
  const reading = { balance: balanceOf(tokens), rename, depthLimit: depthLimit(limits) };
  const document = { documentId: rename(), origin: 0 };
  const reader = new StatementReader(tokens, document, marksOf(tokens), {
    ...reading,
    frozen: false,
  });
  const statements = reader.statements();
  const { balance } = reading;
  return {
    ...statements,
    text,
    balance,
    depthLimit: reading.depthLimit,
    open: tokens.open,
    comments: tokens.comments,
    blocked: reader.blocked,
    stopped: reader.stopped,
  };
}
/** The diagnostics of statements, in the order of the source. */
export function diagnosticsOf(items: readonly Statement[], into: Diagnostic[] = []) {
  for (const item of items) {
    if (!item.faulty) continue;
    if (item.body) diagnosticsOf(item.body.items, into);
    for (const d of item.diagnostics) into.push(d);
  }
  return into;
}
