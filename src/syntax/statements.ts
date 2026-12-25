import { freezeNew, none, type ComponentKind, type Diagnostic } from "../source/index.js";
import type { ComponentNode, SyntaxNode } from "./types.js";
import type { Place } from "./expression-reader.js";
import { depthDiagnostic, nestingDepth, type Mark } from "./marks.js";
import { Issues } from "./issues.js";
import { Kind, type TokenList } from "./lexer.js";
import {
  CLOSE,
  LPAREN,
  OPEN,
  RPAREN,
  Reader,
  SEMI,
  components,
  definitions,
  isContainer,
  isGroup,
  storages,
} from "./reader.js";
import { recoverComponent, recoverStatement } from "./recovery.js";

/** The statements of a document, or of the body of an address map, a register file or a memory. */
export interface Statements {
  readonly items: readonly Statement[];
  /** Offsets from the document, or from the statement that has the body. They never decrease. */
  readonly starts: readonly number[];
}
export interface Body extends Statements {
  /** Offsets of the text between the braces. */
  readonly start: number;
  readonly end: number;
}
export interface Statement {
  /**
   * The `documentId` of each range in the nodes and diagnostics of this statement. Such a range
   * counts from the start of the statement, so an edit of another statement cannot change it.
   */
  readonly id: string;
  /** Like `id`, for the text after the body. Its ranges count from the `}`. */
  readonly tail: string;
  readonly length: number;
  /** Absent after `dropNodes` and after an edit in the body. Use `nodesAt` to get them. */
  nodes?: readonly SyntaxNode[];
  /** The component without its statements, if the nodes of a group are absent. */
  shell?: ComponentNode;
  readonly diagnostics: readonly Diagnostic[];
  readonly body?: Body;
  /** True if the statement has a diagnostic, or a statement in its body has one. */
  readonly faulty: boolean;
  /** False if a token after the statement can change where it ends. */
  readonly settled: boolean;
  /** The number of `{` minus the number of `}`. */
  readonly balance: number;
  /** The number of `}` that were skipped because the source has too many of them. */
  readonly skipped: number;
  /** True if another balance of the whole source can change how the statement is read. */
  readonly dependent: boolean;
}
export interface Reading {
  /** The numbers of `{` minus `}` in the whole source. */
  readonly balance: number;
  /** Absent if nodes keep offsets in the document. Else makes a name for the ranges of a statement. */
  readonly rename?: () => string;
  readonly depthLimit: number;
  readonly frozen: boolean;
  /** The number of bodies around the first statement. */
  readonly level?: number;
}
/** Looks at this many characters at most, so that a file without line breaks takes linear time. */
export const LONGEST_INDENTATION = 1000;
export function indentation(text: string, offset: number) {
  const from = Math.max(0, offset - LONGEST_INDENTATION);
  const line = text.slice(from, offset);
  const start = line.lastIndexOf("\n") + 1;
  return start || !from ? /^[ \t]*/.exec(line.slice(start))?.[0].length : undefined;
}
interface End {
  readonly last: number;
  readonly skipped: number;
}
/** A component whose statements are read one by one. */
interface Frame {
  readonly open: number;
  readonly indent?: number;
  close?: number;
  body?: Body;
  nodes?: readonly SyntaxNode[];
  faulty?: boolean;
  /** True if the end of the tokens cut off a statement in the body. */
  cut?: boolean;
  /** True if the text after the body exceeds the nesting limit. */
  deep?: boolean;
}
/**
 * Reads a source one statement at a time. A syntax error stays in its statement, so the statements
 * around it do not depend on it.
 */
export class StatementReader extends Reader {
  /** True if more tokens after the last one could change how a statement is read. */
  exhausted = false;
  /** True if a malformed statement in the current body ran into the end of the tokens. */
  private incomplete = false;
  /** True if the nesting limit cut off a statement. */
  blocked = false;
  /** True if the source has too many errors. Then nothing after the last one was read. */
  stopped = false;
  /** The number of syntax errors so far. */
  private errors = 0;
  private diagnostics: Diagnostic[] = [];
  private mark = 0;
  private level: number;
  private excess: number;
  private frame?: Frame;
  constructor(
    tokens: TokenList,
    private readonly document: Place,
    private readonly marks: readonly Mark[],
    private readonly reading: Reading,
  ) {
    super(tokens, document, reading.frozen, noIssues);
    this.unclosed = reading.balance > 0;
    this.excess = Math.max(0, -reading.balance);
    this.level = reading.level ?? 0;
  }

