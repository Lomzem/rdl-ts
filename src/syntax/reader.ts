import { freezeNew, none, type ComponentKind, type SourceRange } from "../source/index.js";
import type {
  ArgumentSyntax,
  AssignmentNode,
  ExpressionSyntax,
  InstanceNode,
  Modifier,
  ParameterSyntax,
  Storage,
  SyntaxNode,
} from "./types.js";
import type { Issues } from "./issues.js";
import { targetName, unescape } from "./cst.js";
import { readDefinition } from "./definition.js";
import { ExpressionReader } from "./expression-reader.js";
import { Kind, isWord, kindOf, type TokenList } from "./lexer.js";

const table = <T extends string>(...images: T[]) => new Map(images.map((i) => [kindOf(i), i]));
const components = table<ComponentKind>("addrmap", "regfile", "reg", "field", "mem", "signal");
const modifiers = table<Modifier>("posedge", "negedge", "bothedge", "level", "nonsticky");
const storages = table<Storage>("external", "internal");
const definitions = new Set(["property", "enum", "struct", "abstract", "constraint"].map(kindOf));
const OPEN = kindOf("{"),
  CLOSE = kindOf("}"),
  LPAREN = kindOf("("),
  RPAREN = kindOf(")"),
  LBRACKET = kindOf("["),
  RBRACKET = kindOf("]"),
  SEMI = kindOf(";"),
  COMMA = kindOf(","),
  COLON = kindOf(":"),
  HASH = kindOf("#"),
  DOT = kindOf("."),
  EQUALS = kindOf("="),
  AT = kindOf("@"),
  STRIDE = kindOf("+="),
  ALIGN = kindOf("%="),
  ALIAS = kindOf("alias"),
  DEFAULT = kindOf("default"),
  UNSIGNED = kindOf("unsigned");

interface Naming {
  readonly componentKind?: ComponentKind;
  readonly storage?: Storage;
  readonly alias?: number;
  readonly type?: number;
}

