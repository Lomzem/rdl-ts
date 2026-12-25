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
}
export interface AddrmapInstance extends Addressable {
  readonly kind: "addrmap";
}
export interface RegfileInstance extends Addressable {
  readonly kind: "regfile";
}
export interface RegInstance extends Addressable {
  readonly kind: "reg";
  readonly regWidth: number;
  readonly accessWidth: number;
  readonly virtual: boolean;
  readonly aliasTarget?: string;
}
export interface MemInstance extends Addressable {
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
