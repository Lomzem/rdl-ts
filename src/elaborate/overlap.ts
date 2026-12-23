import { DEFAULT_LIMITS } from "../source/index.js";
import { member, type Session } from "./session.js";
import type { Draft } from "./types.js";
interface Interval {
  start: bigint;
  end: bigint;
  item: Draft;
}
function compare(a: Interval, b: Interval) {
  return Number(a.start - b.start);
}
function report(run: Session, code: string, current: Interval, other: Interval) {
  run.report(
    code,
    "'" + current.item.name + "' overlaps '" + other.item.name + "'.",
    current.item.syntax.range,
  );
}
export function checkFields(run: Session, fields: Draft[]) {
  const intervals = fields.map((item) => ({
    item,
    start: item.lsb < item.msb ? item.lsb : item.msb,
    end: 1n + (item.lsb > item.msb ? item.lsb : item.msb),
  }));
  const longest = new Map<string, Interval>();
  for (const current of intervals.sort(compare)) {
    const sw = member(current.item, "sw"),
      group = sw === "r" || sw === "w" ? sw : "other";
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
export function checkAddresses(run: Session, parent: Draft, items: Draft[]) {
  const memory = parent.kind === "mem";
  const limit = run.input.limits?.instances ?? DEFAULT_LIMITS.instances;
  if (run.addressOverlaps > limit) return;
  const active = new Set<Interval>();
  const intervals = items.map((item) => ({
    item,
    start: item.address,
    end: item.address + item.occupiedSize,
  }));
  for (const current of intervals.sort(compare)) {
    if (current.start >= current.end) continue;
    for (const prior of active) {
      if (prior.end <= current.start) {
        active.delete(prior);
        continue;
      }
      if (!memory && (primary(current.item) === prior.item || primary(prior.item) === current.item))
        continue;
      if (++run.addressOverlaps > limit) {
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
