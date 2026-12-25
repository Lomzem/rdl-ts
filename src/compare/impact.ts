import type { FieldInstance, Instance, PropertyValue } from "../map/index.js";
import type { BitRange, Difference, Impact } from "./types.js";
import { isDocumentation, isReserved } from "./content.js";

const order: readonly Impact[] = [
  "documentation",
  "additive",
  "renamed",
  "behaviour",
  "unknown",
  "breaking",
];
const rank = Object.fromEntries(order.map((impact, i) => [impact, i]));
export function countByImpact(items: Iterable<{ readonly impact: Impact }>) {
  const counts = {
    documentation: 0,
    additive: 0,
    renamed: 0,
    behaviour: 0,
    unknown: 0,
    breaking: 0,
  };
  for (const { impact } of items) counts[impact]++;
  return Object.freeze(counts);
}

export function strictest(items: Iterable<{ readonly impact: Impact }>): Impact {
  let result: Impact = "documentation";
  for (const { impact } of items) if ((rank[impact] ?? 0) > (rank[result] ?? 0)) result = impact;
  return result;
}

interface Access {
  readonly read: number;
  readonly write: number;
}
const accesses: Readonly<Record<string, Access>> = {
  na: { read: 0, write: 0 },
  r: { read: 1, write: 0 },
  w1: { read: 0, write: 1 },
  w: { read: 0, write: 2 },
  rw1: { read: 1, write: 1 },
  rw: { read: 1, write: 2 },
  wr: { read: 1, write: 2 },
};
function accessOf(property: PropertyValue | undefined) {
  if (property?.state === "known" && property.value.kind === "enum")
    return accesses[property.value.memberName];
}
const readEffects = ["onread", "rclr", "rset"];
const writeEffects = ["onwrite", "woclr", "woset", "singlepulse"];
const effects = [...readEffects, ...writeEffects];
/** Properties that change what a software access does, or which bits it reaches. */
const softwareProperties = new Set([...effects, "bigendian", "littleendian", "msb0", "lsb0"]);
function isUnavailable({ properties }: Instance, names: readonly string[]) {
  return names.some((name) => properties[name]?.state === "unavailable");
}
function hasEffect({ properties }: Instance, names: readonly string[]) {
  return names.some((name) => {
    const property = properties[name];
    if (property?.state !== "known") return false;
    return property.value.kind !== "boolean" || property.value.value;
  });
}
const isWriteOnce = ({ write }: Access) => write === 1;
function isReduced(a: Access | undefined, b: Access | undefined) {
  return !a || !b || b.read < a.read || b.write < a.write;
}
/** Write access that comes with a side effect, such as write-once, can break a write that was safe. */
function softwareImpact(a: Access | undefined, b: Access | undefined, instance: Instance): Impact {
  if (!a || !b || isReduced(a, b)) return "breaking";
  const gainsWrite = !a.write && b.write > 0;
  if (gainsWrite && isWriteOnce(b)) return "breaking";
  const gained = [...(!a.read && b.read ? readEffects : []), ...(gainsWrite ? writeEffects : [])];
  if (hasEffect(instance, gained)) return "breaking";
  return isUnavailable(instance, gained) ? "unknown" : "behaviour";
}
const writeGates = new Set(["swwe", "swwel", "precedence"]);
/** True if the hardware can discard a software write to a field with this value of a write gate. */
function discardsWrites(property: PropertyValue | undefined) {
  if (property?.state !== "known") return false;
  const { value } = property;
  if (value.kind === "enum") return value.memberName === "hw";
  return value.kind !== "boolean" || value.value;
}
function gateImpact(after: PropertyValue | undefined, old: Instance): Impact {
  if (!discardsWrites(after)) return "behaviour";
  if (isUnavailable(old, ["sw"])) return "unknown";
  return accessOf(old.properties.sw)?.write === 0 ? "behaviour" : "breaking";
}
export function propertyImpact(
  name: string,
  before: PropertyValue | undefined,
  after: PropertyValue | undefined,
  pair: { readonly before: Instance; readonly after: Instance },
): Impact {
  if (before?.state === "unavailable" || after?.state === "unavailable") return "unknown";
  if (name === "doc_group") return "documentation";
  if (name === "sw") return softwareImpact(accessOf(before), accessOf(after), pair.after);
  if (writeGates.has(name)) return gateImpact(after, pair.before);
  if (name === "hw") return isReduced(accessOf(before), accessOf(after)) ? "breaking" : "behaviour";
  if (softwareProperties.has(name)) return "breaking";
  if (name === "encode") return "renamed";
  const values = [before, after].flatMap((p) => (p?.state === "known" ? [p.value] : []));
  if (values.every((value) => isDocumentation(name, value))) return "documentation";
  return "behaviour";
}

const widthOf = ({ lsb, msb }: BitRange) => Math.abs(lsb - msb) + 1;
/** True if each old bit of a field is still at its old place and the field has more bits. */
export function isGrown(before: BitRange, after: BitRange) {
  const turned = before.lsb !== before.msb && before.lsb > before.msb !== after.lsb > after.msb;
  return before.lsb === after.lsb && !turned && widthOf(after) > widthOf(before);
}
function overlaps(a: BitRange, b: BitRange) {
  return (
    Math.max(a.lsb, a.msb) >= Math.min(b.lsb, b.msb) &&
    Math.max(b.lsb, b.msb) >= Math.min(a.lsb, a.msb)
  );
}
/** The bits of a field that an old field with the same lowest bit does not have. */
function addedBits(before: BitRange, after: BitRange): BitRange {
  return { lsb: before.msb + Math.sign(after.msb - after.lsb), msb: after.msb };
}
/**
 * The class of bits that `field` has and `before` does not. Software for the old map writes zero to
 * free bits and ignores what it reads from them.
 */
export function newBitsImpact(
  field: FieldInstance,
  register: Instance,
  before?: FieldInstance,
): Impact {
  const bits = before ? addedBits(before, field) : field;
  const isUsed = (other: Instance) =>
    other.kind === "field" && !isReserved(other) && overlaps(other, bits);
  if (register.children.some(isUsed)) return "breaking";
  const { reset, sw } = field.properties;
  if (isUnavailable(field, ["reset", "sw", ...effects])) return "unknown";
  const access = accessOf(sw);
  if (hasEffect(field, effects) || (access && isWriteOnce(access))) return "behaviour";
  if (reset?.state === "known" && reset.value.kind !== "integer") return "behaviour";
  const known = BigInt(before ? widthOf(before) : 0);
  return (field.reset ?? 0n) >> known === 0n ? "additive" : "behaviour";
}
/** The class of a field that only one of the two registers has. `register` is the old one. */
export function loneFieldImpact(
  status: "added" | "removed",
  field: FieldInstance,
  register: Instance,
): Impact {
  if (isReserved(field)) return "documentation";
  return status === "removed" ? "breaking" : newBitsImpact(field, register);
}
/** No use of the bits of a reserved field can change. A value that is not available stays unknown. */
export function reservedDifference(difference: Difference): Difference {
  if (difference.impact === "unknown") return difference;
  return Object.freeze({ ...difference, impact: "documentation" });
}
/** More elements in the outermost dimension leave the address of each old element as it was. */
export function dimensionsImpact(before: readonly bigint[], after: readonly bigint[]): Impact {
  const [outerBefore, ...innerBefore] = before;
  const [outerAfter, ...innerAfter] = after;
  const grown = outerBefore !== undefined && outerAfter !== undefined && outerAfter > outerBefore;
  return grown && innerBefore.join() === innerAfter.join() ? "additive" : "breaking";
}
