import { bitLength } from "../values/index.js";
import type { ComponentKind, SourceRange } from "../source/index.js";
import type { PropertyValue } from "../map/index.js";

/** What the source says about the place of an instance in its container. */
export interface Placement {
  readonly address?: bigint;
  readonly stride?: bigint;
  readonly alignment?: bigint;
}
export const unplaced: Placement = Object.freeze({});
/** What a container needs to know of an instance in it. */
export interface Item {
  readonly name: string;
  readonly kind: ComponentKind;
  readonly present: boolean;
  readonly alias?: string;
  readonly dimensions: readonly bigint[];
  readonly size: bigint;
  /** The size that `systemrdl-compiler` gives, if it differs. */
  readonly otherSize?: bigint;
  readonly accessWidth: bigint;
  readonly placement: Placement;
  readonly syntax: { readonly range: SourceRange };
  readonly children: readonly Member[];
  address: bigint;
  occupiedSize: bigint;
  stride?: bigint;
}
/** The offset and the stride of an instance in `systemrdl-compiler`, or the bits of a field. */
export type OtherPlace =
  | { readonly offset: bigint; readonly stride?: bigint }
  | { readonly lsb: bigint; readonly msb: bigint };
interface Member {
  readonly kind: ComponentKind;
  /** Absent if only present instances are in the list. */
  readonly present?: boolean;
  readonly properties: Readonly<Record<string, PropertyValue>>;
}
export interface Allocation {
  readonly child: Item;
  readonly address?: bigint;
  readonly stride?: bigint;
  /** The larger of `%=` and the alignment of the container. */
  readonly least: bigint;
}
/** The first address that needs more than 64 bits. */
export const ADDRESS_LIMIT = 1n << 64n;
export const power = (n: bigint) => n > 0n && (n & (n - 1n)) === 0n;
export function roundUp(n: bigint) {
  if (n <= 1n) return 1n;
  return power(n) ? n : 1n << BigInt(bitLength(n - 1n));
}
export const countOf = ({ dimensions }: Pick<Item, "dimensions">) =>
  dimensions.reduce((a, b) => a * b, 1n);
export function spanOf(d: Item, size: bigint, stride = size) {
  return (countOf(d) - 1n) * stride + size;
}
function boundary(d: Item, size: bigint, span: bigint, mode: string) {
  if (mode === "compact") return d.kind === "reg" ? d.accessWidth / 8n : 1n;
  return roundUp(mode === "fullalign" && d.dimensions.length ? span : size);
}
/** The first address from `next` on that fits an instance. */
export function align(
  next: bigint,
  d: Item,
  size: bigint,
  span: bigint,
  mode: string,
  least: bigint,
) {
  const own = boundary(d, size, span, mode);
  const unit = own > least ? own : least;
  return unit > 0n ? ((next + unit - 1n) / unit) * unit : next;
}
