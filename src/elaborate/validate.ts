import { builtinProperties } from "./properties.js";
import { flag, int, member, value, type Session } from "./session.js";
import { checkReference } from "./references.js";
import type { Draft } from "./types.js";
import type { RdlValue } from "../values/index.js";
function enabled(v?: RdlValue) {
  return v !== undefined && (v.kind !== "boolean" || v.value);
}
function exclusions(run: Session, d: Draft) {
  const a = value(d, "donttest"),
    b = value(d, "dontcompare");
  for (const mask of [a, b]) {
    if (mask?.kind !== "integer") continue;
    if (d.kind !== "field")
      run.report("property.type", "Non-field exclusions require booleans.", d.syntax.range);
    else if (BigInt(mask.width ?? 0) !== int(d, "fieldwidth"))
      run.report("field.maskwidth", "Mask must match field width.", d.syntax.range);
  }
  if (!enabled(a) || !enabled(b)) return;
  if (a?.kind === "integer" && b?.kind === "integer" && (a.value & b.value) === 0n) return;
  run.report(
    "property.exclusive",
    "donttest and dontcompare cannot select the same bits.",
    d.syntax.range,
  );
}
function exceeds(n: bigint, width: bigint) {
  return n !== 0n && BigInt(n.toString(2).length) > width;
}
function properties(run: Session, d: Draft) {
  exclusions(run, d);
  const groups = new Set<string>();
  for (const [name, p] of Object.entries(d.properties)) {
    if (p.state !== "known") continue;
    const rule = builtinProperties[name],
      udp = run.udps.get(name),
      v = p.value,
      group = rule?.group;
    if (group && group !== "donttest dontcompare" && p.origin !== "builtin" && enabled(v)) {
      if (groups.has(group))
        run.report(
          "property.exclusive",
          "Mutually exclusive properties " + group + ".",
          d.declaration.range,
        );
      groups.add(group);
    }
    if (udp?.constraint === "componentwidth" && v.kind === "integer") {
      const width = int(d, d.kind + "width");
      if (width > 0n && exceeds(v.value, width))
        run.report(
          "udp.componentwidth",
          "Property '" + name + "' exceeds component width.",
          d.declaration.range,
        );
    }
    if (name === "reset" && v.kind === "integer" && exceeds(v.value, int(d, "fieldwidth", 1n)))
      run.report("field.reset", "Reset exceeds field width.", d.syntax.range);
    checkReference(run, d, name, v, udp?.type ?? rule?.type ?? "ref");
  }
}
function field(run: Session, d: Draft) {
  const sw = member(d, "sw"),
    hw = member(d, "hw"),
    width = int(d, "fieldwidth"),
    range = d.syntax.range;
  const writable = ["w", "rw", "wr", "w1", "rw1"].includes(sw);
  if (
    (flag(d, "rclr") || flag(d, "rset") || value(d, "onread")) &&
    !["r", "rw", "wr", "rw1"].includes(sw)
  )
    run.report("field.read-access", "Read side effects require software read access.", range);
  if ((flag(d, "woclr") || flag(d, "woset") || value(d, "onwrite")) && !writable)
    run.report("field.write-access", "Write side effects require software write access.", range);
  if (["w1", "rw1"].includes(hw))
    run.report("field.hw-access", "Hardware cannot use write-once access.", range);
  for (const name of [
    "incrvalue",
    "decrvalue",
    "incrsaturate",
    "decrsaturate",
    "saturate",
    "incrthreshold",
    "decrthreshold",
    "threshold",
  ]) {
    if (exceeds(int(d, name), width))
      run.report("counter.width", name + " exceeds field width.", range);
  }
  for (const name of ["incrwidth", "decrwidth"]) {
    const n = int(d, name);
    if (!n || n > width)
      run.report("counter.width", name + " must be within the field width.", range);
  }
  const encode = value(d, "encode");
  if (encode?.kind === "enumType" && encode.members.some((m) => exceeds(m.value, width)))
    run.report("enum.width", "Encoded values exceed field width.", range);
  if (flag(d, "singlepulse") && (width !== 1n || int(d, "reset", -1n) !== 0n))
    run.report("field.singlepulse", "singlepulse requires a one-bit field with reset zero.", range);
  if (
    hw === "w" &&
    writable &&
    !["intr", "counter", "sticky", "stickybit", "we", "wel"].some((k) => enabled(value(d, k)))
  )
    run.report("field.access", "Hardware writes require a write enable.", range);
}
const differences = new Set("desc name onread onwrite rclr rset sw woclr woset".split(" "));
function stringify(v?: RdlValue) {
  return JSON.stringify(v, (_key, item: unknown) =>
    typeof item === "bigint" ? String(item) : item,
  );
}
function compare(run: Session, d: Draft, primary: Draft) {
  for (const name of Object.keys(builtinProperties)) {
    if (differences.has(name)) continue;
    const a = value(d, name),
      b = value(primary, name);
    if (a === b || (a?.kind === "integer" && b?.kind === "integer" && a.value === b.value))
      continue;
    if (stringify(a) !== stringify(b))
      run.report(
        "alias.property",
        "Alias property '" + name + "' must match the primary.",
        d.syntax.range,
      );
  }
}
function alias(run: Session, d: Draft) {
  const p = d.primary;
  if (d.kind !== "reg" || p?.kind !== "reg" || p === d || p.alias)
    return run.report("alias.target", "Expected a primary register.", d.syntax.range);
  if (int(d, "regwidth") !== int(p, "regwidth"))
    run.report("alias.width", "Alias width must match primary.", d.syntax.range);
  if (d.external !== p.external)
    run.report("alias.storage", "Alias storage must match primary.", d.syntax.range);
  compare(run, d, p);
  for (const f of d.children) {
    if (f.kind !== "field") continue;
    const target = run.paths.get(p.path + "." + f.name);
    if (target) compare(run, f, target);
    if (!target || target.kind !== "field" || f.lsb !== target.lsb || f.msb !== target.msb)
      run.report(
        "alias.fields",
        "Alias fields must match primary names and positions.",
        f.syntax.range,
      );
  }
}
function bridges(run: Session) {
  const shared = new Map<Draft["declaration"], Set<Draft>>();
  for (const d of run.paths.values()) {
    if (flag(d, "bridge")) {
      const views = d.children.filter((c) => c.kind !== "signal" && flag(c, "ispresent"));
      if (d.parent || views.length < 2 || views.some((c) => c.kind !== "addrmap"))
        run.report(
          "bridge.invalid",
          "A bridge requires at least two address map views at the root.",
          d.syntax.range,
        );
    }
    if (!flag(d, "shared") || !flag(d, "ispresent")) continue;
    let view = d.parent;
    while (view?.parent && !flag(view.parent, "bridge")) view = view.parent;
    if (!view?.parent || view.kind !== "addrmap") {
      run.report("bridge.invalid", "Shared registers require a bridge view.", d.syntax.range);
      continue;
    }
    const views = shared.get(d.declaration) ?? new Set<Draft>();
    views.add(view);
    shared.set(d.declaration, views);
  }
  for (const [decl, views] of shared)
    if (views.size < 2)
      run.report("bridge.invalid", "A shared register must occur in multiple views.", decl.range);
}
export function validate(run: Session) {
  bridges(run);
  for (const d of run.paths.values()) {
    properties(run, d);
    if (d.kind === "field") field(run, d);
    if (d.alias) alias(run, d);
  }
}
