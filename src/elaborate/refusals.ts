import {
  builtin,
  enabled,
  flag,
  int,
  member,
  readable,
  value,
  writable,
  type Session,
} from "./session.js";
import { hasLevel, limitOf } from "./references.js";
import { Assigned } from "../map/index.js";
import type { Draft } from "./types.js";

function refuse(run: Session, d: Draft, what: string) {
  run.warn("property.tool-dependent", `systemrdl-compiler rejects ${what}.`, d.syntax);
}
const both = (own: string, other: string) => `a field with both '${own}' and '${other}'`;
const NO_HARDWARE_WRITE = "that hardware cannot write";
const NO_LEVEL = "without 'activehigh' or 'activelow'";
/** Whether a field has the software access of the memory that it is in, and none of its own. */
export function hasAccessOfMemory(d: Draft) {
  const memory = d.parent?.parent;
  return (
    memory?.kind === "mem" &&
    Assigned.rangeOf(d.properties.sw) === Assigned.rangeOf(memory.properties.sw)
  );
}
const edges = new Set(["posedge", "negedge", "bothedge"]);
function stickiness(run: Session, d: Draft, own: string) {
  for (const name of ["we", "wel"]) if (enabled(value(d, name))) refuse(run, d, both(own, name));
  if (!writable.has(member(d, "hw"))) refuse(run, d, `'${own}' of a field ${NO_HARDWARE_WRITE}`);
  if (own === "sticky" && edges.has(d.interruptType ?? ""))
    refuse(run, d, both(own, `${d.interruptType} intr`));
}
/** The condition that `systemrdl-compiler` has for each of these properties, whatever its value. */
const conditions = new Map(
  Object.entries({
    counter:
      "threshold saturate incrthreshold incrsaturate decrsaturate overflow underflow incr incrvalue incrwidth decr decrvalue decrwidth",
    intr: "enable mask haltenable haltmask",
  }).flatMap(([needed, names]) => names.split(" ").map((name) => [name, needed])),
);
/** What a field lacks for a property that it has. */
function lacks(d: Draft, name: string): string | undefined {
  const needed = conditions.get(name);
  if (needed) return flag(d, needed) ? undefined : `without '${needed}'`;
  if (name === "next" && !writable.has(member(d, "hw"))) return NO_HARDWARE_WRITE;
  if (name === "singlepulse" && flag(d, name) && !writable.has(member(d, "sw")))
    return "that software cannot write";
}
function refuseField(run: Session, d: Draft) {
  const found = new Map<string, string[]>();
  for (const name of d.assigned) {
    const lack = lacks(d, name);
    if (lack) found.set(lack, [...(found.get(lack) ?? []), `'${name}'`]);
  }
  for (const [lack, names] of found) refuse(run, d, `${names.join(" and ")} of a field ${lack}`);
  if (d.otherStickiness) stickiness(run, d, d.otherStickiness);
  for (const output of ["overflow", "underflow"]) {
    const limit = builtin(d, output) ? undefined : limitOf(d, output);
    if (limit) refuse(run, d, both(limit, output));
  }
  if (flag(d, "singlepulse"))
    for (const effect of ["woclr", "wclr"])
      if (member(d, "onwrite") === effect || flag(d, effect))
        refuse(run, d, both("singlepulse", effect));
  if (member(d, "sw") === "na" && readable.has(member(d, "hw")) && !hasAccessOfMemory(d))
    refuse(run, d, "a field with 'sw=na'");
}
function refuseSignal(run: Session, d: Draft) {
  if (!int(d, "signalwidth")) refuse(run, d, "a signal without bits");
  if (hasLevel(d)) return;
  for (const name of ["cpuif_reset", "field_reset"])
    if (flag(d, name)) refuse(run, d, `'${name}' of a signal ${NO_LEVEL}`);
}
/** Warns about each reason for which `systemrdl-compiler` refuses what the specification allows. */
export function warnRefusals(run: Session, d: Draft) {
  if (d.kind === "field") refuseField(run, d);
  if (d.kind === "signal") refuseSignal(run, d);
  if (d.kind === "regfile" && flag(d, "errextbus") && !d.external)
    refuse(run, d, "'errextbus' of a register file that is not external");
  if (d.kind === "addrmap" && (d.syntax.storage ?? d.declaration.storage) === "internal")
    refuse(run, d, "an address map with 'internal'");
}
