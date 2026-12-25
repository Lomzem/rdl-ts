import { member, type Session } from "./session.js";
import type { Draft } from "./types.js";
const MAX_ADDRESS_OVERLAPS = 10_000;
interface Interval {
  start: bigint;
  end: bigint;
  item: Draft;
}
function compare(a: Interval, b: Interval) {
  return Number(a.start - b.start);
}
const isPresent = (item: Draft) => item.present;
/** What software can do with a field that it can only read or only write. */
function directionOf(field: Draft) {
  const sw = member(field, "sw"),
    direction = sw === "w1" ? "w" : sw;
  return direction === "r" || direction === "w" ? direction : undefined;
}
/** True if each item starts after the one before it. Such items need no search for overlaps. */
function ascending(items: readonly Draft[], fields: boolean) {
  let last: Draft | undefined;
  for (const item of items) {
    if (fields && item.lsb > item.msb) return false;
    if (last && (fields ? item.lsb <= last.msb : item.address < last.address + last.occupiedSize))
      return false;
    last = item;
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
  if (ascending(fields, true)) return;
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
function primary(item: Draft) {
  const target = item.primary;
  if (item.kind === "reg" && target?.kind === "reg" && !target.alias) return target;
}
function registerAccess(item: Draft) {
  if (item.kind !== "reg") return;
  let access: "r" | "w" | undefined;
  for (const field of item.children) {
    if (field.kind !== "field" || !field.present) continue;
    const direction = directionOf(field);
    if (!direction || (access && access !== direction)) return;
    access = direction;
  }
  return access;
}
export function checkAddresses(run: Session, parent: Draft, items: Draft[]) {
  const memory = parent.kind === "mem";
  if (run.addressOverlaps > MAX_ADDRESS_OVERLAPS) return;
  if (ascending(items, false)) return;
  const intervals = items.filter(isPresent).map((item) => ({
    item,
    access: memory ? undefined : registerAccess(item),
    start: item.address,
    end: item.address + item.occupiedSize,
  }));
  const active = new Set<(typeof intervals)[number]>();
  for (const current of intervals.sort(compare)) {
    if (current.start >= current.end) continue;
    for (const prior of active) {
      if (prior.end <= current.start) {
        active.delete(prior);
        continue;
      }
      if (!memory && (primary(current.item) === prior.item || primary(prior.item) === current.item))
        continue;
      if (current.access && prior.access && current.access !== prior.access) continue;
      if (++run.addressOverlaps > MAX_ADDRESS_OVERLAPS) {
        run.report(
          "resource.overlaps",
          "Address overlap diagnostic limit exceeded.",
          current.item.syntax.range,
          true,
        );
        return;
      }
      report(run, memory ? "memory.overlap" : "address.overlap", current, prior);
    }
    active.add(current);
  }
}
