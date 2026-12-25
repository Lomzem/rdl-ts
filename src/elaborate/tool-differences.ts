import { int, type Session } from "./session.js";
import {
  ADDRESS_LIMIT,
  align,
  countOf,
  type Allocation,
  type Item,
  type OtherPlace,
} from "./allocation.js";
import { conflictIn } from "./overlap.js";
import type { BitPosition, ToolDifference } from "../source/index.js";
import type { RegisterMap, ToolPlace } from "../map/index.js";
import type { Draft } from "./types.js";

/** The first component that a cause moves, and the number of later ones that it also moves. */
interface Shift {
  readonly child: Pick<Item, "name" | "kind" | "syntax">;
  readonly difference: ToolDifference;
  later: number;
}
const hex = (n: bigint) => (n < ADDRESS_LIMIT ? "0x" + n.toString(16) : "more than 64 bits");
const textOf = (value: ToolDifference["own"]) =>
  typeof value === "bigint" ? hex(value) : `[${value.msb}:${value.lsb}]`;
function warn(run: Session, { child, difference, later }: Shift) {
  const { what, own, other = own } = difference;
  const field = child.kind === "field";
  const more = `${later} later ${field ? "field" : "component"}${later > 1 ? "s" : ""}`;
  run.differ(
    field ? "field.tool-dependent" : "address.tool-dependent",
    `The ${what} of '${child.name}' is ${textOf(own)}, but systemrdl-compiler gives ${textOf(other)}.` +
      (later ? ` ${more} ${later > 1 ? "shift" : "shifts"} with it.` : ""),
    child.syntax.range,
    difference,
  );
}
/** Gives one warning, because a new address for the first component can solve the later conflicts. */
function refuse(
  run: Session,
  container: string,
  items: readonly Item[],
  others: Parameters<typeof conflictIn>[1],
) {
  const conflict = conflictIn(items, others);
  if (!conflict) return;
  const { current, prior } = conflict,
    { name, syntax } = current.item,
    own = current.start;
  run.differ(
    "address.tool-dependent",
    `systemrdl-compiler refuses '${name}' at ${hex(own)}, because it ends '${prior.item.name}' at ${hex(prior.end)}.`,
    syntax.range,
    { path: `${container}.${name}`, what: "offset", own },
  );
}
/**
 * SystemRDL 2.0 ends an array at its last element, and a component at the highest end in it.
 * `systemrdl-compiler` ends an array after a full stride, and a component after the child with the
 * highest address. Warns where the distance between the two results changes, because the components
 * after that place move for the same reason. A component with an address of its own does not move,
 * and can be in the space that `systemrdl-compiler` gives to an array. Returns the other size.
 */
