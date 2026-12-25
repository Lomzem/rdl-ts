import { int, type Session } from "./session.js";
import { ADDRESS_LIMIT, align, countOf, type Allocation, type Item } from "./allocation.js";
import { conflictIn } from "./overlap.js";
import type { Draft } from "./types.js";

/** The first component that a cause moves, and the number of later ones that it also moves. */
interface Shift {
  readonly child: Pick<Item, "name" | "kind" | "syntax">;
  readonly what: "offset" | "stride" | "position";
  readonly own: string;
  readonly other: string;
  later: number;
}
const hex = (n: bigint) => (n < ADDRESS_LIMIT ? "0x" + n.toString(16) : "more than 64 bits");
function warn(run: Session, { child, what, own, other, later }: Shift) {
  const field = child.kind === "field";
  const more = `${later} later ${field ? "field" : "component"}${later > 1 ? "s" : ""}`;
  run.warn(
    field ? "field.tool-dependent" : "address.tool-dependent",
    `The ${what} of '${child.name}' is ${own}, but systemrdl-compiler gives ${other}.` +
      (later ? ` ${more} ${later > 1 ? "shift" : "shifts"} with it.` : ""),
    child.syntax,
  );
}
/** Gives one warning, because a new address for the first component can solve the later conflicts. */
function refuse(run: Session, items: readonly Item[], others: Parameters<typeof conflictIn>[1]) {
  const conflict = conflictIn(items, others);
  if (!conflict) return;
  const { current, prior } = conflict;
  run.warn(
    "address.tool-dependent",
    `systemrdl-compiler refuses '${current.item.name}' at ${hex(current.start)}, because it ends '${prior.item.name}' at ${hex(prior.end)}.`,
    current.item.syntax,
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
  items: readonly Allocation[],
  mode: string,
  canConflict: boolean,
) {
  const shifts: Shift[] = [];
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
      const places = { own: hex(child.address), other: hex(start) };
      current = distance ? { child, what: "offset", ...places, later: 0 } : undefined;
      if (current) shifts.push(current);
    }
    if (child.present && child.stride !== undefined && step !== child.stride)
      shifts.push({ child, what: "stride", own: hex(child.stride), other: hex(step), later: 0 });
    next = start + span;
    if (distance || span !== child.occupiedSize) others.set(child, { start, end: next });
    if (start < last) continue;
    last = start;
    end = next;
  }
  for (const shift of shifts) warn(run, shift);
  if (others.size && canConflict)
    refuse(
      run,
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
      if (first) first.later++;
      const [own, other] = [`[${child.msb}:${child.lsb}]`, `[${msb}:${lsb}]`];
      first ??= { child, what: "position", own, other, later: 0 };
    }
  }
  if (!first) return;
  // One warning speaks for the registers of several statements.
  if (map === run.top) run.crosses = true;
  warn(run, first);
}
