import { bitLength } from "../values/index.js";
import { int } from "./session.js";
import type { Draft } from "./types.js";

export interface BitOrder {
  readonly msb0: boolean;
  /** True if no property sets the order. */
  readonly inferred: boolean;
}
/** What the source says about the place of an instance. */
export interface Allocation {
  readonly child: Draft;
  readonly address?: bigint;
  readonly stride?: bigint;
  /** The larger of `%=` and the alignment of the container. */
  readonly least: bigint;
}
export const power = (n: bigint) => n > 0n && (n & (n - 1n)) === 0n;
export function roundUp(n: bigint) {
  return n <= 1n ? 1n : 1n << BigInt(bitLength(n - 1n));
}
export const countOf = ({ dimensions }: Draft) => dimensions.reduce((a, b) => a * b, 1n);
/** The bytes from the start of the first element to the end of the last one. */
export function spanOf(d: Draft, size: bigint, stride = size) {
  return (countOf(d) - 1n) * stride + size;
}
function boundary(d: Draft, size: bigint, span: bigint, mode: string) {
  if (mode === "compact") return d.kind === "reg" ? int(d, "accesswidth") / 8n : 1n;
  return roundUp(mode === "fullalign" && d.dimensions.length ? span : size);
}
/** The first address from `next` on that fits an instance. */
export function align(
  next: bigint,
  d: Draft,
  size: bigint,
  span: bigint,
  mode: string,
  least: bigint,
) {
  const own = boundary(d, size, span, mode);
  const unit = own > least ? own : least;
  return unit > 0n ? ((next + unit - 1n) / unit) * unit : next;
}
