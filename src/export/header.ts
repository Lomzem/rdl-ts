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
  unique(path: string, suffix = "") {
    const stem = sanitize(path).slice(0, 63 - suffix.length);
    let n = this.counters.get(stem + suffix) ?? 0;
    let name: string;
    do {
      const extra = n ? "_" + (n + 1) : "";
      name = stem.slice(0, 63 - suffix.length - extra.length) + extra + suffix;
      n++;
    } while (this.used.has(name));
    this.used.add(name);
    this.counters.set(stem + suffix, n);
    return name;
  }
  define(path: string, suffix: string, v: bigint) {
    if (v < 0n || v > 0xffffffffffffffffn) this.invalid = true;
    this.lines.push("#define " + this.unique(path, "_" + suffix) + " " + hex(v) + "ULL");
  }
  field(reg: RegInstance, f: FieldInstance, path: string, msb0: boolean) {
    const width = BigInt(f.width);
    const shift = msb0 ? reg.regWidth - 1n - BigInt(f.lsb) : BigInt(f.lsb);
    this.define(path, "SHIFT", shift);
    this.define(path, "WIDTH", width);
    if (shift < 0n || width <= 0n || width > 1000000n) {
      this.invalid = true;
      return;
    }
    if (shift + width <= 64n) {
      this.define(path, "MASK", ((1n << width) - 1n) << shift);
      return;
    }
    for (let word = shift / 64n; word <= (shift + width - 1n) / 64n; word++) {
      const start = word * 64n;
      const lo = shift > start ? shift - start : 0n;
      const hi = shift + width - start < 64n ? shift + width - start : 64n;
      this.define(path, "MASK_WORD_" + word, ((1n << (hi - lo)) - 1n) << lo);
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
  const guard = out.unique(
    options.guard ?? [prefix, ...map.roots.map((n) => n.name), "H"].join("_"),
  );
  out.lines.push(
    "#ifndef " + guard,
    "#define " + guard,
    "",
    "/* Byte offsets are relative to the root. Overlapping views have distinct names. */",
  );
  for (const n of sorted(map)) {
    const path = prefix + "_" + n.path;
    out.lines.push("");
    out.define(path, n.kind === "reg" ? "OFFSET" : "BASE", n.address);
    if (n.dimensions.length) {
      out.define(
        path,
        "COUNT",
        n.dimensions.reduce((a, b) => a * b, 1n),
      );
      out.define(path, "STRIDE", n.stride ?? n.size);
      if (n.dimensions.length > 1)
        n.dimensions.forEach((count, i) => out.define(path, "DIM_" + i, count));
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
  out.lines.push("", "#endif /* " + guard + " */", "");
  return ok(out.lines.join("\n"));
}
