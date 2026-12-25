import { builtinProperties, synonymsOf } from "./properties.js";
import {
  enabled,
  flag,
  int,
  member,
  readable,
  stringify,
  value,
  writable,
  type Session,
} from "./session.js";
import { checkReference } from "./references.js";
import { hasAccessOfMemory, warnRefusals } from "./refusals.js";
import type { Draft } from "./types.js";
import { none } from "../source/index.js";
import { bitLength, isSized, type RdlValue } from "../values/index.js";
function exclusions(run: Session, d: Draft) {
  const a = value(d, "donttest"),
    b = value(d, "dontcompare");
  const width = int(d, "fieldwidth");
  for (const mask of [a, b]) {
    if (mask?.kind !== "integer" || BigInt(mask.width ?? 0) === width) continue;
    if (mask.width !== 64 || isSized(mask) || exceeds(mask.value, width))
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
  // A number never has more digits than its own value.
  if (n <= width) return false;
  if (width > 4096n) return n !== 0n && BigInt(bitLength(n)) > width;
  return BigInt.asUintN(Number(width), n) !== n;
}
const order = new Map(Object.keys(builtinProperties).map((name, i) => [name, i]));
const rank = (name: string) => order.get(name) ?? order.size;
const byOrder = (a: string, b: string) => rank(a) - rank(b);
/** Builtin values pass every check, so only assigned properties need one. */
function assignedInOrder(run: Session, d: Draft) {
  let checked: string[] | undefined;
  for (const name of d.assigned) {
    const p = d.properties[name];
    if (p?.state !== "known") continue;
    const plain = p.value.kind === "integer" || p.value.kind === "enum";
    if (!plain || name === "reset" || run.udps.has(name)) (checked ??= []).push(name);
  }
  return checked && checked.length > 1 ? checked.sort(byOrder) : checked;
}
function touches(d: Draft, names: ReadonlySet<string>) {
  for (const name of d.assigned) if (names.has(name)) return true;
  return false;
}
const masks = new Set(["donttest", "dontcompare"]);
function properties(run: Session, d: Draft) {
  if (touches(d, masks)) exclusions(run, d);
  for (const name of assignedInOrder(run, d) ?? none) {
    const p = d.properties[name];
    if (p?.state !== "known") continue;
    const rule = builtinProperties[name],
      udp = run.udps.get(name),
      v = p.value;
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
const sideEffects = new Set("rclr rset onread woclr woset onwrite".split(" "));
/** The effects that the register itself must implement (9.6.1). */
const userEffects = [
  ["onread", "ruser"],
  ["onwrite", "wuser"],
] as const;
const counterLimits = new Set(
  "incrvalue decrvalue incrsaturate decrsaturate saturate incrthreshold decrthreshold threshold".split(
    " ",
  ),
);
const enables = new Set(["we", "wel", "swwe", "swwel"]);
const counterWidths = new Set(["incrwidth", "decrwidth"]);
const hasWideMember = (v: RdlValue, width: bigint) =>
  v.kind === "enumType" && v.members.some((m) => exceeds(m.value, width));
const writeEnables = ["intr", "counter", "sticky", "stickybit", "we", "wel"];
const drivesWrites = (d: Draft) => writeEnables.some((name) => enabled(value(d, name)));
/** Finds the combinations that Table 12 of the specification calls an error (9.4.1). */
function access(run: Session, d: Draft, sw: string, hw: string) {
  if (readable.has(sw) || readable.has(hw)) {
    if (hw === "w" && writable.has(sw) && !drivesWrites(d))
      run.warn(
        "field.access",
        "Hardware writes without a write enable replace every software write.",
        d.syntax,
      );
    return;
  }
  const message = `Nothing can read a field with sw=${sw} and hw=${hw}.`;
  // `systemrdl-compiler` accepts the others, because a property of another field can refer to one.
  if (hasAccessOfMemory(d)) return;
  if (sw === "na" || (sw === "w" && hw === "w"))
    run.report("field.unread", message, d.syntax.range);
  else run.warn("field.access", message, d.syntax);
}
function field(run: Session, d: Draft) {
  const sw = member(d, "sw"),
    hw = member(d, "hw"),
    width = int(d, "fieldwidth"),
    range = d.syntax.range;
  const canWrite = writable.has(sw);
  const effects = touches(d, sideEffects);
  if (effects && (flag(d, "rclr") || flag(d, "rset") || value(d, "onread")) && !readable.has(sw))
    run.report("field.read-access", "Read side effects require software read access.", range);
  if (effects && (flag(d, "woclr") || flag(d, "woset") || value(d, "onwrite")) && !canWrite)
    run.report("field.write-access", "Write side effects require software write access.", range);
  if (hw === "w1" || hw === "rw1")
    run.report("field.hw-access", "Hardware cannot use write-once access.", range);
  if (touches(d, enables)) {
    if ((enabled(value(d, "we")) || enabled(value(d, "wel"))) && hw !== "w" && hw !== "rw")
      run.report("field.hw-access", "A write enable requires hardware write access.", range);
    if ((enabled(value(d, "swwe")) || enabled(value(d, "swwel"))) && !canWrite)
      run.report("field.write-access", "swwe and swwel require software write access.", range);
  }
  if (touches(d, counterLimits))
    for (const name of counterLimits)
      if (exceeds(int(d, name), width))
        run.report("counter.width", name + " exceeds field width.", range);
  if (width < 1n || touches(d, counterWidths))
    for (const name of counterWidths) {
      const n = int(d, name);
      if (!n || n > width)
        run.report("counter.width", name + " must be within the field width.", range);
    }
  const encode = value(d, "encode");
  if (encode && hasWideMember(encode, width))
    run.report("enum.width", "Encoded values exceed field width.", range);
  if (flag(d, "singlepulse") && (width !== 1n || int(d, "reset", -1n) !== 0n))
    run.report("field.singlepulse", "singlepulse requires a one-bit field with reset zero.", range);
  for (const [name, kind] of userEffects)
    if (effects && !d.external && member(d, name) === kind)
      run.report("property.external", `${name}=${kind} requires an external register.`, range);
  access(run, d, sw, hw);
}
const differences = new Set("desc name onread onwrite rclr rset sw woclr woset".split(" "));
const compared = Object.keys(builtinProperties).filter(
  (name) => !differences.has(name) && synonymsOf(name)[0] === name,
);
/** The value of a property under the name that the source gives it. */
const valueOf = (d: Draft, name: string) =>
  value(d, synonymsOf(name).find((known) => enabled(value(d, known))) ?? name);
function compare(run: Session, d: Draft, primary: Draft) {
  for (const name of compared) {
    const a = valueOf(d, name),
      b = valueOf(primary, name);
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
  if (p.dimensions.length && p.dimensions.join() !== d.dimensions.join())
    run.warn(
      "alias.tool-dependent",
      `systemrdl-compiler refuses '${d.name}', because the array '${p.name}' has other dimensions.`,
      d.syntax,
    );
  compare(run, d, p);
  for (const f of d.children) {
    if (f.kind !== "field") continue;
    const target = run.paths.child(p, f.name);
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
    if (d.present && d.kind === "addrmap" && flag(d, "bridge")) {
      run.crosses = true;
      const views = d.children.filter((c) => c.kind !== "signal" && c.present);
      if (d.parent || views.length < 2 || views.some((c) => c.kind !== "addrmap"))
        run.report(
          "bridge.invalid",
          "A bridge requires at least two address map views at the root.",
          d.syntax.range,
        );
    }
    if (d.kind !== "reg" || !flag(d, "shared") || !d.present) continue;
    run.crosses = true;
    let view = d.parent;
    while (view?.parent && !flag(view.parent, "bridge")) view = view.parent;
    if (!view?.parent || view.kind !== "addrmap") {
      run.warn("bridge.shared", "Shared registers require a bridge view.", d.syntax);
      continue;
    }
    const views = shared.get(d.declaration) ?? new Set<Draft>();
    views.add(view);
    shared.set(d.declaration, views);
  }
  for (const [decl, views] of shared)
    if (views.size < 2)
      run.warn("bridge.shared", "A shared register must occur in multiple views.", decl);
}
export function validate(run: Session) {
  bridges(run);
  for (const d of run.paths.values()) {
    if (!d.present) continue;
    run.part = d.part;
    properties(run, d);
    if (d.kind === "field") field(run, d);
    if (d.kind === "reg" && flag(d, "errextbus") && !d.external)
      run.report("property.external", "errextbus requires an external register.", d.syntax.range);
    warnRefusals(run, d);
    if (d.alias) alias(run, d);
  }
  run.part = run.self;
}
