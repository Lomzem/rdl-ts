import { member, type Session } from "./session.js";
import type { Item } from "./allocation.js";
import type { Part } from "./parts.js";
import type { Draft } from "./types.js";
const MAX_ADDRESS_OVERLAPS = 10_000;
interface Interval {
  start: bigint;
  end: bigint;
  item: Pick<Item, "name" | "syntax">;
}
function compare(a: Interval, b: Interval) {
  return Number(a.start - b.start);
}
/** Whether an analysis of all statements reports fewer overlaps than the ones that they have. */
export function hasManyOverlaps(run: Session, parts: readonly Part[]) {
  const total = parts.reduce((sum, { overlaps }) => sum + overlaps, 0);
  return total > MAX_ADDRESS_OVERLAPS || run.addressOverlaps > MAX_ADDRESS_OVERLAPS;
}
const isPresent = (item: { readonly present: boolean }) => item.present;
/** What software can do with a field that it can only read or only write. */
function directionOf(field: Pick<Item["children"][number], "properties">) {
  const sw = member(field, "sw"),
    direction = sw === "w1" ? "w" : sw;
  return direction === "r" || direction === "w" ? direction : undefined;
}
/** True if each item starts after the one before it. Such items need no search for overlaps. */
function areAscending(fields: readonly Draft[]) {
  let last: Draft | undefined;
  for (const field of fields) {
    if (field.lsb > field.msb || (last && field.lsb <= last.msb)) return false;
    last = field;
  }
  return true;
}
function areInOrder(items: readonly Item[]) {
  let end = 0n;
  for (const { address, occupiedSize } of items) {
    if (address < end) return false;
    end = address + occupiedSize;
  }
  return true;
}
function report(run: Session, code: string, current: Interval, other: Interval) {
  run.report(
    code,
    "'" + current.item.name + "' overlaps '" + other.item.name + "'.",
    current.item.syntax.range,
  );
}
export function checkFields(run: Session, fields: readonly Draft[]) {
  if (areAscending(fields)) return;
  const intervals = fields.filter(isPresent).map((item) => ({
    item,
    start: item.lsb < item.msb ? item.lsb : item.msb,
    end: 1n + (item.lsb > item.msb ? item.lsb : item.msb),
  }));
  const longest = new Map<string, Interval>();
  for (const current of intervals.sort(compare)) {
    const group = directionOf(current.item) ?? "other";
    for (const [access, prior] of longest) {
      if (access !== group && access !== "other" && group !== "other") continue;
      if (prior.end > current.start) {
        report(run, "field.overlap", current, prior);
        break;
      }
    }
    if ((longest.get(group)?.end ?? -1n) < current.end) longest.set(group, current);
  }
}
/** The primary register of each alias. A later instance hides an earlier one of the same name. */
function primariesOf(items: readonly Item[]) {
  const named = new Map<string, Item>(),
    primaries = new Map<Item, Item>();
  for (const item of items) {
    const target = item.alias === undefined ? undefined : named.get(item.alias);
    if (item.kind === "reg" && target?.kind === "reg" && !target.alias) primaries.set(item, target);
    named.set(item.name, item);
  }
  return primaries;
}
function registerAccess(item: Item) {
  if (item.kind !== "reg") return;
  let access: "r" | "w" | undefined;
  for (const field of item.children) {
    if (field.kind !== "field" || field.present === false) continue;
    const direction = directionOf(field);
    if (!direction || (access && access !== direction)) return;
    access = direction;
  }
  return access;
}
interface Range {
  readonly start: bigint;
  readonly end: bigint;
}
interface Rules {
  /** Whether software can tell a register that it can only read from one that it can only write. */
  readonly direction: boolean;
  /** Whether an alias can share the addresses of its primary register. */
  readonly alias: boolean;
}
/** The pairs of present items that share an address and that the rules do not allow. */
function* conflicts(items: readonly Item[], rules: Rules, rangeOf: (item: Item) => Range) {
  const primaries = rules.alias ? primariesOf(items) : new Map<Item, Item>();
  const intervals = items.filter(isPresent).map((item) => ({
    item,
    access: rules.direction ? registerAccess(item) : undefined,
    ...rangeOf(item),
  }));
  const active = new Set<(typeof intervals)[number]>();
  for (const current of intervals.sort(compare)) {
    if (current.start >= current.end) continue;
    for (const prior of active) {
      if (prior.end <= current.start) {
        active.delete(prior);
        continue;
      }
      const { item } = current,
        other = prior.item;
      if (primaries.get(item) === other || primaries.get(other) === item) continue;
      if (current.access && prior.access && current.access !== prior.access) continue;
      yield { current, prior };
    }
    active.add(current);
  }
}
const ownRange = ({ address, occupiedSize }: Item) => ({
  start: address,
  end: address + occupiedSize,
});
/** Reports the conflicts. Returns true if there are none. */
export function checkAddresses(run: Session, parent: Draft, items: readonly Item[]) {
  const memory = parent.kind === "mem";
  if (run.addressOverlaps > MAX_ADDRESS_OVERLAPS) return false;
  if (areInOrder(items)) return true;
  let isFree = true;
  for (const { current, prior } of conflicts(
    items,
    { direction: !memory, alias: !memory },
    ownRange,
  )) {
    isFree = false;
    run.part.overlaps++;
    if (++run.addressOverlaps > MAX_ADDRESS_OVERLAPS) {
      run.report(
        "resource.overlaps",
        "Address overlap diagnostic limit exceeded.",
        current.item.syntax.range,
        true,
      );
      break;
    }
    report(run, memory ? "memory.overlap" : "address.overlap", current, prior);
  }
  return isFree;
}
/** The first conflict for `systemrdl-compiler`, which gives some items other ranges. */
export function conflictIn(items: readonly Item[], ranges: ReadonlyMap<Item, Range>) {
  if (!ranges.size && areInOrder(items)) return;
  const rules = { direction: true, alias: false };
  for (const conflict of conflicts(items, rules, (item) => ranges.get(item) ?? ownRange(item)))
    return conflict;
}
