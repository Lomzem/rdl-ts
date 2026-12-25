import { ok, err, type Result } from "../source/index.js";
import type { RegisterMap, FieldInstance, RegInstance } from "../map/index.js";
import { sorted, hex, incomplete, type ExportError } from "./common.js";
export interface CHeaderOptions {
  readonly prefix?: string;
  readonly guard?: string;
}
function sanitize(s: string) {
  const name = s
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return /^[A-Z]/u.test(name) ? name : "RDL_" + name;
}
function msbFirst(map: RegisterMap, reg: RegInstance) {
  for (const f of reg.children) if (f.kind === "field" && f.lsb !== f.msb) return f.lsb > f.msb;
  for (let p = map.parentOf(reg); p; p = map.parentOf(p)) {
    if (p.kind !== "addrmap") continue;
    const prop = p.properties.msb0;
    return prop?.state === "known" && prop.value.kind === "boolean" && prop.value.value;
  }
  return false;
}
class Header {
  readonly lines: string[] = [];
  private readonly used = new Set<string>();
  private readonly counters = new Map<string, number>();
  invalid = false;
  unique(path: string, reserved = 0) {
    const limit = 63 - reserved;
    const stem = sanitize(path).slice(0, limit);
    let n = this.counters.get(stem) ?? 0;
    let name: string;
    do {
      const extra = n ? "_" + (n + 1) : "";
      name = stem.slice(0, limit - extra.length) + extra;
      n++;
    } while (this.used.has(name));
    this.used.add(name);
    this.counters.set(stem, n);
    return name;
  }
  define(stem: string, suffix: string, v: bigint) {
    if (v < 0n || v > 0xffffffffffffffffn) this.invalid = true;
    const name = stem + "_" + suffix;
    this.used.add(name);
    this.lines.push("#define " + name + " " + hex(v) + "ULL");
  }
  field(reg: RegInstance, f: FieldInstance, path: string, msb0: boolean) {
    if (
      !Number.isInteger(f.width) ||
      !Number.isInteger(f.lsb) ||
      !Number.isInteger(reg.regWidth) ||
      f.width <= 0 ||
      f.lsb < 0 ||
      f.width > 1000000
    ) {
      this.invalid = true;
      return;
    }
    const width = BigInt(f.width);
    const shift = msb0 ? BigInt(reg.regWidth - 1 - f.lsb) : BigInt(f.lsb);
    const last = (shift + width - 1n) / 64n;
    const stem = this.unique(path, last > 0n ? ("_MASK_WORD_" + last).length : "_SHIFT".length);
    this.define(stem, "SHIFT", shift);
    this.define(stem, "WIDTH", width);
    if (shift < 0n) return;
    if (last === 0n) {
      this.define(stem, "MASK", ((1n << width) - 1n) << shift);
      return;
    }
    for (let word = shift / 64n; word <= last; word++) {
      const start = word * 64n;
      const lo = shift > start ? shift - start : 0n;
      const hi = shift + width - start < 64n ? shift + width - start : 64n;
      this.define(stem, "MASK_WORD_" + word, ((1n << (hi - lo)) - 1n) << lo);
    }
  }
}
export function toCHeader(
  map: RegisterMap,
  options: CHeaderOptions = {},
): Result<string, ExportError> {
  if (!map.complete) return incomplete();
  const out = new Header(),
    prefix = options.prefix ?? "RDL";
  for (const n of sorted(map)) {
    const path = prefix + "_" + n.path;
    const stem = out.unique(
      path,
      Math.max("_OFFSET".length, ("_DIM_" + (n.dimensions.length - 1)).length),
    );
    out.lines.push("");
    out.define(stem, n.kind === "reg" ? "OFFSET" : "BASE", n.address);
    if (n.dimensions.length) {
      out.define(
        stem,
        "COUNT",
        n.dimensions.reduce((a, b) => a * b, 1n),
      );
      out.define(stem, "STRIDE", n.stride ?? n.size);
      if (n.dimensions.length > 1)
        n.dimensions.forEach((count, i) => out.define(stem, "DIM_" + i, count));
    }
    if (n.kind !== "reg") continue;
    const msb0 = msbFirst(map, n);
    for (const f of n.children) if (f.kind === "field") out.field(n, f, path + "_" + f.name, msb0);
  }
  if (out.invalid)
    return err({
      code: "export.range",
      message: "A macro value is outside the portable C integer range.",
    });
  const guard = out.unique(
    options.guard ?? [prefix, ...map.roots.map((n) => n.name), "H"].join("_"),
  );
  out.lines.unshift(
    "#ifndef " + guard,
    "#define " + guard,
    "",
    "/* Byte offsets are relative to the root. Overlapping views have distinct names. */",
  );
  out.lines.push("", "#endif /* " + guard + " */", "");
  return ok(out.lines.join("\n"));
}
