import type {
  EnumMemberValue,
  FieldInstance,
  Instance,
  PropertyValue,
  AddressableInstance,
} from "../map/index.js";

/**
 * The class of a change, from the least to the most strict.
 *
 * - `documentation`: names, descriptions, folders, other text, and fields that only mark reserved bits.
 * - `additive`: something new that leaves the rest as it was.
 * - `renamed`: generated symbols change, but the hardware does not.
 * - `behaviour`: the hardware acts differently, but software can use each part as before.
 * - `unknown`: a value is not available, so the change can have any other class.
 * - `breaking`: software for the old map can fail.
 */
export type Impact =
  | "documentation"
  | "additive"
  | "renamed"
  | "behaviour"
  | "unknown"
  | "breaking";

export interface BitRange {
  readonly lsb: number;
  readonly msb: number;
}
interface Values<Kind extends string, Value> {
  readonly kind: Kind;
  readonly before: Value;
  readonly after: Value;
  readonly impact: Impact;
}
/**
 * One value that differs. `parent` holds the paths of the two containers, or `""` for the top. `bits` means that existing
 * bits of a field moved or are gone. `resized` means that they did not, but the field has more bits.
 * `name` is the name of the instance. The property `name` is its title and has the kind `property`.
 * `folder` is the user property `doc_group`.
 */
export type Difference =
  | Values<"name" | "parent", string>
  | Values<"address" | "regWidth" | "accessWidth" | "memWidth" | "memEntries", bigint>
  | Values<"stride", bigint | undefined>
  | Values<"dimensions", readonly bigint[]>
  | Values<"bits" | "resized", BitRange>
  | Values<"signalWidth", number>
  | Values<"external" | "virtual", boolean>
  | Values<"aliasTarget", string | undefined>
  | Values<"interruptType", FieldInstance["interruptType"]>
  | Values<"enumMember", EnumMemberValue | undefined>
  | Values<"folder", PropertyValue | undefined>
  | (Values<"property", PropertyValue | undefined> & { readonly name: string });

/** Every instance except a field. An array is one instance. */
export type ComponentInstance = Exclude<Instance, FieldInstance>;

/**
 * `inferred` means that the two instances have different paths. They have equal content, or each is
 * the only top address map. For a field, only its own name counts, because its register is a pair.
 */
export interface InstancePair<T extends Instance> {
  readonly before: T;
  readonly after: T;
  readonly inferred: boolean;
}
export interface AddedInstance<T extends Instance> {
  readonly status: "added";
  readonly before?: undefined;
  readonly after: T;
  readonly impact: Impact;
}
export interface RemovedInstance<T extends Instance> {
  readonly status: "removed";
  readonly before: T;
  readonly after?: undefined;
  readonly impact: Impact;
}
/** An instance of one map, when the other map is incomplete and does not contain it. */
export type UndeterminedInstance<T extends Instance> = {
  readonly status: "undetermined";
  readonly impact: Impact;
} & (
  | { readonly before: T; readonly after?: undefined }
  | { readonly before?: undefined; readonly after: T }
);
export interface ChangedInstance<T extends Instance> extends InstancePair<T> {
  readonly status: "changed";
  readonly differences: readonly Difference[];
  /** The strictest impact of the differences, and of the fields if there are any. */
  readonly impact: Impact;
}
export type FieldChange =
  | AddedInstance<FieldInstance>
  | RemovedInstance<FieldInstance>
  | UndeterminedInstance<FieldInstance>
  | ChangedInstance<FieldInstance>;
export interface ChangedComponent extends ChangedInstance<ComponentInstance> {
  readonly fields: readonly FieldChange[];
}
/**
 * Two or more instances that only moved, all by `delta`, with no instance between them that moved
 * by a different distance.
 */
export interface AddressShift {
  readonly status: "shifted";
  readonly delta: bigint;
  readonly members: readonly InstancePair<AddressableInstance>[];
  readonly impact: Impact;
}
export type ComponentChange =
  | AddedInstance<ComponentInstance>
  | RemovedInstance<ComponentInstance>
  | UndeterminedInstance<ComponentInstance>
  | ChangedComponent
  | AddressShift;
export interface MapComparison {
  /**
   * What it means that an instance of either map is not in `changes`. It is `unknown` if a map is
   * incomplete, because such a map can hold wrong values or miss instances.
   */
  readonly unlisted: "unchanged" | "unknown";
  /** Each changed component once, in the order of the new map. Removed ones follow their siblings. */
  readonly changes: readonly ComponentChange[];
  /** The number of components of each class. Each member of a shift counts. Fields do not. */
  readonly counts: Readonly<Record<Impact, number>>;
}
