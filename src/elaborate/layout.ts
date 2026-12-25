import type { ComponentKind } from "../source/index.js";
import { integerValue } from "../values/index.js";
import { builtin, flag, int, member, writable, type Session } from "./session.js";
import { numberOf } from "./expressions.js";
import { derivedTrue, setProperty, setWidth } from "./assignments.js";
import { checkFields, checkAddresses } from "./overlap.js";
import { compareAddresses, comparePositions } from "./tool-differences.js";
import {
  ADDRESS_LIMIT,
  align,
  power,
  roundUp,
  spanOf,
  unplaced,
  type Allocation,
  type Item,
  type Placement,
} from "./allocation.js";
import type { Draft } from "./types.js";
const allowed: Record<ComponentKind, ComponentKind[]> = {
  addrmap: ["addrmap", "regfile", "reg", "mem", "signal"],
  regfile: ["regfile", "reg", "signal"],
  reg: ["field", "signal"],
  field: ["signal"],
  mem: ["reg", "signal"],
  signal: [],
};
const isField = (d: Draft) => d.kind === "field";
const isAddressable = (d: Pick<Item, "kind">) => d.kind !== "field" && d.kind !== "signal";
export function firstField(d: Draft): Draft | undefined {
  for (const child of d.children) {
    if (child.kind === "field") return child;
    if (child.kind === "addrmap") continue;
    const found = firstField(child);
    if (found) return found;
  }
}
/** `inferred` is true if no property sets the order. */
function bitOrder(run: Session, d: Draft) {
  if (!builtin(d, "msb0")) return { msb0: flag(d, "msb0"), inferred: false };
  if (!builtin(d, "lsb0")) return { msb0: !flag(d, "lsb0"), inferred: false };
  const first = firstField(d),
    syntax = first?.syntax;
  const range = syntax?.kind === "instance" ? syntax.bitRange : undefined;
  let msb0 = false;
  if (first?.parent && range) {
    const left = numberOf(run, first.parent.scope, range.msb),
      right = numberOf(run, first.parent.scope, range.lsb);
    if (left !== undefined && right !== undefined && left !== right) msb0 = left < right;
  }
  return { msb0, inferred: true };
}
function readRange(run: Session, d: Draft, f: Draft) {
  const range = f.syntax.kind === "instance" ? f.syntax.bitRange : undefined;
  if (!range || f.plainRange) return;
  const left = numberOf(run, d.scope, range.msb),
    right = numberOf(run, d.scope, range.lsb);
  if (left !== undefined && right !== undefined) f.plainRange = { left, right };
}
/** The bit order that explicit ranges give to a register, or else that of its address map. */
function registerOrder(run: Session, d: Draft, fields: readonly Draft[], map: boolean) {
  let own: boolean | undefined;
  for (const { plainRange, syntax } of fields) {
    if (!plainRange || plainRange.left === plainRange.right) continue;
    const msb0 = plainRange.left < plainRange.right;
    if (own !== undefined && own !== msb0)
      run.report("field.bit-order", "A register cannot use both bit orders.", syntax.range);
    own ??= msb0;
  }
  if (own === undefined) return map;
  if (own !== map && d.present)
    run.warn("field.bit-order", "The register and its address map differ in bit order.", d.syntax);
  return own;
}
function position(run: Session, d: Draft, f: Draft, next: bigint, msb0: boolean) {
  const width = int(f, "fieldwidth", 1n);
  if (f.plainRange) {
    const { left, right } = f.plainRange;
    f.msb = left;
    f.lsb = right;
    setWidth(run, f, (left > right ? left - right : right - left) + 1n);
  } else {
    f.lsb = next;
    f.msb = msb0 ? next - width + 1n : next + width - 1n;
  }
  const low = f.lsb < f.msb ? f.lsb : f.msb,
    high = f.lsb > f.msb ? f.lsb : f.msb;
  if (f.present) checkPosition(run, d, f, low, high);
  return msb0 ? low - 1n : high + 1n;
}
function checkPosition(run: Session, d: Draft, f: Draft, low: bigint, high: bigint) {
  if (low < 0n || high >= int(d, "regwidth") || int(f, "fieldwidth", 1n) < 1n)
    run.report("field.bounds", "Field lies outside its register.", f.syntax.range);
  const access = int(d, "accesswidth");
  if (
    writable.has(member(f, "sw")) &&
    access > 0n &&
    (low < 0n || high >= access) &&
    low / access !== high / access
  )
    run.warn("field.accesswidth", "Writable field crosses an access subword boundary.", f.syntax);
}
function registerLayout(run: Session, d: Draft, map: boolean) {
  const width = int(d, "regwidth", 32n),
    access = int(d, "accesswidth", width);
  if (!power(width) || width < 8n)
    run.report(
      "register.width",
      "Register width must be a power of two of at least eight bits.",
      d.declaration.range,
    );
  if (!power(access) || access < 8n || (access > width && d.present))
    run.report(
      "register.accesswidth",
      "Access width must be a power of two between eight and the register width.",
      d.declaration.range,
    );
  if (d.properties.accesswidth?.state === "unset")
    setProperty(d, "accesswidth", {
      state: "known",
      origin: "derived",
      value: integerValue(width),
    });
  d.accessWidth = int(d, "accesswidth");
  d.size = width / 8n;
  const fields = d.children.filter(isField);
  for (const field of fields) readRange(run, d, field);
  const msb0 = registerOrder(run, d, fields, map);
  let next = msb0 ? width - 1n : 0n;
  for (const field of fields) next = position(run, d, field, next, msb0);
  checkFields(run, fields);
  if (!fields.length && d.present)
    run.report("component.empty", "A register must contain fields.", d.declaration.range);
}
/** `otherEnd` is where `systemrdl-compiler` ends the last register. */
function memory(run: Session, d: Draft, registers: Draft[], otherEnd: bigint) {
  if (d.properties.memwidth?.state === "unset") {
    const widths = registers.map((r) => int(r, "regwidth"));
    const value = integerValue(widths.reduce((a, b) => (a > b ? a : b), 0n));
    setProperty(d, "memwidth", { state: "known", origin: "derived", value });
  }
  const width = int(d, "memwidth"),
    entries = int(d, "mementries");
  if (width < 1n || entries < 1n)
    run.report("memory.size", "Memory size must be positive.", d.declaration.range);
  const entry = roundUp((width + 7n) / 8n);
  d.size = entry * entries;
  if (d.size > ADDRESS_LIMIT) {
    run.report("address.range", "The memory needs addresses of more than 64 bits.", d.syntax.range);
    d.size = ADDRESS_LIMIT;
  }
  if (!d.external) run.report("memory.external", "Memories must be external.", d.syntax.range);
  let fits = d.present;
  for (const r of registers) {
    if (!r.present) continue;
    if (r.size > entry)
      run.report("memory.regwidth", "Virtual register exceeds a memory entry.", r.syntax.range);
    if (r.address + r.occupiedSize > d.size) {
      fits = false;
      run.report("memory.bounds", "Virtual register exceeds memory capacity.", r.syntax.range);
    }
    for (const f of r.children) {
      if (f.kind !== "field" || !f.present) continue;
      if (f.lsb >= width || f.msb >= width)
        run.report("memory.fieldwidth", "Virtual field exceeds memory width.", f.syntax.range);
      if (member(f, "sw") !== member(d, "sw"))
        run.warn("memory.access", "Virtual field access must match memory access.", f.syntax);
      if (
        f.properties.onread?.state === "known" ||
        f.properties.onwrite?.state === "known" ||
        ["rclr", "rset", "woclr", "woset"].some((k) => flag(f, k))
      )
        run.report(
          "memory.sideeffect",
          "Virtual fields cannot have software side effects.",
          f.syntax.range,
        );
    }
  }
  if (fits && otherEnd > d.size)
    run.warn(
      "address.tool-dependent",
      `systemrdl-compiler refuses '${d.name}', because its registers end at 0x${otherEnd.toString(16)}, after its end.`,
      d.syntax,
    );
}
/** Reads where the source places an instance. */
function placementOf(run: Session, d: Draft, child: Draft): Placement {
  const syntax = child.syntax;
  if (syntax.kind !== "instance" || !(syntax.stride ?? syntax.alignment ?? syntax.address))
    return unplaced;
  const stride = numberOf(run, d.scope, syntax.stride);
  if (stride !== undefined && stride < child.size && child.present)
    run.report(
      d.kind === "mem" ? "memory.stride" : "array.stride",
      "Stride is smaller than the element size.",
      syntax.range,
    );
  let alignment = numberOf(run, d.scope, syntax.alignment);
  if (alignment !== undefined && !power(alignment)) {
    if (child.present) run.report("layout.alignment", "Expected a power of two.", syntax.range);
    alignment = undefined;
  }
  return { stride, alignment, address: numberOf(run, d.scope, syntax.address) };
}
function container(
  run: Session,
  d: Draft,
  items: readonly Item[],
  mode: string,
  alignment: bigint,
) {
  const bridge = flag(d, "bridge");
  const allocations: Allocation[] = [];
  let next = 0n,
    size = 0n;
  for (const child of items) {
    const { syntax, placement } = child,
      { stride } = placement;
    if (child.dimensions.length) child.stride = stride ?? child.size;
    child.occupiedSize = spanOf(child, child.size, child.stride);
    const requested = placement.alignment ?? 0n;
    const address = placement.address ?? (bridge ? 0n : undefined);
    const least = requested > alignment ? requested : alignment;
    child.address = address ?? align(next, child, child.size, child.occupiedSize, mode, least);
    if (child.address + child.occupiedSize > ADDRESS_LIMIT) {
      run.report("address.range", "An address needs more than 64 bits.", syntax.range);
      child.address = 0n;
      child.occupiedSize = 0n;
      continue;
    }
    allocations.push({ child, address, stride, least });
    if (alignment > 0n && child.address % alignment !== 0n && child.present)
      run.report(
        "address.alignment",
        "Address must be a multiple of the alignment of its container.",
        syntax.range,
      );
    next = child.address + child.occupiedSize;
    if (next > size) size = next;
  }
  const canConflict = !bridge && checkAddresses(run, d, items);
  const otherSize = compareAddresses(run, d, allocations, { mode, canConflict });
  if (d.kind === "mem") return memory(run, d, d.children.filter(isAddressable), otherSize);
  d.size = size;
  if (otherSize !== size) d.otherSize = otherSize;
  if (!items.length && d.present)
    run.report("component.empty", "Expected addressable components.", d.declaration.range);
}
export function layout(run: Session, d: Draft, msb0 = false, mode = "regalign", alignment = 1n) {
  run.part = d.part;
  let inferred = false;
  if (d.kind === "addrmap") {
    ({ msb0, inferred } = bitOrder(run, d));
    if (builtin(d, "msb0") && (msb0 || builtin(d, "lsb0")))
      setProperty(d, msb0 ? "msb0" : "lsb0", derivedTrue);
    alignment = 1n;
    mode = member(d, "addressing");
  }
  alignment = int(d, "alignment", alignment);
  if (!power(alignment))
    run.report(
      "layout.alignment",
      "Alignment must be a positive power of two.",
      d.declaration.range,
    );
  for (const child of d.children) {
    run.part = child.part;
    if (!allowed[d.kind].includes(child.kind))
      run.report(
        "component.nesting",
        child.kind + " cannot be instantiated inside " + d.kind + ".",
        child.syntax.range,
      );
    layout(run, child, msb0, mode, alignment);
    child.placement = placementOf(run, d, child);
  }
  run.part = d.part;
  if (msb0 && inferred) comparePositions(run, d);
  const items = d === run.top ? run.mergeTop(d, { msb0, inferred, mode, alignment }) : d.children;
  if (d.kind === "reg") registerLayout(run, d, msb0);
  if (d.kind === "addrmap" || d.kind === "regfile" || d.kind === "mem")
    container(run, d, items.filter(isAddressable), mode, alignment);
  d.occupiedSize = d.size;
}
