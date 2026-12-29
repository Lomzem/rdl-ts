import type { ComponentKind, Limits, SourceRange } from "../source/index.js";
import type { SourceFile, IncludeBinding } from "../preprocess/index.js";
import type {
  AssignmentNode,
  ComponentNode,
  EnumNode,
  StructNode,
  InstanceNode,
  ExpressionNode,
} from "../syntax/index.js";
import type { EnumProperty, PropertyValue, FieldInstance } from "../map/index.js";
import type { Scope } from "./scope.js";
import type { Item, Placement } from "./allocation.js";
import type { Part } from "./parts.js";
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
}
export interface ElaborateInput {
  readonly files: readonly SourceFile[];
  readonly configuration: Configuration;
  readonly externalProperties?: readonly ExternalProperty[];
  readonly limits?: Partial<Limits>;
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
/** What an assignment needs to take effect. The reset of an instance has no node of its own. */
export type Assignment = Pick<AssignmentNode, "property" | "range" | "expression" | "modifier">;
export interface Write {
  readonly node: Assignment;
  readonly value: PropertyValue & { readonly state: "known" };
}
export interface Draft extends Item {
  readonly part: Part;
  path: string;
  name: string;
  kind: ComponentKind;
  declaration: ComponentNode;
  syntax: InstanceNode | ComponentNode;
  parent?: Draft;
  scope: Scope;
  children: readonly Draft[];
  properties: Record<string, PropertyValue>;
  /** Names of the properties that no longer hold their builtin value. */
  assigned: string[];
  typeName?: string;
  /** How many leading body items need no more work to bind their properties. */
  bound: number;
  /** True if the component has nothing left to bind, no dynamic assignments and no defaults. */
  settled: boolean;
  /** The positions from the source, if it gives a range. */
  plainRange?: { readonly left: bigint; readonly right: bigint };
  /** False if `ispresent` is false here or in an outer instance. Known after `inherit`. */
  present: boolean;
  external: boolean;
  /** What a regfile with a storage keyword makes of `external` for everything in it (12.2 f). */
  imposed?: boolean;
  alias?: string;
  primary?: Draft;
  interruptType?: FieldInstance["interruptType"];
  nonsticky?: boolean;
  /** The one of `sticky` and `stickybit` that the source sets for `systemrdl-compiler`. */
  otherStickiness?: string;
  /** Initializers and dynamic assignments use a scope outside the field body. */
  enumOverrides?: Partial<
    Record<EnumProperty, { readonly scope: Scope; readonly use: SourceRange }>
  >;
  /** The assignments to properties with rivals, in the order in which they take effect. */
  writes?: Write[];
  dimensions: readonly bigint[];
  placement: Placement;
  accessWidth: bigint;
  address: bigint;
  size: bigint;
  occupiedSize: bigint;
  otherSize?: bigint;
  stride?: bigint;
  lsb: bigint;
  msb: bigint;
}
