import { int, type Session } from "./session.js";
import { align, countOf, type Allocation } from "./allocation.js";
import type { Draft } from "./types.js";

const hex = (n: bigint) => (n < 0n ? "-0x" : "0x") + (n < 0n ? -n : n).toString(16);
function warn(run: Session, d: Draft, what: string, own: string, other: string) {
  const code = d.kind === "field" ? "field.tool-dependent" : "address.tool-dependent";
  const message = `The ${what} of '${d.name}' is ${own}, but systemrdl-compiler gives ${other}.`;
  run.warn(code, message, d.syntax);
}
/**
 * SystemRDL 2.0 ends an array at its last element, and a component at the highest end in it.
 * `systemrdl-compiler` ends an array after a full stride, and a component after the child with the
 * highest address. Warns about each place that differs, and returns the other size.
 */
export function compareAddresses(run: Session, items: readonly Allocation[], mode: string) {
  let next = 0n,
    last = 0n,
    end = 0n;
  for (const { child, address, stride, least } of items) {
    const size = child.otherSize ?? child.size,
      step = stride ?? size,
      span = child.dimensions.length ? countOf(child) * step : size;
    const start = address ?? align(next, child, size, span, mode, least);
    if (start !== child.address) warn(run, child, "offset", hex(child.address), hex(start));
    if (child.stride !== undefined && step !== child.stride)
      warn(run, child, "stride", hex(child.stride), hex(step));
    next = start + span;
    if (start < last) continue;
    last = start;
    end = next;
  }
  return end;
}
/**
 * SystemRDL 2.0 lets the first range of an address map set the bit order of all its registers.
 * `systemrdl-compiler` packs a register without such a range from bit 0. Warns about each field
 * that differs. Expects a register that is packed from the highest bit.
 */
export function comparePositions(run: Session, fields: readonly Draft[]) {
  let next = 0n;
  for (const f of fields) {
    const width = int(f, "fieldwidth", 1n);
    const lsb = f.plainRange?.right ?? next,
      msb = f.plainRange?.left ?? next + width - 1n;
    if (lsb !== f.lsb || msb !== f.msb)
      warn(run, f, "position", `[${f.msb}:${f.lsb}]`, `[${msb}:${lsb}]`);
    next = msb + 1n;
  }
}