/** Reads well-formed items in one pass. Returns undefined for input that needs error recovery. */
export class Reader extends ExpressionReader {
  private parsing = false;
  private readonly failed = new Set<number>();
  private readonly definitions = new Map<number, readonly SyntaxNode[] | undefined>();
  constructor(
    tokens: TokenList,
    documentId: string,
    frozen: boolean,
    private readonly issues: Issues,
  ) {
    super(tokens, documentId, frozen);
  }
  document(): SyntaxNode[] | undefined {
    this.next = 0;
    return this.items(-1);
  }
  /**
   * Reads the item at a token and leaves `next` after it. While the parser runs, it cannot also read a
   * definition, so only known definitions are available.
   */
  itemAt(index: number, parsing: boolean): readonly SyntaxNode[] | undefined {
    this.next = index;
    this.parsing = parsing;
    const nodes: SyntaxNode[] = [];
    return this.read(nodes) ? nodes : undefined;
  }
  private items(close: number): SyntaxNode[] | undefined {
    const result: SyntaxNode[] = [];
    while (this.kind() !== close) if (!this.read(result)) return;
    return result;
  }
  private read(into: SyntaxNode[]): boolean {
    const first = this.next;
    if (this.failed.has(first)) return false;
    const read = this.item(into);
    if (!read) this.failed.add(first);
    return read;
  }
  private item(into: SyntaxNode[]): boolean {
    const first = this.next,
      kind = this.kind();
    if (kind >= Kind.Perl && kind <= Kind.Macro) return this.add(into, this.opaque(first));
    const storage = storages.get(kind);
    const componentKind = components.get(storage ? this.kind(1) : kind);
    if (componentKind) {
      this.next += storage ? 2 : 1;
      return this.add(into, this.component(first, componentKind, storage));
    }
    let last = first;
    for (let depth = 0; ; last++) {
      const k = this.tokens.kinds[last];
      if (last >= this.tokens.length) return false;
      if (k === OPEN) depth++;
      else if (k === CLOSE) depth--;
      else if (k === SEMI && depth <= 0) break;
    }
    if (definitions.has(kind)) {
      this.next = last + 1;
      return this.addAll(into, this.definition(first, last));
    }
    const range = this.span(first, last);
    const explicit =
      storage ||
      kind === ALIAS ||
      (kind === Kind.Identifier && (this.kind(1) === Kind.Identifier || this.kind(1) === HASH));
    const read = explicit
      ? this.explicit(into, range, storage)
      : this.add(into, this.assignment(range));
    return read && this.take(SEMI) && this.next === last + 1;
  }
  private definition(first: number, last: number) {
    const known = this.definitions.get(first);
    if (known || this.parsing) return known;
    const nodes = readDefinition(this.tokens, this.documentId, this.issues, first, last);
    this.definitions.set(first, this.frozen ? freezeNew(nodes) : nodes);
    return nodes;
  }
  private addAll(into: SyntaxNode[], nodes?: readonly SyntaxNode[]): boolean {
    for (const node of nodes ?? none) into.push(node);
    return nodes !== undefined;
  }
  private add(into: SyntaxNode[], node?: SyntaxNode): boolean {
    if (node) into.push(node);
    return node !== undefined;
  }
  private list<T>(items: T[]): readonly T[] {
    return items.length ? this.finish(items) : none;
  }
  private opaque(index: number): SyntaxNode {
    const range = this.span(index, index);
    this.next++;
    return this.finish({
      ...this.base(range),
      kind: "unknown",
      text: this.tokens.image(index),
      recovered: true,
    });
  }
  private base(range: SourceRange, nameRange?: SourceRange, bodyRange?: SourceRange) {
    return {
      documentId: this.documentId,
      range,
      nameRange,
      bodyRange,
      recovered: this.issues.any(range),
      children: none,
    };
  }
  private expression(): ExpressionSyntax | undefined {
    const ast = this.conditional();
    if (!ast) return;
    const { range } = ast,
      diagnostics = this.finish(this.issues.within(range));
    return this.finish({
      range,
      text: this.tokens.text.slice(range.start, range.end),
      ast: diagnostics.length ? undefined : ast,
      diagnostics,
    });
  }
  /** Reads the expression after an optional token. Null means that the expression is malformed. */
  private slot(kind: number): ExpressionSyntax | undefined | null {
    return this.take(kind) ? (this.expression() ?? null) : undefined;
  }
  private component(first: number, componentKind: ComponentKind, before?: Storage) {
    const named = this.kind() === Kind.Identifier ? this.next++ : undefined;
    const parameters = this.kind() === HASH ? this.parameters() : none;
    const open = this.next;
    if (!parameters || !this.take(OPEN)) return;
    const body = this.items(CLOSE);
    if (!body) return;
    const close = this.next++;
    const after = storages.get(this.kind());
    if (after) this.next++;
    const storage = before ?? after;
    const instances =
      this.kind() === SEMI ? none : this.instances({ componentKind, storage, type: named });
    if (!instances || (named === undefined && !instances.length) || !this.take(SEMI)) return;
    const { starts, ends } = this.tokens;
    const range = this.span(first, this.next - 1);
    const node: SyntaxNode = {
      documentId: this.documentId,
      range,
      nameRange: named === undefined ? undefined : this.span(named, named),
      bodyRange: this.range(ends[open] ?? 0, starts[close] ?? 0),
      recovered: this.issues.any(range),
      children: body.length ? this.list(body.concat(instances)) : instances,
      kind: "component",
      componentKind,
      name: named === undefined ? undefined : unescape(this.tokens.image(named)),
      anonymous: named === undefined,
      storage,
      parameters,
      body: this.list(body),
      instances,
    };
    return this.finish(node);
  }
  private parameters(): readonly ParameterSyntax[] | undefined {
    const result: ParameterSyntax[] = [];
    this.next++;
    if (!this.take(LPAREN)) return;
    do {
      const first = this.next;
      if (!isWord(this.kind())) return;
      const unsigned = this.kind(1) === UNSIGNED;
      this.next += unsigned ? 2 : 1;
      const named = this.next;
      if (!this.take(Kind.Identifier)) return;
      const array = this.take(LBRACKET);
      if (array && !this.take(RBRACKET)) return;
      const value = this.slot(EQUALS);
      if (value === null) return;
      result.push(
        this.finish({
          name: unescape(this.tokens.image(named)),
          type: this.tokens.image(first) + (unsigned ? " unsigned" : "") + (array ? "[]" : ""),
          value,
          range: this.span(first, this.next - 1),
          nameRange: this.span(named, named),
          typeRange: this.span(first, named - 1),
        }),
      );
    } while (this.take(COMMA));
    if (this.take(RPAREN)) return this.list(result);
  }
  private arguments(): readonly ArgumentSyntax[] | undefined {
    const result: ArgumentSyntax[] = [];
    this.next++;
    if (!this.take(LPAREN)) return;
    do {
      const first = this.next;
      if (!this.take(DOT) || !this.take(Kind.Identifier) || !this.take(LPAREN)) return;
      const value = this.expression();
      if (!value || !this.take(RPAREN)) return;
      result.push(
        this.finish({
          name: unescape(this.tokens.image(first + 1)),
          value,
          range: this.span(first, this.next - 1),
        }),
      );
    } while (this.take(COMMA));
    if (this.take(RPAREN)) return this.list(result);
  }
  private explicit(into: SyntaxNode[], range: SourceRange, storage?: Storage): boolean {
    if (storage) this.next++;
    const alias = this.take(ALIAS) ? this.next : undefined;
    if (alias !== undefined && !this.take(Kind.Identifier)) return false;
    const type = this.next;
    if (!this.take(Kind.Identifier)) return false;
    return this.addAll(into, this.instances({ storage, alias, type }, range));
  }
  private instances(naming: Naming, enclosing?: SourceRange): readonly InstanceNode[] | undefined {
    const args = this.kind() === HASH ? this.arguments() : none;
    if (!args) return;
    const first = this.instance(naming, args, enclosing);
    if (!first) return;
    if (this.kind() !== COMMA) return this.list([first]);
    const result = [enclosing ? this.finish({ ...first, ...this.ownRange(first) }) : first];
    while (this.take(COMMA)) {
      const node = this.instance(naming, args);
      if (!node) return;
      result.push(node);
    }
    return this.list(result);
  }
  /** An instance that shares its statement with others covers only its own tokens. */
  private ownRange({ nameRange }: InstanceNode) {
    const range = this.range(nameRange?.start ?? 0, this.tokens.ends[this.next - 1] ?? 0);
    return { range, recovered: this.issues.any(range) };
  }
  private instance(naming: Naming, args: readonly ArgumentSyntax[], enclosing?: SourceRange) {
    const first = this.next;
    if (!this.take(Kind.Identifier)) return;
    const { componentKind, storage, type, alias } = naming;
    let dimensions: ExpressionSyntax[] | undefined, bitRange: InstanceNode["bitRange"];
    while (this.take(LBRACKET)) {
      const msb = this.expression();
      if (!msb) return;
      if (this.take(COLON)) {
        const lsb = this.expression();
        if (!lsb) return;
        bitRange = this.finish({ msb, lsb });
      } else (dimensions ??= []).push(msb);
      if (!this.take(RBRACKET)) return;
    }
    const reset = this.slot(EQUALS),
      address = this.slot(AT),
      stride = this.slot(STRIDE),
      alignment = this.slot(ALIGN);
    if (reset === null || address === null || stride === null || alignment === null) return;
    const range = enclosing ?? this.span(first, this.next - 1);
    const node: InstanceNode = {
      documentId: this.documentId,
      range,
      nameRange: this.span(first, first),
      bodyRange: undefined,
      recovered: this.issues.any(range),
      children: none,
      kind: "instance",
      name: unescape(this.tokens.image(first)),
      componentKind,
      typeName: type === undefined ? "" : unescape(this.tokens.image(type)),
      typeRange: type === undefined ? undefined : this.span(type, type),
      arguments: args,
      storage,
      dimensions: dimensions ? this.list(dimensions) : none,
      bitRange,
      bitWidth:
        componentKind === "field" || componentKind === "signal" ? dimensions?.[0] : undefined,
      reset,
      address,
      stride,
      alignment,
      alias: alias === undefined ? undefined : unescape(this.tokens.image(alias)),
      aliasRange: alias === undefined ? undefined : this.span(alias, alias),
    };
    return this.finish(node);
  }
  private assignment(range: SourceRange): AssignmentNode | undefined {
    const isDefault = this.take(DEFAULT);
    const modifier = modifiers.get(this.kind());
    if (modifier) this.next++;
    const first = this.next;
    if (!isWord(this.kind())) return;
    const left = this.kind(1) === EQUALS || this.kind(1) === SEMI ? undefined : this.reference();
    if (left && (left.kind !== "select" || left.operator !== "->")) return;
    if (!left) this.next = first + 1;
    const property = this.next - 1;
    const targetAst = left?.base,
      targetRange = targetAst?.range;
    const expression = this.slot(EQUALS);
    if (expression === null) return;
    const node: AssignmentNode = {
      documentId: this.documentId,
      range,
      nameRange: left?.nameRange ?? this.span(property, property),
      bodyRange: undefined,
      recovered: this.issues.any(range),
      children: none,
      kind: "assignment",
      dynamic: left !== undefined,
      default: isDefault,
      property: left?.name ?? unescape(this.tokens.image(property)),
      targetAst,
      targetRange,
      target: targetRange && targetName(this.tokens.text.slice(targetRange.start, targetRange.end)),
      modifier,
      expression,
    };
    return this.finish(node);
  }
}