  /** Reads statements up to the end, or up to the `}` that closes a body. */
  statements(inside = false, indent?: number): Statements {
    const items: Statement[] = [],
      starts: number[] = [];
    const add = (start: number, statement: Statement) => {
      starts.push(this.at(start));
      items.push(statement);
    };
    for (;;) {
      const index = this.next,
        kind = this.kind();
      const start = kind < 0 ? this.tokens.text.length : (this.tokens.starts[index] ?? 0);
      for (let m = this.marks[this.mark]; m && m.start < start; m = this.marks[this.mark])
        add(m.start, this.loose(m));
      if (kind < 0 || (kind === CLOSE && inside && this.closes(start, indent))) break;
      add(start, this.statement(index, start));
    }
    return { items, starts };
  }
  /** With too many `}`, one that does not line up with its component is the one to skip. */
  private closes(offset: number, indent?: number) {
    return this.excess === 0 || linesUp(this.tokens.text, offset, indent);
  }
  private enter(start: number): Place {
    const { rename } = this.reading;
    return rename ? { documentId: rename(), origin: start } : this.document;
  }
  private takeMarks(end: number) {
    const taken: Diagnostic[] = [];
    for (let m = this.marks[this.mark]; m && m.start < end; m = this.marks[++this.mark])
      taken.push({ ...m.diagnostic, range: this.range(this.at(m.start), this.at(m.end)) });
    return taken;
  }
  /** A token that is not valid, between two statements. */
  private loose(mark: Mark): Statement {
    const outer = this.place;
    this.place = this.enter(mark.start);
    const diagnostics = this.takeMarks(mark.start + 1);
    const { documentId: id } = this.place;
    this.place = outer;
    const length = mark.end - mark.start;
    return {
      ...clean,
      id,
      tail: id,
      length,
      nodes: none,
      diagnostics,
      faulty: true,
      settled: false,
    };
  }
  private statement(first: number, start: number): Statement {
    const outer = this.place;
    this.place = this.enter(start);
    this.dependent = false;
    const kind = this.componentAhead();
    const open = isGroup(kind) ? this.opening(first) : undefined;
    const statement =
      kind && open !== undefined
        ? this.container(first, kind, { open, indent: indentation(this.tokens.text, start) })
        : this.simple(first);
    this.place = outer;
    return statement;
  }
  /** The `{` that opens the body of a component. Its parameters can also have braces. */
  private opening(first: number) {
    const { kinds } = this.tokens;
    let parentheses = 0;
    for (let i = first; i < this.limit; i++) {
      if (kinds[i] === LPAREN) parentheses++;
      if (kinds[i] === RPAREN) parentheses--;
      if (kinds[i] === OPEN && parentheses <= 0) return i;
      if (kinds[i] === SEMI || kinds[i] === CLOSE) return;
    }
  }
  /** The first token between two others that exceeds the nesting limit. */
  private deepAt(first: number, last: number) {
    return nestingDepth(this.tokens, first, last, this.level, this.reading.depthLimit);
  }
  /** Only the tokens of a statement can block the source, so that its result needs no others. */
  private blocks(first: number, last: number) {
    const { depthLimit } = this.reading,
      index = this.deepAt(first, last);
    if (index === undefined) return false;
    this.blocked = true;
    this.diagnostics.push(depthDiagnostic(this.tokens, this.place, index, depthLimit));
    return true;
  }