export function compareAddresses(
  run: Session,
  { path: container }: Draft,
  items: readonly Allocation[],
  { mode, canConflict }: { readonly mode: string; readonly canConflict: boolean },
) {
  const shifts: Shift[] = [];
  const pathOf = ({ name }: Item) => `${container}.${name}`;
  const others = new Map<Item, { start: bigint; end: bigint }>();
  let next = 0n,
    last = 0n,
    end = 0n,
    distance = 0n;
  let current: Shift | undefined;
  for (const { child, address, stride, least } of items) {
    const size = child.otherSize ?? child.size,
      step = stride ?? size,
      span = child.dimensions.length ? countOf(child) * step : size;
    const start = address ?? align(next, child, size, span, mode, least);
    if (!child.present || start - child.address === distance) {
      if (current && child.present) current.later++;
    } else {
      distance = start - child.address;
      const places = {
        path: pathOf(child),
        what: "offset",
        own: child.address,
        other: start,
      } as const;
      current = distance ? { child, difference: places, later: 0 } : undefined;
      if (current) shifts.push(current);
    }
    if (child.present && child.stride !== undefined && step !== child.stride) {
      const places = {
        path: pathOf(child),
        what: "stride",
        own: child.stride,
        other: step,
      } as const;
      shifts.push({ child, difference: places, later: 0 });
    }
    if (child.present && stride !== undefined && child.size <= stride && stride < size)
      run.differ(
        "address.tool-dependent",
        `systemrdl-compiler refuses '${child.name}', because its stride of ${hex(stride)} is smaller than the ${hex(size)} that it gives to an element.`,
        child.syntax.range,
        { path: pathOf(child), what: "stride", own: stride },
      );
    if (run.otherPlaces && (distance || (child.stride ?? step) !== step))
      run.otherPlaces.set(child, { offset: start, stride: child.stride && step });
    next = start + span;
    if (distance || span !== child.occupiedSize) others.set(child, { start, end: next });
    if (start < last) continue;
    last = start;
    end = next;
  }
  for (const shift of shifts) warn(run, shift);
  if (canConflict)
    refuse(
      run,
      container,
      items.map(({ child }) => child),
      others,
    );
  return end < ADDRESS_LIMIT ? end : ADDRESS_LIMIT;
}
function* registersOf(d: Draft): Generator<Draft> {
  for (const child of d.children)
    if (!child.present) continue;
    else if (child.kind === "reg") yield child;
    else if (child.kind !== "addrmap") yield* registersOf(child);
}
/**
 * SystemRDL 2.0 lets the first range of an address map set the bit order of all its registers.
 * `systemrdl-compiler` packs a register without such a range from bit 0. Expects an address map with
 * `msb0` from its first range, and gives one warning for it.
 */
export function comparePositions(run: Session, map: Draft) {
  let first: Shift | undefined;
  for (const { children } of registersOf(map)) {
    const fields = children.filter(({ kind }) => kind === "field");
    if (fields.some(({ plainRange: r }) => r && r.left !== r.right)) continue;
    let next = 0n;
    for (const child of fields) {
      const lsb = child.plainRange?.right ?? next,
        msb = child.plainRange?.left ?? next + int(child, "fieldwidth", 1n) - 1n;
      next = msb + 1n;
      if (!child.present || (lsb === child.lsb && msb === child.msb)) continue;
      run.otherPlaces?.set(child, { lsb, msb });
      if (first) first.later++;
      const [own, other] = [bitsOf(child), bitsOf({ lsb, msb })];
      first ??= { child, difference: { path: child.path, what: "position", own, other }, later: 0 };
    }
  }
  if (!first) return;
  // One warning speaks for the registers of several statements.
  if (map === run.top) run.crosses = true;
  warn(run, first);
}

/** The instances of a map that have another place, with their absolute addresses. */
export function placesOf(
  map: RegisterMap,
  roots: readonly Draft[],
  others: ReadonlyMap<Item, OtherPlace>,
): readonly ToolPlace[] {
  const places: ToolPlace[] = [];
  /** `isSpread` is true in an array with another stride, whose later elements move. */
  function visit(d: Draft, outer: { address: bigint; isSpread: boolean }) {
    if (!d.present) return;
    const place = others.get(d),
      instance = map.find(d.path);
    if (instance?.kind === "field" && place && "lsb" in place)
      places.push(Object.freeze({ instance, ...bitsOf(place) }));
    if (!instance || !("address" in instance)) return;
    const { offset, stride } =
      place && "offset" in place ? place : { offset: d.address, stride: d.stride };
    const address = outer.address + offset;
    if (outer.isSpread || address !== instance.address || stride !== d.stride)
      places.push(Object.freeze({ instance, address, ...(stride !== undefined && { stride }) }));
    const isSpread = outer.isSpread || stride !== d.stride;
    for (const child of d.children) visit(child, { address, isSpread });
  }
  for (const root of roots) visit(root, { address: 0n, isSpread: false });
  return Object.freeze(places);
}
function bitsOf({ lsb, msb }: { readonly lsb: bigint; readonly msb: bigint }): BitPosition {
  return { lsb: Number(lsb), msb: Number(msb) };
}
