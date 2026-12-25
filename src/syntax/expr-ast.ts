import type { CstNode, IToken } from "chevrotain";
import type { Diagnostic, SourceRange } from "../source/index.js";
import { nodes, tokens, token, child, unescape, type Ranges } from "./cst.js";
import { KEYWORDS, PROPERTY_KEYWORDS } from "./lexer.js";
export const unaryOperators = ["+", "-", "!", "~", "&", "~&", "|", "~|", "^", "~^", "^~"] as const;
export const binaryOperators = [
  "**",
  "*",
  "/",
  "%",
  "+",
  "-",
  "<<",
  ">>",
  "<",
  "<=",
  ">",
  ">=",
  "==",
  "!=",
  "&",
  "^",
  "^~",
  "~^",
  "|",
  "&&",
  "||",
] as const;
export type UnaryOperator = (typeof unaryOperators)[number];
export type BinaryOperator = (typeof binaryOperators)[number];
export interface StructEntry {
  readonly name: string;
  readonly range: SourceRange;
  readonly value: ExpressionNode;
}
export type ExpressionNode = { readonly range: SourceRange } & (
  | { readonly kind: "number"; readonly raw: string }
  | { readonly kind: "string"; readonly raw: string }
  | { readonly kind: "boolean"; readonly raw: string }
  | { readonly kind: "identifier"; readonly name: string; readonly escaped: boolean }
  | {
      readonly kind: "select";
      readonly operator: "." | "::" | "->";
      readonly base: ExpressionNode;
      readonly name: string;
      readonly nameRange: SourceRange;
    }
  | {
      readonly kind: "index";
      readonly base: ExpressionNode;
      readonly index: ExpressionNode;
      readonly endIndex?: ExpressionNode;
    }
  | { readonly kind: "unary"; readonly operator: UnaryOperator; readonly operand: ExpressionNode }
  | {
      readonly kind: "binary";
      readonly operator: BinaryOperator;
      readonly left: ExpressionNode;
      readonly right: ExpressionNode;
    }
  | {
      readonly kind: "conditional";
      readonly condition: ExpressionNode;
      readonly consequent: ExpressionNode;
      readonly alternate: ExpressionNode;
    }
  | { readonly kind: "cast"; readonly target: ExpressionNode; readonly operand: ExpressionNode }
  | { readonly kind: "array"; readonly elements: readonly ExpressionNode[] }
  | { readonly kind: "concat"; readonly elements: readonly ExpressionNode[] }
  | { readonly kind: "replication"; readonly count: ExpressionNode; readonly value: ExpressionNode }
  | {
      readonly kind: "struct";
      readonly typeName: string;
      readonly typeRange: SourceRange;
      readonly entries: readonly StructEntry[];
    }
  | { readonly kind: "parenthesized"; readonly expression: ExpressionNode }
);
export class ExpressionBuilder {
  constructor(
    private readonly ranges: Ranges,
    private readonly diagnostics: Diagnostic[],
  ) {}
  /** Reports a keyword at a place where the grammar has only names, except for the given ones. */
  checkName({ image }: IToken, range: SourceRange, others: readonly string[] = []) {
    if (!KEYWORDS.includes(image) || others.includes(image)) return;
    this.diagnostics.push({
      code: "syntax.reserved-word",
      message: `'${image}' is a reserved word. As a name, it needs an escape: '\\${image}'.`,
      severity: "error",
      phase: "syntax",
      range,
    });
  }
  build(node?: CstNode): ExpressionNode | undefined {
    if (!node) return;
    const range = this.ranges.node(node);
    switch (node.name) {
      case "expression": {
        const condition = this.build(child(node, "logicalOr"));
        if (!condition || !token(node, "Question")) return condition;
        const [yes, no] = nodes(node, "expression");
        const consequent = this.build(yes),
          alternate = this.build(no);
        if (consequent && alternate)
          return { kind: "conditional", range, condition, consequent, alternate };
        return;
      }
      case "primary":
        return this.primary(node, range);
      case "atom":
        return this.atom(node, range);
      case "reference":
        return this.reference(node);
      case "unary": {
        let operand = this.build(child(node, "primary"));
        for (const t of tokens(node, "operator").reverse()) {
          const operator = unaryOperators.find((op) => op === t.image);
          if (!operator || !operand) return;
          operand = {
            kind: "unary",
            operator,
            operand,
            range: { ...range, start: this.ranges.token(t).start },
          };
        }
        return operand;
      }
      case "concatenation":
      case "arrayLiteral":
        return this.aggregate(node, range);
      default:
        return this.binary(node);
    }
  }
  private binary(node: CstNode): ExpressionNode | undefined {
    const operands = nodes(node, "operand");
    let left = this.build(operands[0]);
    for (const [i, t] of tokens(node, "operator").entries()) {
      const right = this.build(operands[i + 1]),
        operator = binaryOperators.find((op) => op === t.image);
      if (!operator || !left || !right) return;
      left = {
        kind: "binary",
        operator,
        left,
        right,
        range: { ...left.range, end: right.range.end },
      };
    }
    return left;
  }
  private aggregate(node: CstNode, range: SourceRange): ExpressionNode | undefined {
    const elements: ExpressionNode[] = [];
    for (const part of nodes(node, "expression")) {
      const element = this.build(part);
      if (!element) return;
      elements.push(element);
    }
    const inner = child(node, "concatenation");
    if (!inner) return { kind: node.name === "arrayLiteral" ? "array" : "concat", elements, range };
    const count = elements[0],
      value = this.build(inner);
    if (count && value) return { kind: "replication", count, value, range };
  }
  private primary(node: CstNode, range: SourceRange): ExpressionNode | undefined {
    let target = this.subscripts(node, this.build(child(node, "atom")));
    const suffix = child(node, "castSuffix");
    if (!suffix || !target) return target;
    const unsigned = token(suffix, "Unsigned");
    if (unsigned) {
      if (target.kind !== "identifier" || target.name !== "longint") return;
      target = {
        ...target,
        name: "longint unsigned",
        range: { ...target.range, end: this.ranges.token(unsigned).end },
      };
    }
    const operand = this.build(child(suffix, "expression"));
    if (operand) return { kind: "cast", target, operand, range };
  }
  private atom(node: CstNode, range: SourceRange): ExpressionNode | undefined {
    const number = token(node, "NumberLiteral"),
      str = token(node, "StringLiteral");
    if (number) return { kind: "number", raw: number.image, range };
    if (str) return { kind: "string", raw: str.image, range };
    const expression = this.build(child(node, "expression"));
    if (expression) return { kind: "parenthesized", expression, range };
    const array = this.build(child(node, "arrayLiteral"));
    if (array) return { ...array, range };
    const concat = child(node, "concatenation");
    if (concat) return this.build(concat);
    const ref = this.build(child(node, "reference")),
      suffix = child(node, "structSuffix");
    if (!suffix) return ref;
    const literal = child(suffix, "structLiteral");
    if (!literal || ref?.kind !== "identifier") return;
    const entries: StructEntry[] = [];
    const values = nodes(literal, "expression");
    for (const [i, t] of tokens(literal, "Identifier").entries()) {
      const value = this.build(values[i]);
      if (!value) return;
      entries.push({ name: unescape(t.image), range: this.ranges.token(t), value });
    }
    return { kind: "struct", typeName: ref.name, typeRange: ref.range, entries, range };
  }
  private subscripts(node: CstNode, base?: ExpressionNode): ExpressionNode | undefined {
    for (const sub of nodes(node, "subscript")) {
      const [left, right] = nodes(sub, "expression");
      const index = this.build(left),
        endIndex = this.build(right);
      if (!base || !index || (right && !endIndex)) return;
      base = {
        kind: "index",
        base,
        index,
        endIndex,
        range: { ...base.range, end: this.ranges.node(sub).end },
      };
    }
    return base;
  }
  private select(base: ExpressionNode, t: IToken, operator: "." | "::" | "->"): ExpressionNode {
    const nameRange = this.ranges.token(t);
    this.checkName(t, nameRange, operator === "->" ? PROPERTY_KEYWORDS : []);
    return {
      kind: "select",
      operator,
      base,
      name: unescape(t.image),
      nameRange,
      range: { ...base.range, end: nameRange.end },
    };
  }
  private reference(node: CstNode): ExpressionNode | undefined {
    let base: ExpressionNode | undefined;
    const member = token(node, "member"),
      property = token(node, "property"),
      segments = nodes(node, "segment");
    for (const [i, segment] of segments.entries()) {
      const t = token(segment, "Word");
      if (!t) return;
      // Without a part after it, a keyword is a value or a type.
      const hasPart = member ?? property ?? segments[1] ?? child(segment, "subscript");
      if (!i && hasPart) this.checkName(t, this.ranges.token(t));
      if (base) base = this.select(base, t, ".");
      else if (t.image === "true" || t.image === "false")
        base = { kind: "boolean", raw: t.image, range: this.ranges.token(t) };
      else
        base = {
          kind: "identifier",
          name: unescape(t.image),
          escaped: t.image.startsWith("\\"),
          range: this.ranges.token(t),
        };
      base = this.subscripts(segment, base);
      if (!base) return;
      if (!i && member) base = this.select(base, member, "::");
    }
    return base && property ? this.select(base, property, "->") : base;
  }
}
