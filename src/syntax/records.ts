import type { CstNode, IToken } from "chevrotain";
import type { SourceRange, Diagnostic, ComponentKind } from "../source/index.js";
import type {
  SyntaxNode,
  AssignmentNode,
  ExpressionSyntax,
  InstanceNode,
  ArgumentSyntax,
  ParameterSyntax,
  Modifier,
  Storage,
  PropertyDeclarationNode,
  StructMemberNode,
  EnumMemberNode,
} from "./types.js";
import { ExpressionBuilder } from "./expr-ast.js";
import { nodes, token, child, endOf, firstToken, hasRecovery, span, unescape } from "./cst.js";
const kinds: ComponentKind[] = ["reg", "regfile", "addrmap", "field", "signal", "mem"];
const modifiers: Modifier[] = ["level", "posedge", "negedge", "bothedge", "nonsticky"];
function storage(node: CstNode): Storage | undefined {
  const mode = firstToken(child(node, "storage"))?.image;
  if (mode === "external" || mode === "internal") return mode;
}
function name(node: CstNode, key = "name") {
  return unescape(token(node, key)?.image ?? "");
}
function clean(text: string) {
  return text
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export class Records {
  private readonly issues: Diagnostic[];
  private readonly builder: ExpressionBuilder;
  constructor(
    private readonly text: string,
    private readonly documentId: string,
    private readonly diagnostics: Diagnostic[],
  ) {
    this.builder = new ExpressionBuilder(documentId);
    this.issues = diagnostics.slice().sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0));
  }
  private issuesIn(range: SourceRange, firstOnly = false) {
    let low = 0,
      high = this.issues.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if ((this.issues[mid]?.range?.start ?? 0) < range.start) low = mid + 1;
      else high = mid;
    }
    const result: Diagnostic[] = [];
    for (let i = low; i < this.issues.length; i++) {
      const d = this.issues[i];
      if (!d?.range || d.range.start >= range.end) break;
      result.push(d);
      if (firstOnly) break;
    }
    return result;
  }
  private span(node: CstNode) {
    return span(node, this.documentId);
  }
  private tokenRange(t?: IToken) {
    if (t && !t.isInsertedInRecovery && Number.isFinite(t.startOffset))
      return { documentId: this.documentId, start: t.startOffset, end: endOf(t) };
  }
  private raw(node?: CstNode) {
    if (!node) return "";
    const { start, end } = this.span(node);
    return this.text.slice(start, end);
  }
  private expression(node?: CstNode): ExpressionSyntax | undefined {
    if (!node) return;
    const range = this.span(node),
      diagnostics = this.issuesIn(range);
    const ast = hasRecovery(node) || diagnostics.length ? undefined : this.builder.build(node);
    if (!ast && !diagnostics.length) {
      const d: Diagnostic = {
        code: "syntax.expression",
        message: "Expected a complete expression.",
        severity: "error",
        phase: "syntax",
        range,
      };
      diagnostics.push(d);
      this.diagnostics.push(d);
    }
    return { range, text: this.raw(node), ast, diagnostics };
  }
  private base(node: CstNode, range = this.span(node), t = token(node, "name")) {
    const open = this.tokenRange(token(node, "LBrace")),
      close = this.tokenRange(token(node, "RBrace"));
    const bodyRange = open && close ? { ...open, start: open.end, end: close.start } : undefined;
    return {
      documentId: this.documentId,
      range,
      nameRange: this.tokenRange(t),
      bodyRange,
      recovered: hasRecovery(node) || this.issuesIn(range, true).length > 0,
      children: [],
    };
  }
  private parameters(node: CstNode): ParameterSyntax[] {
    const list = child(node, "parameterList");
    if (!list) return [];
    return nodes(list, "parameter").map((p) => {
      const type = child(p, "dataType");
      return {
        name: name(p),
        type: clean(this.raw(type)) + (token(p, "LBracket") ? "[]" : ""),
        value: this.expression(child(p, "expression")),
        range: this.span(p),
        nameRange: this.tokenRange(token(p, "name")),
        typeRange: type && this.span(type),
      };
    });
  }
  private arguments(list: CstNode): ArgumentSyntax[] {
    const args = child(list, "argumentList");
    if (!args) return [];
    return nodes(args, "argument").flatMap((a) => {
      const value = this.expression(child(a, "expression"));
      return value ? [{ name: name(a), value, range: this.span(a) }] : [];
    });
  }
  private instances(
    node: CstNode,
    componentKind?: ComponentKind,
    enclosing?: SourceRange,
  ): InstanceNode[] {
    const list = child(node, "instanceList");
    if (!list) return [];
    const entries = nodes(list, "instance"),
      args = this.arguments(list),
      type = token(node, enclosing ? "type" : "name");
    return entries.map((entry) => {
      const dimensions: ExpressionSyntax[] = [];
      let bitRange: InstanceNode["bitRange"];
      for (const dim of nodes(entry, "dimension")) {
        const msb = this.expression(child(dim, "left")),
          lsb = this.expression(child(dim, "right"));
        if (msb && lsb) bitRange = { msb, lsb };
        else if (msb) dimensions.push(msb);
      }
      const isBit = componentKind === "field" || componentKind === "signal";
      return {
        ...this.base(entry, entries.length === 1 ? enclosing : undefined),
        kind: "instance",
        name: name(entry),
        componentKind,
        typeName: unescape(type?.image ?? ""),
        typeRange: this.tokenRange(type),
        arguments: args,
        storage: storage(node),
        dimensions,
        bitRange,
        bitWidth: isBit ? dimensions[0] : undefined,
        reset: this.expression(child(entry, "reset")),
        address: this.expression(child(entry, "address")),
        stride: this.expression(child(entry, "stride")),
        alignment: this.expression(child(entry, "alignment")),
        alias: name(node, "alias") || undefined,
        aliasRange: this.tokenRange(token(node, "alias")),
      };
    });
  }
  items(parent: CstNode): SyntaxNode[] {
    const result: SyntaxNode[] = [];
    for (const item of nodes(parent, "item")) {
      const statement = child(item, "statement");
      const node =
        statement &&
        Object.values(statement.children)
          .flat()
          .find((e): e is CstNode => "children" in e);
      const previous = this.diagnostics.length;
      const decoded = node ? this.decode(node, this.span(item)) : [];
      const recovered =
        hasRecovery(item) || this.diagnostics.slice(previous).some((d) => d.severity === "error");
      if (!decoded.length)
        result.push({ ...this.base(item), kind: "unknown", text: this.raw(item), recovered: true });
      for (const record of decoded)
        result.push(recovered ? { ...record, recovered: true } : record);
    }
    return result;
  }
  private decode(node: CstNode, range: SourceRange): SyntaxNode[] {
    const base = this.base(node, range),
      id = name(node);
    switch (node.name) {
      case "componentDefinition": {
        return this.component(node, range);
      }
      case "explicitInstance":
        return this.instances(node, undefined, range);
      case "assignment":
        return [this.assignment(node, range)];
      case "propertyDefinition":
        return [this.property(node, range)];
      case "enumDefinition": {
        const members = nodes(node, "enumMember").map((m): EnumMemberNode => {
          const body = child(m, "memberProperties"),
            properties = body ? this.items(body) : [];
          return {
            ...this.base(m),
            bodyRange: body && this.base(body).bodyRange,
            kind: "enumMember",
            name: name(m),
            value: this.expression(child(m, "expression")),
            properties,
            children: properties,
          };
        });
        return [{ ...base, kind: "enum", name: id, members, children: members }];
      }
      case "structDefinition": {
        const members = nodes(node, "member").map((m): StructMemberNode => {
          const type = child(m, "dataType");
          return {
            ...this.base(m),
            kind: "structMember",
            name: name(m),
            memberType: clean(this.raw(type)),
            typeRange: type && this.span(type),
            isArray: !!token(m, "LBracket"),
          };
        });
        return [
          {
            ...base,
            kind: "struct",
            name: id,
            abstract: !!token(node, "Abstract"),
            base: name(node, "base") || undefined,
            baseRange: this.tokenRange(token(node, "base")),
            members,
            children: members,
          },
        ];
      }
      case "constraintDefinition": {
        this.diagnostics.push({
          code: "unsupported.constraints",
          message: "Constraint semantics are unsupported.",
          severity: "warning",
          phase: "syntax",
          range,
        });
        const body = child(node, "opaqueBody"),
          instances = this.instances(node);
        return [
          {
            ...base,
            kind: "constraint",
            name: id || undefined,
            bodyText: this.raw(body).slice(1, -1),
            bodyRange: body && this.base(body).bodyRange,
            instances,
            children: instances,
          },
        ];
      }
      default:
        return [];
    }
  }
  private component(node: CstNode, range: SourceRange): SyntaxNode[] {
    const id = name(node),
      base = this.base(node, range);
    const image = firstToken(child(node, "componentKind"))?.image;
    const componentKind = kinds.find((k) => k === image);
    if (!componentKind) return [];
    const body = this.items(node),
      instances = this.instances(node, componentKind);
    const missing = !id && !instances.length;
    if (missing)
      this.diagnostics.push({
        code: "syntax.anonymous-instance",
        message: "An anonymous component requires an instance.",
        severity: "error",
        phase: "syntax",
        range,
      });
    return [
      {
        ...base,
        kind: "component",
        componentKind,
        name: id || undefined,
        anonymous: !id,
        storage: storage(node),
        parameters: this.parameters(node),
        body,
        instances,
        children: [...body, ...instances],
        recovered: base.recovered || missing,
      },
    ];
  }
  private property(node: CstNode, range: SourceRange): PropertyDeclarationNode {
    let propertyType = "",
      typeRange: SourceRange | undefined,
      constraint: string | undefined,
      defaultExpression: ExpressionSyntax | undefined,
      components: string[] = [];
    const attributes = nodes(node, "propertyAttribute").map((attr): AssignmentNode => {
      const property = name(attr),
        expression = this.expression(child(attr, "expression"));
      if (property === "type") {
        const type = child(attr, "dataType");
        propertyType = clean(this.raw(type)) + (token(attr, "LBracket") ? "[]" : "");
        typeRange = type && this.span(type);
      }
      if (property === "component")
        components = clean(expression?.text ?? "")
          .split("|")
          .map((c) => c.trim());
      if (property === "constraint") constraint = expression?.text;
      if (property === "default") defaultExpression = expression;
      return {
        ...this.base(attr),
        kind: "assignment",
        property,
        default: false,
        dynamic: false,
        expression,
      };
    });
    return {
      ...this.base(node, range),
      kind: "property",
      name: name(node),
      propertyType,
      typeRange,
      components,
      defaultExpression,
      constraint,
      attributes,
      children: attributes,
    };
  }
  private assignment(node: CstNode, range: SourceRange): AssignmentNode {
    const left = child(node, "left");
    const ref = this.builder.build(left);
    const dynamic = ref?.kind === "select" && ref.operator === "->";
    const targetAst = dynamic ? ref.base : undefined,
      targetRange = targetAst?.range;
    const first = left && child(left, "segment");
    const propertyToken = dynamic && left ? token(left, "property") : first && token(first, "Word");
    const modifier = firstToken(child(node, "modifier"))?.image;
    const invalid = !dynamic && left && this.raw(left) !== propertyToken?.image;
    if (invalid)
      this.diagnostics.push({
        code: "syntax.assignment-target",
        phase: "syntax",
        severity: "error",
        range,
        message: "Expected a property or an instance followed by -> and a property.",
      });
    const base = this.base(node, range, propertyToken);
    return {
      ...base,
      kind: "assignment",
      dynamic,
      default: !!token(node, "Default"),
      property: unescape(propertyToken?.image ?? ""),
      targetAst,
      targetRange,
      target: targetRange
        ? clean(this.text.slice(targetRange.start, targetRange.end)).replace(/[\s\\]/gu, "")
        : undefined,
      modifier: modifiers.find((m) => m === modifier),
      expression: this.expression(child(node, "expression")),
      recovered: base.recovered || !!invalid,
    };
  }
}
