import type { ComponentKind } from "../source/index.js";
import { bitLength, integerValue } from "../values/index.js";
import { builtin, flag, int, member, writable, type Session } from "./session.js";
import { numberOf } from "./expressions.js";
import { derivedTrue, setProperty, setWidth } from "./assignments.js";
import { checkFields, checkAddresses } from "./overlap.js";
import type { Draft } from "./types.js";
const allowed: Record<ComponentKind, ComponentKind[]> = {
  addrmap: ["addrmap", "regfile", "reg", "mem", "signal"],
  regfile: ["regfile", "reg", "signal"],
  reg: ["field", "signal"],
  field: [],
  mem: ["reg", "signal"],
  signal: [],
};
const isField = (d: Draft) => d.kind === "field";
const isAddressable = (d: Draft) => d.kind !== "field" && d.kind !== "signal";
const product = (a: bigint, b: bigint) => a * b;
const power = (n: bigint) => n > 0n && (n & (n - 1n)) === 0n;
function ceiling(n: bigint) {
  return n <= 1n ? 1n : 1n << BigInt(bitLength(n - 1n));
}
function firstField(d: Draft): Draft | undefined {
  for (const child of d.children) {
    if (child.kind === "field") return child;
    if (child.kind === "addrmap") continue;
    const found = firstField(child);
    if (found) return found;
  }
}
function bitOrder(run: Session, d: Draft) {
  if (!builtin(d, "msb0") || !builtin(d, "lsb0")) return flag(d, "msb0");
  const first = firstField(d),
    syntax = first?.syntax;
  const range = syntax?.kind === "instance" ? syntax.bitRange : undefined;
  let msb0 = false;
  if (first?.parent && range) {
    const left = numberOf(run, first.parent.scope, range.msb),
      right = numberOf(run, first.parent.scope, range.lsb);
    if (left !== undefined && right !== undefined && left !== right) msb0 = left < right;
  }
  setProperty(d, msb0 ? "msb0" : "lsb0", derivedTrue);
  return msb0;
}
function fieldRange(run: Session, d: Draft, f: Draft) {
  const range = f.syntax.kind === "instance" ? f.syntax.bitRange : undefined;
  const left = range && numberOf(run, d.scope, range.msb);
  return { left, right: range && numberOf(run, d.scope, range.lsb) };
}
function position(run: Session, d: Draft, f: Draft, next: bigint, msb0: boolean) {
  const { left, right } = f.plainRange ?? fieldRange(run, d, f);
  const width = int(f, "fieldwidth", 1n);
  if (left !== undefined && right !== undefined) {
    f.msb = left;
    f.lsb = right;
    if (left !== right && left < right !== msb0)
      run.report("field.bit-order", "Explicit range conflicts with bit order.", f.syntax.range);
    setWidth(run, f, (left > right ? left - right : right - left) + 1n);
  } else {
    f.lsb = next;
    f.msb = msb0 ? next - width + 1n : next + width - 1n;
  }
  const low = f.lsb < f.msb ? f.lsb : f.msb,
    high = f.lsb > f.msb ? f.lsb : f.msb;
  if (low < 0n || high >= int(d, "regwidth") || width < 1n)
    run.report("field.bounds", "Field lies outside its register.", f.syntax.range);
  const access = int(d, "accesswidth");
  if (
    writable.has(member(f, "sw")) &&
    access > 0n &&
    (low < 0n || high >= access) &&
    low / access !== high / access
  )
    run.report(
      "field.accesswidth",
      "Writable field crosses an access subword boundary.",
      f.syntax.range,
    );
  return msb0 ? low - 1n : high + 1n;
}
function registerLayout(run: Session, d: Draft, msb0: boolean) {
  const width = int(d, "regwidth", 32n),
    access = int(d, "accesswidth", width);
  if (!power(width) || width < 8n)
    run.report(
      "register.width",
      "Register width must be a power of two of at least eight bits.",
      d.declaration.range,
    );
  if (!power(access) || access < 8n || access > width)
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
  d.size = width / 8n;
  const fields = d.children.filter(isField);
  let next = msb0 ? width - 1n : 0n;
  for (const field of fields) next = position(run, d, field, next, msb0);
  checkFields(run, fields);
  if (!fields.length)
    run.report("component.empty", "A register must contain fields.", d.declaration.range);
}
function memory(run: Session, d: Draft, registers: Draft[]) {
  const width = int(d, "memwidth"),
    entries = int(d, "mementries");
  if (width < 1n || entries < 1n)
    run.report("memory.size", "Memory size must be positive.", d.declaration.range);
  const entry = ceiling((width + 7n) / 8n);
  d.size = entry * entries;
  if (!d.external) run.report("memory.external", "Memories must be external.", d.syntax.range);
  for (const r of registers) {
    if (r.size > entry)
      run.report("memory.regwidth", "Virtual register exceeds a memory entry.", r.syntax.range);
    if (r.address + r.occupiedSize > d.size)
      run.report("memory.bounds", "Virtual register exceeds memory capacity.", r.syntax.range);
    for (const f of r.children) {
      if (f.kind !== "field") continue;
      if (f.lsb >= width || f.msb >= width)
        run.report("memory.fieldwidth", "Virtual field exceeds memory width.", f.syntax.range);
      if (member(f, "sw") !== member(d, "sw"))
        run.report(
          "memory.access",
          "Virtual field access must match memory access.",
          f.syntax.range,
        );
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
}
function boundary(child: Draft, mode: string) {
  if (mode === "compact") return child.kind === "reg" ? int(child, "accesswidth") / 8n : 1n;
  if (mode === "fullalign" && child.dimensions.length) return ceiling(child.occupiedSize);
  return ceiling(child.size);
}
function container(run: Session, d: Draft, mode: string, alignment: bigint) {
  const items = d.children.filter(isAddressable);
  let next = 0n,
    size = 0n;
  const virtual = d.kind === "mem",
    bridge = flag(d, "bridge");
  for (const child of items) {
    const syntax = child.syntax;
    if (syntax.kind !== "instance") continue;
    const count = child.dimensions.length ? child.dimensions.reduce(product) : 1n;
    const stride = numberOf(run, d.scope, syntax.stride) ?? child.size;
    if (stride < child.size)
      run.report(
        virtual ? "memory.stride" : "array.stride",
        "Stride is smaller than the element size.",
        syntax.range,
      );
    if (child.dimensions.length) child.stride = stride;
    child.occupiedSize = (count - 1n) * stride + child.size;
    let align = boundary(child, mode);
    if (alignment > align) align = alignment;
    const requested = numberOf(run, d.scope, syntax.alignment);
    if (requested !== undefined) {
      if (!power(requested))
        run.report("layout.alignment", "Expected a power of two.", syntax.range);
      else if (requested > align) align = requested;
    }
    const implicit = align > 0n ? ((next + align - 1n) / align) * align : next;
    child.address = numberOf(run, d.scope, syntax.address) ?? (bridge ? 0n : implicit);
    if (alignment > 0n && child.address % alignment !== 0n)
      run.report(
        "address.alignment",
        "Address must be a multiple of the alignment of its container.",
        syntax.range,
      );
    next = child.address + child.occupiedSize;
    if (next > size) size = next;
  }
  if (!bridge) checkAddresses(run, d, items);
  if (virtual) return memory(run, d, items);
  d.size = size;
  if (!items.length)
    run.report("component.empty", "Expected addressable components.", d.declaration.range);
}
export function layout(run: Session, d: Draft, msb0 = false, mode = "regalign", alignment = 1n) {
  if (d.kind === "addrmap") {
    msb0 = bitOrder(run, d);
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
    if (!allowed[d.kind].includes(child.kind))
      run.report(
        "component.nesting",
        child.kind + " cannot be instantiated inside " + d.kind + ".",
        child.syntax.range,
      );
    layout(run, child, msb0, mode, alignment);
  }
  if (d.kind === "reg") registerLayout(run, d, msb0);
  if (d.kind === "addrmap" || d.kind === "regfile" || d.kind === "mem")
    container(run, d, mode, alignment);
  d.occupiedSize = d.size;
}
