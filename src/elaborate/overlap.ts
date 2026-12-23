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
function report(run: Session, code: string, current: Interval, other?: Interval) {
  if (other && other.end > current.start)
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
// A register can exempt one primary, or all aliases of itself. The two
// farthest ends with distinct keys suffice to find a non-exempt witness.
class Frontier {
  private first?: Interval;
  private second?: Interval;
  constructor(private readonly key: (item: Draft) => Draft | undefined) {}
  add(next: Interval) {
    const key = this.key(next.item);
    if (!this.first || next.end > this.first.end) {
      if (this.first && this.key(this.first.item) !== key) this.second = this.first;
      this.first = next;
    } else if (this.key(this.first.item) !== key && (!this.second || next.end > this.second.end))
      this.second = next;
  }
  except(ignore?: Draft) {
    if (ignore && this.first && this.key(this.first.item) === ignore) return this.second;
    return this.first;
  }
}
export function checkAddresses(run: Session, parent: Draft, items: Draft[]) {
  const ordinary = new Frontier((d) => d),
    aliases = new Frontier((d) => d.primary);
  const intervals = items.map((item) => ({
    item,
    start: item.address,
    end: item.address + item.occupiedSize,
  }));
  for (const current of intervals.sort(compare)) {
    const d = current.item;
    if (current.start >= current.end) continue;
    const memory = parent.kind === "mem";
    const isAlias = !memory && d.kind === "reg" && d.primary?.kind === "reg" && !d.primary.alias;
    const a = ordinary.except(isAlias ? d.primary : undefined),
      b = aliases.except(isAlias ? undefined : d);
    const witness = a && a.end > current.start ? a : b;
    report(run, memory ? "memory.overlap" : "address.overlap", current, witness);
    if (isAlias) aliases.add(current);
    else ordinary.add(current);
  }
}