  /** Reads a statement that has no statements which can change on their own. */
  private simple(first: number): Statement {
    const { mark } = this;
    let nodes: SyntaxNode[] = [],
      last = this.isOpaque(first) ? first : this.lineEnd(first),
      settled = false,
      skipped = 0;
    this.diagnostics = mark < this.marks.length ? this.takeMarks(this.end(last)) : [];
    this.issues = this.diagnostics.length ? new Issues(this.diagnostics) : noIssues;
    if (this.deepAt(first, last) === undefined && this.read(nodes)) {
      last = this.next - 1;
      settled = !this.isOpaque(first);
    } else {
      ({ last, skipped } = this.extent(first));
      if (last + 1 >= this.limit) this.exhausted = true;
      this.mark = mark;
      this.diagnostics = this.takeMarks(this.end(last));
      nodes = this.blocks(first, last) ? [] : this.recover(first, last);
    }
    this.next = this.stopped ? this.limit : last + 1;
    const { diagnostics, dependent } = this,
      { documentId: id } = this.place;
    const common = { id, tail: id, length: this.at(this.end(last)), nodes: this.published(nodes) };
    if (!diagnostics.length) return { ...clean, ...common, dependent, settled };
    this.excess -= skipped;
    const balance = this.balance(first, last);
    return { ...common, diagnostics, dependent, settled, balance, skipped, faulty: true };
  }
  private recover(first: number, last: number) {
    const { tokens, place, diagnostics, limit, errors } = this,
      end = this.startAfter(last);
    this.limit = last + 1;
    this.issues = diagnostics.length ? new Issues(diagnostics) : noIssues;
    const nodes = recoverStatement(tokens, place, diagnostics, { first, last, end, errors }, this);
    this.limit = limit;
    this.count(diagnostics);
    return nodes;
  }
  private count(diagnostics: readonly Diagnostic[]) {
    for (const { code } of diagnostics) {
      if (code === "syntax.parse") this.errors++;
      if (code === "resource.syntax-errors") this.stopped = true;
    }
  }
  private published(nodes: readonly SyntaxNode[]) {
    return this.reading.frozen ? freezeNew(nodes) : nodes;
  }
  private isOpaque(index: number) {
    const kind = this.tokens.kinds[index] ?? 0;
    return kind >= Kind.Perl && kind <= Kind.Macro;
  }
  private end(index: number) {
    return this.tokens.ends[index] ?? 0;
  }
  /** Where the statement after this one starts. Its marks must have been taken. */
  private startAfter(last: number) {
    const { starts, length, text } = this.tokens;
    const next = last + 1 < length ? starts[last + 1] : undefined;
    return Math.min(next ?? text.length, this.marks[this.mark]?.start ?? text.length);
  }
  private balance(first: number, last: number) {
    let balance = 0;
    for (let i = first; i <= last; i++) {
      if (this.tokens.kinds[i] === OPEN) balance++;
      if (this.tokens.kinds[i] === CLOSE) balance--;
    }
    return balance;
  }
  /** The first `;` outside braces, or the token before the `}` or the end that comes first. */
  private lineEnd(first: number) {
    const { kinds } = this.tokens;
    let depth = 0;
    for (let i = first; i < this.limit; i++) {
      const kind = kinds[i];
      if (kind === OPEN) depth++;
      else if (kind === CLOSE && --depth < 0) return Math.max(first, i - 1);
      else if (kind === SEMI && depth === 0) return i;
    }
    return this.limit - 1;
  }
  /** The part of the source that a malformed statement takes. It always has the first token. */
  private extent(first: number): End {
    const { kinds } = this.tokens;
    const bodies: (ComponentKind | undefined)[] = [];
    let kind: ComponentKind | undefined,
      skipped = 0;
    if (kinds[first] === CLOSE) {
      this.dependent = true;
      const last = kinds[first + 1] === SEMI && first + 1 < this.limit ? first + 1 : first;
      return { last, skipped: this.excess ? 1 : 0 };
    }
    for (let i = first; i < this.limit; i++) {
      const token = kinds[i] ?? 0,
        previous = i === first ? SEMI : kinds[i - 1];
      if (previous === SEMI || previous === OPEN || previous === CLOSE) {
        const ahead = components.get(storages.has(token) ? (kinds[i + 1] ?? 0) : token);
        const body = bodies.at(-1);
        const misplaced = isContainer(ahead) && body !== undefined && !isGroup(body);
        if (misplaced) this.dependent = true;
        if (misplaced && this.unclosed) return { last: i - 1, skipped };
        if (ahead || previous !== CLOSE) kind = ahead;
      }
      if (token === OPEN) bodies.push(kind);
      else if (token === SEMI && !bodies.length) return { last: i, skipped };
      else if (token === CLOSE && bodies.length) bodies.pop();
      else if (token === CLOSE) {
        this.dependent = true;
        if (skipped === this.excess) return { last: i - 1, skipped };
        skipped++;
      }
    }
    this.incomplete = true;
    this.exhausted = true;
    return { last: this.limit - 1, skipped };
  }

