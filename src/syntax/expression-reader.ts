import type { SourceRange } from "../source/index.js";
import {
  binaryOperators,
  unaryOperators,
  type ExpressionNode,
  type StructEntry,
} from "./expr-ast.js";
import { unescape } from "./cst.js";
import { IMAGES, Kind, isPropertyKind, isWord, kindOf, type TokenList } from "./lexer.js";

type Select = Extract<ExpressionNode, { kind: "select" }>;
const OPEN = kindOf("{"),
  CLOSE = kindOf("}"),
  LPAREN = kindOf("("),
  RPAREN = kindOf(")"),
  LBRACKET = kindOf("["),
  RBRACKET = kindOf("]"),
  COMMA = kindOf(","),
  COLON = kindOf(":"),
  QUESTION = kindOf("?"),
  QUOTE = kindOf("'"),
  DOT = kindOf("."),
  SCOPE = kindOf("::"),
  ARROW = kindOf("->"),
  UNSIGNED = kindOf("unsigned"),
  TRUE = kindOf("true"),
  FALSE = kindOf("false");
const PARTS: ReadonlySet<number> = new Set([LBRACKET, DOT, SCOPE, ARROW]);
const unary = new Map(unaryOperators.map((op) => [kindOf(op), op]));
const binary = new Map(binaryOperators.map((op) => [kindOf(op), op]));
const strength = new Uint8Array(IMAGES.length);
for (const [i, group] of "||,&&,|,^ ~^ ^~,&,== !=,< <= > >=,<< >>,+ -,* / %,**"
  .split(",")
  .entries())
  for (const op of group.split(" ")) strength[kindOf(op)] = i + 1;

