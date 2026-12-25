import type {
  AddressableInstance,
  EnumMemberValue,
  EnumTypeValue,
  FieldInstance,
  Instance,
  PropertyValue,
  SignalInstance,
} from "../map/index.js";
import type { Difference, Impact } from "./types.js";
import {
  canonical,
  namesOf,
  sameValue,
  seenFrom,
  unresolved,
  valueText,
  type Resolve,
} from "./content.js";
import { dimensionsImpact, isGrown, newBitsImpact, propertyImpact } from "./impact.js";
import { pairUnique, alignNames } from "./align.js";
import type { Matches } from "./match.js";

interface InstancePair {
  readonly before: Instance;
  readonly after: Instance;
}
export interface Rules {
  readonly matches: Pick<Matches, "pathAfter" | "isLone">;
  /** True if a map can hold unavailable values. */
  readonly partial: boolean;
}
type Text = (resolve: Resolve) => string;
/**
 * Compares two values that differ, by the instances that their references lead to. The result is
 * absent if only a container of both the pair and the target has another path.
 */
function referenceImpact(
  before: Text,
  after: Text,
  pair: InstancePair,
  { matches, partial }: Rules,
  otherwise: () => Impact,
): Impact | undefined {
  if (before(matches.pathAfter) === after(unresolved)) {
    const from = before(seenFrom(pair.before, matches.pathAfter));
    return from === after(seenFrom(pair.after, unresolved)) ? undefined : "renamed";
  }
  if (!partial) return otherwise();
  // No pair is inferred in an incomplete map, so two targets without a counterpart can be one.
  const hideLone = (side: "before" | "after", resolve: Resolve): Resolve => {
    return (path) => (matches.isLone(side, path) ? "?" : resolve(path));
  };
  const old = before(hideLone("before", matches.pathAfter));
  return old === after(hideLone("after", unresolved)) ? "unknown" : otherwise();
}
/** The instance itself holds these values. */
const attributes = new Set(
  "regwidth accesswidth memwidth mementries signalwidth fieldwidth".split(" "),
);
const reduced = (before: number | bigint, after: number | bigint, otherwise: Impact): Impact =>
  after < before ? "breaking" : otherwise;

