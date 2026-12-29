import type { SourceProvenance, SourceRange, Diagnostic, CoverageGap } from "../source/index.js";
import type { RdlValue, EnumMemberValue } from "../values/index.js";
export type PropertyOrigin = "builtin" | "default" | "assignment" | "dynamic" | "derived";
export type PropertyValue =
  | {
      readonly state: "known";
      readonly value: RdlValue;
      readonly origin: PropertyOrigin;
    }
  | { readonly state: "unset" }
  | { readonly state: "unavailable"; readonly reason: string };
export interface EnumDefinition {
  readonly name: string;
  readonly members: readonly EnumMemberValue[];
}
export interface EnumDeclaration {
  readonly name: string;
  /** Where the declaration has the name. It is the `definition` of each reference to the enum. */
  readonly nameRange: SourceRange;
  /** Where the declaration is, with all its members. */
  readonly source: SourceProvenance;
}
/** An enum that one place of the source can name. */
export interface VisibleEnum extends EnumDeclaration {
  readonly definition: EnumDefinition;
}
/** A direct reference to an enum member in the effective reset. */
export interface ResetMember {
  readonly type: string;
  readonly name: string;
  /** The name of the enum declaration, as in SymbolReference.definition. */
  readonly definition: SourceRange;
}
interface Base {
  readonly name: string;
  readonly path: string;
  readonly typeName?: string;
  readonly external: boolean;
  readonly dimensions: readonly bigint[];
  readonly properties: Readonly<Record<string, PropertyValue>>;
  readonly parameters: Readonly<Record<string, RdlValue>>;
  readonly enums: Readonly<Record<string, EnumDefinition>>;
  readonly children: readonly Instance[];
}
interface Addressable extends Base {
  readonly address: bigint;
  readonly size: bigint;
  readonly occupiedSize: bigint;
  readonly stride?: bigint;
  /** The value of `%=` for this instance. The property `alignment` is about the instances in it. */
  readonly alignment?: bigint;
  /** Whether the source gives the address with `@`. If not, the layout rules do. */
  readonly explicitAddress: boolean;
  /** Whether the source gives the stride with `+=`. If not, it is the size of one element. */
  readonly explicitStride: boolean;
}
interface Container extends Addressable {
  /**
   * The width of a new register at the end of the body, if the register does not give one. Absent
   * if the default there has no usable value.
   */
  readonly defaultRegWidth?: number;
}
export interface AddrmapInstance extends Container {
  readonly kind: "addrmap";
}
export interface RegfileInstance extends Container {
  readonly kind: "regfile";
}
export interface RegInstance extends Addressable {
  readonly kind: "reg";
  readonly regWidth: number;
  readonly accessWidth: number;
  readonly virtual: boolean;
  readonly aliasTarget?: string;
}
export interface MemInstance extends Container {
  readonly kind: "mem";
  readonly memEntries: bigint;
  readonly memWidth: number;
}
export interface SignalInstance extends Base {
  readonly kind: "signal";
  readonly signalWidth: number;
}
export interface FieldInstance extends Base {
  readonly kind: "field";
  readonly lsb: number;
  readonly msb: number;
  readonly width: number;
  readonly reset?: bigint;
  readonly interruptType?: "posedge" | "negedge" | "bothedge" | "level";
}
export type AddressableInstance = AddrmapInstance | RegfileInstance | RegInstance | MemInstance;
export type Instance = AddressableInstance | FieldInstance | SignalInstance;
export interface AddressHit {
  readonly instance: AddressableInstance;
  readonly indices: readonly bigint[];
  readonly offset: bigint;
}
export interface MapInput {
  readonly complete: boolean;
  readonly roots: readonly Instance[];
}
export type EnumProperty = "encode" | "reset";
export interface RegisterMap extends MapInput {
  find(path: string): Instance | undefined;
  at(address: bigint): readonly AddressHit[];
  walk(): Iterable<Instance>;
  registers(): Iterable<RegInstance>;
  fields(): Iterable<FieldInstance>;
  parentOf(instance: Instance): Instance | undefined;
  /** Where the source declares an instance of this map. */
  source(instance: Instance): SourceProvenance | undefined;
  /** Where the source declares the component of an instance of this map. */
  definition(instance: Instance): SourceProvenance | undefined;
  /** Where the source sets the effective property of an instance of this map. */
  propertySource(instance: Instance, name: string): SourceProvenance | undefined;
  /**
   * The enums visible at the effective assignment to `property` (default `encode`), innermost
   * body first. An instance initializer counts as a reset assignment. With only a default or no
   * assignment, the place is the end of the field body.
   */
  enumsFor(field: FieldInstance, property?: EnumProperty): readonly VisibleEnum[] | undefined;
  /**
   * The direct enum member that supplies the reset. Parentheses and one lossless
   * `bit`, `longint`, or `longint unsigned` cast preserve the link.
   */
  resetMember(field: FieldInstance): ResetMember | undefined;
  effectiveProperty(instance: Instance, name: string): PropertyValue | undefined;
}
export interface SymbolReference {
  readonly provenance?: SourceProvenance;
  readonly name: string;
  readonly definition: SourceRange;
  readonly range: SourceRange;
  readonly generated?: boolean;
}
export interface TopSelection {
  readonly name: string;
  readonly definition: SourceProvenance;
}
interface Report {
  readonly diagnostics: readonly Diagnostic[];
  readonly topSelection?: TopSelection;
  /**
   * Every enum of the preprocessed source, in its order, also in a type without an instance.
   * Computed when it is read, without the work that `references` needs.
   */
  readonly enums: readonly EnumDeclaration[];
}
/** An instance with the place that `systemrdl-compiler` gives it, in the form of the map. */
export type ToolPlace =
  | {
      readonly instance: AddressableInstance;
      readonly address: bigint;
      readonly stride?: bigint;
    }
  | { readonly instance: FieldInstance; readonly lsb: number; readonly msb: number };
interface WithMap extends Report {
  readonly map: RegisterMap;
  readonly references: readonly SymbolReference[];
  /**
   * Each instance with another place in `systemrdl-compiler`, also if only a later element of an
   * outer array has one. Computed when it is read, and only if a diagnostic has a `toolDifference`.
   */
  readonly toolPlaces: readonly ToolPlace[];
}
export type Analysis =
  | (WithMap & { readonly status: "valid" })
  | (WithMap & { readonly status: "partial"; readonly gaps: readonly CoverageGap[] })
  | (Report & { readonly status: "failed"; readonly gaps: readonly CoverageGap[] });