  private container(first: number, kind: ComponentKind, frame: Frame): Statement {
    const { mark } = this;
    this.diagnostics = this.takeMarks(this.tokens.starts[frame.open] ?? 0);
    if (this.deepAt(first, frame.open) !== undefined) {
      this.mark = mark;
      return this.simple(first);
    }
    const { diagnostics, place, limit } = this,
      outer = this.frame;
    this.issues = diagnostics.length ? new Issues(diagnostics) : noIssues;
    this.frame = frame;
    const storage = storages.get(this.kind());
    this.next += storage ? 2 : 1;
    let node = this.component(first, kind, storage);
    if (!frame.body) {
      this.next = frame.open + 1;
      this.body(kind);
    }
    this.place = place;
    this.frame = outer;
    this.limit = limit;
    const close = frame.close ?? first,
      body = frame.body;
    let last = this.next - 1,
      tail = this.tailId,
      nodes: readonly SyntaxNode[];
    if (node && this.marks[this.mark] && (this.marks[this.mark]?.start ?? 0) < this.end(last))
      node = undefined;
    if (node?.kind === "component")
      nodes = [frame.faulty ? this.finish({ ...node, recovered: true }) : node];
    else {
      last = this.trailerEnd(close);
      if (frame.deep) frame.deep = this.blocks(close, last);
      for (const d of this.takeMarks(this.end(last))) diagnostics.push(d);
      // The end of the file already stopped a statement in the body, which reports it.
      const errors = frame.cut ? [...diagnostics] : diagnostics;
      const end = this.startAfter(last);
      const shell = { kind, first, open: frame.open, close, last, end, errors: this.errors };
      nodes = frame.deep
        ? none
        : recoverComponent(this.tokens, place, errors, shell, frame.nodes ?? none);
      if (!frame.cut) this.count(errors);
      tail = place.documentId;
    }
    this.next = this.stopped ? this.limit : last + 1;
    const nested = body?.items ?? none;
    const total = (key: "balance" | "skipped") => nested.reduce((sum, item) => sum + item[key], 0);
    return {
      id: place.documentId,
      tail,
      length: this.at(this.end(last)),
      nodes: this.published(nodes),
      diagnostics,
      body,
      faulty: diagnostics.length > 0 || frame.faulty === true,
      settled: node?.kind === "component",
      balance: this.balance(first, frame.open) + total("balance") + this.balance(close, last),
      skipped: total("skipped"),
      dependent: nested.some((item) => item.dependent),
    };
  }
  private tailId = "";
  protected override tail(close: number): Place {
    const { frame } = this;
    if (frame?.close !== close) return this.place;
    if (this.deepAt(close, this.lineEnd(close + 1)) !== undefined) {
      frame.deep = true;
      this.limit = close + 1;
    }
    const place = this.enter(this.tokens.starts[close] ?? 0);
    this.tailId = place.documentId;
    return place;
  }
  protected override body(kind: ComponentKind): SyntaxNode[] | undefined {
    const { frame, place, issues, dependent, diagnostics } = this;
    if (!frame || frame.body || this.next !== frame.open + 1) return super.body(kind);
    const start = this.at(this.end(frame.open));
    const { incomplete } = this;
    this.incomplete = false;
    this.level++;
    const statements = this.statements(true, frame.indent);
    this.level--;
    this.place = place;
    this.issues = issues;
    this.dependent = dependent;
    this.frame = frame;
    this.diagnostics = diagnostics;
    frame.close = this.next;
    frame.cut = this.incomplete || this.stopped;
    this.incomplete ||= incomplete;
    const end = this.kind() < 0 ? this.tokens.text.length : this.tokens.starts[this.next];
    frame.body = { ...statements, start, end: this.at(end) };
    frame.faulty = statements.items.some((item) => item.faulty);
    const nodes = statements.items.flatMap((item) => item.nodes ?? none);
    frame.nodes = nodes;
    return nodes;
  }
  /** The last token of a component with a malformed text after its body. */
  private trailerEnd(close: number) {
    const { kinds } = this.tokens;
    if (close >= this.limit) this.incomplete = true;
    for (let i = close + 1; i < this.limit; i++) {
      const kind = kinds[i] ?? 0;
      if (kind === SEMI) return i;
      if (kind === CLOSE || components.has(kind) || definitions.has(kind)) return i - 1;
    }
    this.incomplete ||= close + 1 >= this.limit;
    this.exhausted = true;
    return this.limit - 1;
  }
}
/** False only if both indentations are known and differ. */
export function linesUp(text: string, offset: number, indent?: number) {
  const own = indentation(text, offset);
  return own === undefined || indent === undefined || own === indent;
}
const clean = {
  diagnostics: none,
  faulty: false,
  settled: true,
  balance: 0,
  skipped: 0,
  dependent: false,
} as const;
const noIssues = new Issues([]);