/** What the ranges of a node count from: the start of a document, or of a statement in it. */
export interface Place {
  readonly documentId: string;
  readonly origin: number;
}
/** Reads well-formed expressions. Returns undefined for anything else. */
export class ExpressionReader {
  protected next = 0;
  /** The index after the last token to read. */
  protected limit: number;
  constructor(
    protected readonly tokens: TokenList,
    protected place: Place,
    protected readonly frozen: boolean,
  ) {
    this.limit = tokens.length;
  }
  get position() {
    return this.next;
  }
  protected finish<T>(value: T): T {
    return this.frozen ? Object.freeze(value) : value;
  }
  complete(): ExpressionNode | undefined {
    this.next = 0;
    const ast = this.conditional();
    if (this.next === this.limit) return ast;
  }
  /** The kind of a token ahead, or -1 after the last token. */
  protected kind(ahead = 0): number {
    const index = this.next + ahead;
    return index < this.limit ? (this.tokens.kinds[index] ?? -1) : -1;
  }
  protected take(kind: number): boolean {
    if (this.kind() !== kind) return false;
    this.next++;
    return true;
  }
  protected range(start: number, end: number): SourceRange {
    return this.finish({ documentId: this.place.documentId, start, end });
  }
  protected at(offset = 0) {
    return offset - this.place.origin;
  }
  protected span(first: number, last: number): SourceRange {
    return this.range(this.at(this.tokens.starts[first]), this.at(this.tokens.ends[last]));
  }
  protected conditional(): ExpressionNode | undefined {
    const condition = this.operation(0);
    if (!condition || !this.take(QUESTION)) return condition;
    const consequent = this.conditional();
    if (!consequent || !this.take(COLON)) return;
    const alternate = this.conditional();
    if (!alternate) return;
    const range = this.range(condition.range.start, alternate.range.end);
    return this.finish({ kind: "conditional", range, condition, consequent, alternate });
  }
  private operation(outer: number): ExpressionNode | undefined {
    let left = this.unary();
    while (left) {
      const kind = this.kind(),
        inner = strength[kind] ?? 0,
        operator = inner > outer ? binary.get(kind) : undefined;
      if (!operator) return left;
      this.next++;
      const right = this.operation(inner);
      if (!right) return;
      const range = this.range(left.range.start, right.range.end);
      left = this.finish({ kind: "binary", operator, left, right, range });
    }
  }
  private unary(): ExpressionNode | undefined {
    const operator = unary.get(this.kind());
    if (!operator) return this.primary();
    const start = this.at(this.tokens.starts[this.next++]);
    const operand = this.unary();
    if (!operand) return;
    const range = this.range(start, operand.range.end);
    return this.finish({ kind: "unary", operator, operand, range });
  }
  private primary(): ExpressionNode | undefined {
    const first = this.next;
    let target = this.subscripts(this.atom());
    const unsigned = this.kind() === UNSIGNED;
    const quote = unsigned ? 1 : 0;
    if (!target || this.kind(quote) !== QUOTE || this.kind(quote + 1) !== LPAREN) return target;
    if (unsigned) {
      if (target.kind !== "identifier" || target.name !== "longint") return;
      target = this.finish({
        ...target,
        name: "longint unsigned",
        range: this.span(first, this.next),
      });
    }
    this.next += quote + 2;
    const operand = this.conditional();
    if (!operand || !this.take(RPAREN)) return;
    return this.finish({
      kind: "cast",
      target,
      operand,
      range: this.span(first, this.next - 1),
    });
  }
  private atom(): ExpressionNode | undefined {
    const first = this.next,
      kind = this.kind();
    if (isWord(kind)) {
      const reference = this.reference();
      if (this.kind() !== QUOTE || this.kind(1) !== OPEN) return reference;
      if (reference?.kind === "identifier") return this.struct(first, reference);
      return;
    }
    this.next++;
    if (kind === Kind.Number || kind === Kind.String || kind === Kind.Macro) {
      // The warning about an unexpanded macro makes callers drop the expression that contains it.
      const type = kind === Kind.Number ? "number" : "string";
      const range = this.span(first, first);
      return this.finish({ kind: type, raw: this.tokens.image(first), range });
    }
    if (kind === LPAREN) {
      const expression = this.conditional();
      if (!expression || !this.take(RPAREN)) return;
      const range = this.span(first, this.next - 1);
      return this.finish({ kind: "parenthesized", expression, range });
    }
    if (kind === QUOTE && this.take(OPEN)) {
      const elements = this.kind() === CLOSE ? this.finish([]) : this.elements();
      if (!elements || !this.take(CLOSE)) return;
      const range = this.span(first, this.next - 1);
      return this.finish({ kind: "array", elements, range });
    }
    if (kind === OPEN) return this.concatenation(first);
  }
  private elements(): readonly ExpressionNode[] | undefined {
    const result: ExpressionNode[] = [];
    do {
      const element = this.conditional();
      if (!element) return;
      result.push(element);
    } while (this.take(COMMA));
    return this.finish(result);
  }
  private concatenation(first: number): ExpressionNode | undefined {
    const elements = this.elements();
    const count = elements?.[0];
    if (!elements || !count) return;
    const inner = this.next,
      replicated = elements.length === 1 && this.take(OPEN),
      value = replicated ? this.concatenation(inner) : undefined;
    if ((replicated && !value) || !this.take(CLOSE)) return;
    const range = this.span(first, this.next - 1);
    return this.finish(
      value ? { kind: "replication", count, value, range } : { kind: "concat", elements, range },
    );
  }
  private struct(
    first: number,
    { name, range: typeRange }: Extract<ExpressionNode, { kind: "identifier" }>,
  ): ExpressionNode | undefined {
    const entries: StructEntry[] = [];
    this.next += 2;
    while (this.kind() !== CLOSE) {
      const key = this.next;
      if (!this.take(Kind.Identifier) || !this.take(COLON)) return;
      const value = this.conditional();
      if (!value) return;
      entries.push(
        this.finish({
          name: unescape(this.tokens.image(key)),
          range: this.span(key, key),
          value,
        }),
      );
      if (this.kind() !== CLOSE && (!this.take(COMMA) || this.kind() === CLOSE)) return;
    }
    const range = this.span(first, this.next++);
    return this.finish({
      kind: "struct",
      typeName: name,
      typeRange,
      entries: this.finish(entries),
      range,
    });
  }
  private subscripts(base?: ExpressionNode): ExpressionNode | undefined {
    while (base && this.take(LBRACKET)) {
      const index = this.conditional();
      const ranged = this.take(COLON),
        endIndex = ranged ? this.conditional() : undefined;
      if (!index || (ranged && !endIndex) || this.kind() !== RBRACKET) return;
      const range = this.range(base.range.start, this.at(this.tokens.ends[this.next++]));
      base = this.finish({ kind: "index", base, index, endIndex, range });
    }
    return base;
  }
  private select(base: ExpressionNode, operator: Select["operator"]): Select | undefined {
    const index = ++this.next;
    const isName =
      operator === "->" ? isPropertyKind(this.kind()) : this.kind() === Kind.Identifier;
    if (!isName) return;
    this.next++;
    const nameRange = this.span(index, index);
    return this.finish({
      kind: "select",
      operator,
      base,
      name: unescape(this.tokens.image(index)),
      nameRange,
      range: this.range(base.range.start, nameRange.end),
    });
  }
  protected reference(): ExpressionNode | undefined {
    const first = this.next++,
      kind = this.tokens.kinds[first],
      image = this.tokens.image(first),
      range = this.span(first, first);
    // A keyword is a value, and only a name can have a part.
    if (kind !== Kind.Identifier && PARTS.has(this.kind())) return;
    let base: ExpressionNode | undefined = this.subscripts(
      kind === TRUE || kind === FALSE
        ? this.finish({ kind: "boolean", raw: image, range })
        : this.finish({
            kind: "identifier",
            name: unescape(image),
            escaped: image.startsWith("\\"),
            range,
          }),
    );
    if (base && this.kind() === SCOPE) base = this.select(base, "::");
    while (base && this.kind() === DOT) base = this.subscripts(this.select(base, "."));
    return base && this.kind() === ARROW ? this.select(base, "->") : base;
  }
}