function signalDifferences(before: SignalInstance, after: SignalInstance, out: Difference[]) {
  const [a, b] = [before.signalWidth, after.signalWidth];
  if (a !== b)
    out.push({ kind: "signalWidth", before: a, after: b, impact: reduced(a, b, "behavior") });
}
function layoutDifferences(
  before: AddressableInstance,
  after: AddressableInstance,
  rules: Rules,
  out: Difference[],
) {
  if (before.address !== after.address)
    out.push({ kind: "address", before: before.address, after: after.address, impact: "breaking" });
  const [a, b] = [before.dimensions, after.dimensions];
  if ((a.length || b.length) && a.join() !== b.join())
    out.push({ kind: "dimensions", before: a, after: b, impact: dimensionsImpact(a, b) });
  if (before.stride !== after.stride && a.length && b.length)
    out.push({ kind: "stride", before: before.stride, after: after.stride, impact: "breaking" });
  if (before.kind === "reg" && after.kind === "reg") {
    const [x, y] = [before.aliasTarget, after.aliasTarget];
    if (x !== y) {
      const text = (path?: string) => (resolve: Resolve) => (path ? resolve(path) : "");
      const breaking = () => "breaking" as const;
      const impact = referenceImpact(text(x), text(y), { before, after }, rules, breaking);
      if (impact) out.push({ kind: "aliasTarget", before: x, after: y, impact });
    }
    if (before.virtual !== after.virtual)
      out.push({
        kind: "virtual",
        before: before.virtual,
        after: after.virtual,
        impact: "behavior",
      });
    widthDifference("regWidth", before.regWidth, after.regWidth, "behavior", out);
    widthDifference("accessWidth", before.accessWidth, after.accessWidth, "breaking", out);
  }
  if (before.kind === "mem" && after.kind === "mem") {
    widthDifference("memWidth", before.memWidth, after.memWidth, "breaking", out);
    const [a, b] = [before.memEntries, after.memEntries];
    if (a !== b)
      out.push({ kind: "memEntries", before: a, after: b, impact: reduced(a, b, "additive") });
  }
}
function widthDifference(
  kind: "regWidth" | "accessWidth" | "memWidth",
  before: number,
  after: number,
  increased: Impact,
  out: Difference[],
) {
  if (before !== after)
    out.push({ kind, before, after, impact: reduced(before, after, increased) });
}
/** `register` is the old register, which tells if the new bits of a field were free. */
function fieldDifferences(
  before: FieldInstance,
  after: FieldInstance,
  register: Instance | undefined,
  out: Difference[],
) {
  if (before.lsb !== after.lsb || before.msb !== after.msb) {
    const a = Object.freeze({ lsb: before.lsb, msb: before.msb });
    const b = Object.freeze({ lsb: after.lsb, msb: after.msb });
    if (register && isGrown(before, after)) {
      const impact = newBitsImpact(after, register, before);
      out.push({ kind: "resized", before: a, after: b, impact });
    } else out.push({ kind: "bits", before: a, after: b, impact: "breaking" });
  }
  const [a, b] = [before.interruptType, after.interruptType];
  if (a !== b) out.push({ kind: "interruptType", before: a, after: b, impact: "behavior" });
}
function resetOf({ properties, reset }: FieldInstance): PropertyValue | undefined {
  if (properties.reset || reset === undefined) return properties.reset;
  const value = Object.freeze({ kind: "integer", value: reset } as const);
  return Object.freeze({ state: "known", origin: "assignment", value });
}
const enumOf = (property: PropertyValue | undefined): EnumTypeValue | undefined =>
  property?.state === "known" && property.value.kind === "enumType" ? property.value : undefined;
