import type { ExpressionNode } from "../syntax/index.js";
import type { SourceRange } from "../source/index.js";
import { reservedEnumValue, isReservedEnumType } from "./scalars.js";
export interface ExpressionReference {
  readonly name: string;
  readonly range: SourceRange;
  readonly kind: "identifier" | "member" | "property" | "type" | "struct";
  /** For the member of a named type, the type and the expression with both. */
  readonly of?: { readonly name: string; readonly range: SourceRange };
}
export function collectExpressionReferences(expr: ExpressionNode): readonly ExpressionReference[] {
  const refs: ExpressionReference[] = [];
  const pending = [expr];
  while (pending.length) {
    const node = pending.pop();
    if (!node) break;
    switch (node.kind) {
      case "boolean":
      case "number":
      case "string":
        break;
      case "identifier":
        if (node.escaped || !reservedEnumValue(node.name))
          refs.push({ kind: "identifier", name: node.name, range: node.range });
        break;
      case "select": {
        const { base, name, range } = node;
        const type = node.operator === "::" && base.kind === "identifier" ? base : undefined;
        if (type) refs.push({ kind: "type", name: type.name, range: type.range });
        else pending.push(base);
        refs.push({
          kind: node.operator === "->" ? "property" : "member",
          name,
          range: node.nameRange,
          ...(type && { of: { name: type.name, range } }),
        });
        break;
      }
      case "index":
        pending.push(node.index, node.base);
        if (node.endIndex) pending.push(node.endIndex);
        break;
      case "struct":
        refs.push({ kind: "struct", name: node.typeName, range: node.typeRange });
        for (const entry of node.entries) {
          refs.push({ kind: "member", name: entry.name, range: entry.range });
          pending.push(entry.value);
        }
        break;
      case "array":
      case "concat":
        for (const element of node.elements) pending.push(element);
        break;
      case "parenthesized":
        pending.push(node.expression);
        break;
      case "unary":
        pending.push(node.operand);
        break;
      case "binary":
        pending.push(node.right, node.left);
        break;
      case "conditional":
        pending.push(node.alternate, node.consequent, node.condition);
        break;
      case "cast":
        pending.push(node.operand);
        if (
          node.target.kind !== "identifier" ||
          node.target.escaped ||
          (!isReservedEnumType(node.target.name) &&
            !["longint", "longint unsigned", "boolean", "bit", "string"].includes(node.target.name))
        )
          pending.push(node.target);
        break;
      case "replication":
        pending.push(node.value, node.count);
        break;
    }
  }
  return refs.sort((a, b) => a.range.start - b.range.start);
}
