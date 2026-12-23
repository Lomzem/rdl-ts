import type { ComponentKind, Limits, SourceRange } from "../source/index.js";
import type { SourceFile, IncludeBinding } from "../preprocess/index.js";
import type {
  AssignmentNode,
  ComponentNode,
  EnumNode,
  StructNode,
  InstanceNode,
  ExpressionNode,
  ParsedDocument,
} from "../syntax/index.js";
import type { RdlValue, PropertyValue, FieldInstance, EnumDefinition } from "../map/index.js";
export interface Configuration {
  readonly id: string;
  readonly roots: readonly string[];
  readonly top?: string;
  readonly macros?: Readonly<Record<string, string>>;
  readonly parameters?: Readonly<Record<string, string>>;
  readonly includes?: readonly IncludeBinding[];
}
export interface ExternalProperty {
  readonly name: string;
  readonly type: string;
  readonly components: readonly (ComponentKind | "all" | "constraint")[];
  readonly default?: string;
  readonly constraint?: "componentwidth";
  readonly origin: string;
}
export interface ElaborateInput {
  readonly files: readonly SourceFile[];
  readonly configuration: Configuration;
  readonly externalProperties?: readonly ExternalProperty[];
  readonly limits?: Partial<Limits>;
  readonly parsed?: ReadonlyMap<string, ParsedDocument>;
}
export interface Udp {
  name: string;
  type: string;
  components: readonly string[];
  constraint?: string;
  range?: SourceRange;
  typeRange?: SourceRange;
  default?: ExpressionNode;
  scope: Scope;
}
export type Declaration = ComponentNode | EnumNode | StructNode;
export interface Binding {
  node: Declaration;
  scope: Scope;
}
export interface Scope {
  parent?: Scope;
  owner?: Draft;
  types: Map<string, Binding>;
  anonymous: Map<string, Binding>;
  instances: Map<string, InstanceNode>;
  parameters: Map<string, RdlValue>;
  defaults: Map<string, { node: AssignmentNode; scope: Scope }>;
  enums: Map<string, EnumDefinition>;
}
export interface Draft {
  path: string;
  name: string;
  kind: ComponentKind;
  declaration: ComponentNode;
  syntax: InstanceNode | ComponentNode;
  parent?: Draft;
  scope: Scope;
  children: Draft[];
  properties: Record<string, PropertyValue>;
  external: boolean;
  alias?: string;
  primary?: Draft;
  interruptType?: FieldInstance["interruptType"];
  nonsticky?: boolean;
  dimensions: bigint[];
  address: bigint;
  size: bigint;
  occupiedSize: bigint;
  stride?: bigint;
  lsb: bigint;
  msb: bigint;
}
