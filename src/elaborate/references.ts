import type { RdlValue, ReferenceValue } from "../values/index.js";
import { componentKinds, COST, enabled, flag, int, value, type Session } from "./session.js";
import { synonymsOf } from "./properties.js";
import { members, memberType } from "./structs.js";
import type { Draft } from "./types.js";
const hardware = new Set(
  "anded ored xored swacc swmod intr halt overflow underflow incrthreshold decrthreshold threshold incrsaturate decrsaturate saturate hwset hwclr we wel incr decr hwenable hwmask next reset resetsignal enable mask haltenable haltmask swwe swwel incrvalue decrvalue".split(
    " ",
  ),
);
const matching = new Set(
  "reset next hwenable hwmask enable mask haltenable haltmask incrthreshold decrthreshold incrsaturate decrsaturate saturate threshold".split(
    " ",
  ),
);
const single = new Set("we wel hwset hwclr swwe swwel incr decr resetsignal".split(" "));
/** Whether a property can be the target of a reference (annex G), for some component at least. */
export const isReferenceable = (run: Session, name: string) =>
  hardware.has(name) || run.udps.has(name);
/** Outputs that every field has. A property of the same name only makes them visible to hardware. */
const outputs = new Set("anded ored xored swacc swmod".split(" "));
/** Outputs that every counter has (9.8.2.1), and its signals for one step. */
const counterOutputs = new Set(
  "overflow underflow incrsaturate decrsaturate saturate incr decr".split(" "),
);
/** For the value of a step, the property that lets hardware give it. */
const steps = new Map([
  ["incrvalue", "incrwidth"],
  ["decrvalue", "decrwidth"],
]);
/** For each output of a counter that wraps, the property that keeps the counter from it. */
const limits = new Map([
  ["overflow", "incrsaturate"],
  ["underflow", "decrsaturate"],
]);
/** Whether a signal has a formal active state (8.2.1). */
export const hasLevel = (signal: Draft) => flag(signal, "activehigh") || flag(signal, "activelow");
/** The name of the property that keeps a counter from ever setting an output. */
export function limitOf(d: Draft, output: string) {
  return synonymsOf(limits.get(output) ?? "").find((name) => enabled(value(d, name)));
}
const opposites = new Map([
  ["we", "wel"],
  ["wel", "we"],
  ["swwe", "swwel"],
  ["swwel", "swwe"],
]);
/** Properties whose value is as wide as the field. */
const wide = new Set("reset next hwenable hwmask enable mask haltenable haltmask".split(" "));
/** Whether a counter has a step without an assignment to it, which is 1. */
function hasStep({ assigned }: Draft, value: string) {
  const width = steps.get(value);
  if (!width || assigned.includes(width)) return false;
  const isDown = assigned.some((name) => name.startsWith("decr") || name === "underflow");
  const isUp = assigned.some((name) => /^(?:incr|(?:overflow|saturate|threshold)$)/.test(name));
  return value === "decrvalue" ? isDown : isUp || !isDown;
}
function exists(run: Session, t: Draft, key: string) {
  if (run.udps.has(key)) return Object.hasOwn(t.properties, key);
  if (!hardware.has(key)) return false;
  if (key === "intr" || key === "halt") {
    // A field has a property `intr`, but only a register has the output (annex G).
    if (t.kind !== "reg") return false;
    run.spend(t.children.length * COST.scope);
    return t.children.some(
      (f) => flag(f, "intr") && (key === "intr" || value(f, "haltenable") || value(f, "haltmask")),
    );
  }
  if (t.kind === "field" && outputs.has(key)) return true;
  if (t.kind === "field" && flag(t, "counter") && (counterOutputs.has(key) || hasStep(t, key)))
    return true;
  const names = [...synonymsOf(key), opposites.get(key) ?? key];
  return names.some((name) => enabled(value(t, name)));
}
function hardwareReference(run: Session, d: Draft, t: Draft, name: string, v: ReferenceValue) {
  const range = d.syntax.range;
  const narrow = v.property !== undefined && !wide.has(v.property);
  const width = narrow ? 1n : int(t, t.kind === "signal" ? "signalwidth" : "fieldwidth", 1n);
  const own = int(d, "fieldwidth", 1n);
  // The value of a step can be a number, which does not tell how many bits a reference has.
  if (!v.property || !steps.has(v.property)) {
    if (matching.has(name) && width !== own)
      run.report("reference.width", "Reference must match the field width.", range);
    if (steps.has(name) && width > own)
      run.report("reference.width", "Reference is wider than the counter.", range);
    if (single.has(name) && width !== 1n)
      run.report("reference.width", "Expected a one-bit reference.", range);
  }
  if (name === "resetsignal" && (t.kind !== "signal" || v.property))
    run.report("reference.type", "resetsignal must reference a signal.", range);
  if (name === "reset" && (!["field", "signal"].includes(t.kind) || v.property))
    run.report("reference.type", "Reset must reference a field or signal.", range);
  if ((name === "next" || name === "reset") && t === d)
    run.report("reference.self", "A field cannot reference itself here.", range);
}
export function checkReference(
  run: Session,
  d: Draft,
  name: string,
  v: RdlValue,
  expected: string,
) {
  if (v.kind === "array") {
    for (const item of v.elements)
      checkReference(run, d, name, item, expected.replace(/\[\]$/u, ""));
    return;
  }
  if (v.kind === "struct") {
    const defs = members(run, d.scope, v.structType);
    for (const [key, item] of Object.entries(v.fields)) {
      const m = defs.get(key);
      checkReference(run, d, name, item, m ? memberType(m) : "");
    }
    return;
  }
  if (v.kind !== "reference") return;
  let target: Draft | undefined;
  for (const [i, { name: part, indices }] of v.path.entries()) {
    if (!run.spend(COST.scope)) return;
    target = i && !target ? undefined : run.paths.child(target, part);
    if (!target || !indices || !run.spend(indices.length * COST.step)) continue;
    const { dimensions } = target;
    if (
      indices.length !== dimensions.length ||
      indices.some((index, k) => index >= (dimensions[k] ?? 0n))
    )
      run.report("reference.index", "Array index is outside its dimensions.", d.syntax.range);
  }
  const path = () => v.path.map((part) => part.name).join(".");
  if (!target) return run.unknown("reference.missing", "target", path(), d.syntax.range);
  if (v.property && !exists(run, target, v.property))
    run.report(
      "reference.property",
      "No referenceable property '" + v.property + "' on '" + path() + "'.",
      d.syntax.range,
    );
  const limit = v.property && limitOf(target, v.property);
  if (limit)
    run.warn(
      "property.tool-dependent",
      `systemrdl-compiler rejects a reference to '${v.property}' of a field with '${limit}'.`,
      d.syntax,
    );
  // One warning for the signal is enough, although many fields can use it.
  if (name === "resetsignal" && !hasLevel(target) && !flag(target, "field_reset"))
    run.warn(
      "property.tool-dependent",
      `systemrdl-compiler rejects '${target.name}' in 'resetsignal', because it has no 'activehigh' or 'activelow'.`,
      target.syntax,
    );
  if (!run.udps.has(name)) hardwareReference(run, d, target, name, v);
  if (componentKinds.has(expected) && target.kind !== expected)
    run.report("reference.type", "Expected a " + expected + " reference.", d.syntax.range);
  if (!target.present)
    run.report(
      "reference.absent",
      "Reference targets absent instance '" + path() + "'.",
      d.syntax.range,
    );
}