type MemberSlot = { before?: EnumMemberValue; after?: EnumMemberValue };
function memberImpact({ before, after }: MemberSlot): Impact {
  if (!before) return "additive";
  return after?.value === before.value ? "renamed" : "breaking";
}
function memberDifferences(
  before: readonly EnumMemberValue[],
  after: readonly EnumMemberValue[],
  out: Difference[],
) {
  const slots: MemberSlot[] = [];
  alignNames(before, after, (a, b) => {
    slots.push({ before: a, after: b });
  });
  const removed = slots.filter((slot) => !slot.after);
  const added = slots.filter((slot) => !slot.before);
  for (const [from, to] of pairUnique(removed, added, ({ before: a, after: b }) =>
    String((a ?? b)?.value),
  )) {
    to.before = from.before;
    from.before = undefined;
  }
  for (const slot of slots) {
    const { before: a, after: b } = slot;
    if ((a || b) && (a?.name !== b?.name || a?.value !== b?.value))
      out.push({ kind: "enumMember", before: a, after: b, impact: memberImpact(slot) });
  }
}
/** The name under which an instance has a property, if it uses one of these names and no other. */
function usedName({ properties }: Instance, names: readonly string[]) {
  const [used, ...others] = names.filter((name) => {
    const property = properties[name];
    if (property?.state !== "known") return property?.state === "unavailable";
    return property.value.kind !== "boolean" || property.value.value;
  });
  return others.length ? undefined : used;
}
function canonicalProperty(name: string, { properties }: Instance): PropertyValue | undefined {
  const property = properties[name];
  if (property?.state !== "known") return property;
  return Object.freeze({ ...property, value: canonical(name, property.value)[1] });
}
/** One property can have another name on each side. It is one difference then, not two. */
function namedDifference(
  name: string,
  before: PropertyValue | undefined,
  after: PropertyValue | undefined,
  rules: Rules,
  pair: InstancePair,
  out: Difference[],
) {
  const names = namesOf(name);
  if (names.length > 1) {
    const [a, b] = [usedName(pair.before, names), usedName(pair.after, names)];
    if (a && b && a !== b) {
      if (name !== b) return;
      before = canonicalProperty(a, pair.before);
      after = canonicalProperty(b, pair.after);
      name = names[0] ?? name;
    }
  }
  propertyDifference(name, before, after, rules, pair, out);
}
function propertyDifference(
  name: string,
  before: PropertyValue | undefined,
  after: PropertyValue | undefined,
  rules: Rules,
  pair: InstancePair,
  out: Difference[],
) {
  if (attributes.has(name)) return;
  if (before?.state === "known" && after?.state === "known") {
    if (name === "name" && before.origin === "builtin" && after.origin === "builtin") return;
    if (sameValue(before.value, after.value)) return;
  } else if ((before?.state ?? "unset") === "unset" && (after?.state ?? "unset") === "unset")
    return;
  if (name === "encode" && before?.state !== "unavailable" && after?.state !== "unavailable") {
    const [a, b] = [enumOf(before), enumOf(after)];
    memberDifferences(a?.members ?? [], b?.members ?? [], out);
    if (!a || !b || a.name === b.name) return;
  }
  const strict = () => propertyImpact(name, before, after, pair);
  const [a, b] = [before, after].map((p) => (p?.state === "known" ? p.value : undefined));
  const impact =
    a && b && a.kind === b.kind
      ? referenceImpact(
          (r) => valueText(a, r),
          (r) => valueText(b, r),
          pair,
          rules,
          strict,
        )
      : strict();
  if (!impact) return;
  if (name === "doc_group") out.push({ kind: "folder", before, after, impact });
  else out.push({ kind: "property", name, before, after, impact });
}
/** This loop takes most of the time of a comparison. Most values are the same object in both maps. */
function propertyDifferences(before: Instance, after: Instance, rules: Rules, out: Difference[]) {
  const [a, b] = [before.properties, after.properties];
  const pair = { before, after };
  let onlyAfter = 0;
  for (const name in a) {
    const x = a[name];
    const y = b[name];
    if (x !== y) namedDifference(name, x, y, rules, pair, out);
    else if (rules.partial && x?.state === "unavailable")
      out.push({ kind: "property", name, before: x, after: y, impact: "unknown" });
    if (y) onlyAfter--;
  }
  for (const name in b) if (name) onlyAfter++;
  if (onlyAfter)
    for (const name in b) if (!a[name]) namedDifference(name, undefined, b[name], rules, pair, out);
}
/** A caller can create a map that has a reset value but no property for it. */
function resetDifference(
  before: FieldInstance,
  after: FieldInstance,
  rules: Rules,
  out: Difference[],
) {
  if (before.reset === after.reset || before.properties.reset || after.properties.reset) return;
  propertyDifference("reset", resetOf(before), resetOf(after), rules, { before, after }, out);
}
/**
 * The values that differ in a pair, but not its place in the hierarchy. For a field, `register` is
 * the old register.
 */
export function differencesOf(
  before: Instance,
  after: Instance,
  rules: Rules,
  register?: Instance,
): Difference[] {
  const out: Difference[] = [];
  if (before.name !== after.name)
    out.push({ kind: "name", before: before.name, after: after.name, impact: "renamed" });
  if (before.kind === "field" && after.kind === "field") {
    fieldDifferences(before, after, register, out);
    resetDifference(before, after, rules, out);
  } else if (before.kind === "signal" && after.kind === "signal")
    signalDifferences(before, after, out);
  else if ("address" in before && "address" in after) {
    layoutDifferences(before, after, rules, out);
    const [a, b] = [before.external, after.external];
    if (a !== b) out.push({ kind: "external", before: a, after: b, impact: "behavior" });
  }
  propertyDifferences(before, after, rules, out);
  for (const difference of out) Object.freeze(difference);
  return out;
}
