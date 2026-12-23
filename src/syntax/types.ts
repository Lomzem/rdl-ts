import type { ComponentKind, Diagnostic, SourceRange } from "../source/index.js";
import type { ExpressionNode } from "./expr-ast.js";
export interface ExpressionSyntax {
  readonly text: string;
  readonly range: SourceRange;
  readonly ast: ExpressionNode | undefined;
  readonly diagnostics: readonly Diagnostic[];
}
export interface ParameterSyntax {
  readonly name: string;
  readonly type: string;
  readonly value?: ExpressionSyntax;
  readonly range: SourceRange;
  readonly nameRange?: SourceRange;
  readonly typeRange?: SourceRange;
}
export interface ArgumentSyntax {
  readonly name: string;
  readonly value: ExpressionSyntax;
  readonly range: SourceRange;
}
export type Storage = "external" | "internal";
export type Modifier = "posedge" | "negedge" | "bothedge" | "level" | "nonsticky";
interface Base {
  readonly documentId: string;
  readonly range: SourceRange;
  readonly recovered: boolean;
  readonly nameRange?: SourceRange;
  readonly bodyRange?: SourceRange;
  readonly children: readonly SyntaxNode[];
}
export interface ComponentNode extends Base {
  readonly kind: "component";
  readonly componentKind: ComponentKind;
  readonly name?: string;
  readonly anonymous: boolean;
  readonly parameters: readonly ParameterSyntax[];
  readonly body: readonly SyntaxNode[];
  readonly instances: readonly InstanceNode[];
  readonly storage?: Storage;
}
export interface InstanceNode extends Base {
  readonly kind: "instance";
  readonly name: string;
  readonly typeName: string;
  readonly typeRange?: SourceRange;
  readonly componentKind?: ComponentKind;
  readonly storage?: Storage;
  readonly arguments: readonly ArgumentSyntax[];
  readonly dimensions: readonly ExpressionSyntax[];
  readonly reset?: ExpressionSyntax;
  readonly address?: ExpressionSyntax;
  readonly stride?: ExpressionSyntax;
  readonly alignment?: ExpressionSyntax;
  readonly alias?: string;
  readonly aliasRange?: SourceRange;
  readonly bitRange?: { readonly msb: ExpressionSyntax; readonly lsb: ExpressionSyntax };
  readonly bitWidth?: ExpressionSyntax;
  readonly modifier?: Modifier;
}
export interface AssignmentNode extends Base {
  readonly kind: "assignment";
  readonly default: boolean;
  readonly dynamic: boolean;
  readonly target?: string;
  readonly targetRange?: SourceRange;
  readonly targetAst?: ExpressionNode;
  readonly property: string;
  readonly modifier?: Modifier;
  readonly expression?: ExpressionSyntax;
}
export interface PropertyDeclarationNode extends Base {
  readonly kind: "property";
  readonly name: string;
  readonly propertyType: string;
  readonly typeRange?: SourceRange;
  readonly components: readonly string[];
  readonly defaultExpression?: ExpressionSyntax;
  readonly constraint?: string;
  readonly attributes: readonly AssignmentNode[];
}
export interface EnumNode extends Base {
  readonly kind: "enum";
  readonly name: string;
  readonly members: readonly EnumMemberNode[];
}
export interface EnumMemberNode extends Base {
  readonly kind: "enumMember";
  readonly name: string;
  readonly value?: ExpressionSyntax;
  readonly properties: readonly SyntaxNode[];
}
export interface StructNode extends Base {
  readonly kind: "struct";
  readonly name: string;
  readonly abstract: boolean;
  readonly base?: string;
  readonly baseRange?: SourceRange;
  readonly members: readonly StructMemberNode[];
}
export interface StructMemberNode extends Base {
  readonly kind: "structMember";
  readonly name: string;
  readonly memberType: string;
  readonly typeRange?: SourceRange;
  readonly isArray: boolean;
}
export interface ConstraintNode extends Base {
  readonly kind: "constraint";
  readonly name?: string;
  readonly bodyText: string;
  readonly instances: readonly InstanceNode[];
}
export interface UnknownNode extends Base {
  readonly kind: "unknown";
  readonly text: string;
}
export type SyntaxNode =
  | ComponentNode
  | InstanceNode
  | AssignmentNode
  | PropertyDeclarationNode
  | EnumNode
  | EnumMemberNode
  | StructNode
  | StructMemberNode
  | ConstraintNode
  | UnknownNode;
export interface Comment {
  readonly text: string;
  readonly range: SourceRange;
}
export interface ParsedDocument {
  readonly id: string;
  readonly text: string;
  readonly nodes: readonly SyntaxNode[];
  readonly comments: readonly Comment[];
  readonly diagnostics: readonly Diagnostic[];
}
