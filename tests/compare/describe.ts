import assert from "node:assert/strict";
import {
  compareMaps,
  compile,
  type Difference,
  type FieldChange,
  type Instance,
  type MapComparison,
  type PropertyValue,
  type RdlValue,
  type RegisterMap,
} from "../../src/index.js";
import { adoptMap } from "../../src/map/index.js";

export function mapOf(text: string): RegisterMap {
  const result = compile(text);
  assert(result.status === "valid", JSON.stringify(result.diagnostics) + "\n" + text);
  return result.map;
}
/** A map that can be incomplete. */
export function anyMapOf(text: string): RegisterMap {
  const result = compile(text);
  assert(result.status !== "failed", JSON.stringify(result.diagnostics) + "\n" + text);
  return result.map;
}
export function valueText(value: RdlValue): string {
  switch (value.kind) {
    case "enum":
      return value.memberName;
    case "enumType":
      return value.name;
    case "array":
      return `[${value.elements.map(valueText).join()}]`;
    case "struct":
      return Object.values(value.fields).map(valueText).join("+");
    case "reference":
      return value.path.map((segment) => segment.name).join(".");
    case "boolean":
    case "integer":
    case "string":
      return String(value.value);
  }
}
function propertyText(property: PropertyValue | undefined) {
  if (!property) return "-";
  return property.state === "known" ? valueText(property.value) : property.state;
}
function sides(difference: Difference): [string, string, string] {
  const { kind } = difference;
  switch (kind) {
    case "property":
      return [difference.name, propertyText(difference.before), propertyText(difference.after)];
    case "folder":
      return [kind, propertyText(difference.before), propertyText(difference.after)];
    case "bits":
    case "resized": {
      const [a, b] = [difference.before, difference.after];
      return [kind, `${a.msb}:${a.lsb}`, `${b.msb}:${b.lsb}`];
    }
    case "enumMember": {
      const [a, b] = [difference.before, difference.after];
      return [kind, a ? `${a.name}=${a.value}` : "-", b ? `${b.name}=${b.value}` : "-"];
    }
    case "dimensions":
      return [kind, `[${difference.before.join()}]`, `[${difference.after.join()}]`];
    case "name":
    case "parent":
    case "address":
    case "stride":
    case "regWidth":
    case "accessWidth":
    case "memWidth":
    case "memEntries":
    case "signalWidth":
    case "external":
    case "virtual":
    case "aliasTarget":
    case "interruptType":
      return [kind, String(difference.before ?? "-"), String(difference.after ?? "-")];
  }
}
function lines(change: FieldChange): string[] {
  if (change.status !== "changed")
    return [`${change.status} ${(change.before ?? change.after).path} ${change.impact}`];
  const label = change.after.path + (change.inferred ? "?" : "");
  return change.differences.map((difference) => {
    const [name, before, after] = sides(difference);
    return `${label} ${name} ${before} > ${after} ${difference.impact}`;
  });
}
/** One line for each fact in a comparison. A question mark follows the path of an inferred pair. */
export function describeChanges({ changes }: MapComparison): string[] {
  return changes.flatMap((change) => {
    if (change.status === "shifted") {
      const paths = change.members.map((pair) => pair.after.path + (pair.inferred ? "?" : ""));
      return [`shifted ${change.delta} ${paths.join(" ")} ${change.impact}`];
    }
    if (change.status !== "changed")
      return [`${change.status} ${(change.before ?? change.after).path} ${change.impact}`];
    const { after, inferred, differences } = change;
    const own = differences.map((difference) => {
      const [name, from, to] = sides(difference);
      return `${after.path}${inferred ? "?" : ""} ${name} ${from} > ${to} ${difference.impact}`;
    });
    return [...own, ...change.fields.flatMap(lines)];
  });
}
export const compareTexts = (before: string, after: string) =>
  describeChanges(compareMaps(mapOf(before), mapOf(after)));

/** Where an instance and its values come from in the source, which differs between two texts. */
const places = new Set(["provenance", "source", "definition"]);
function ownFingerprint(instance: Instance) {
  return JSON.stringify({ ...instance, children: [] }, (key, item: unknown) => {
    if (places.has(key)) return;
    return typeof item === "bigint" ? `${item}n` : item;
  });
}
/** Gives each instance of a tree the text of its whole subtree. */
function fingerprints(roots: readonly Instance[]) {
  const texts = new Map<Instance, string>();
  function add(instance: Instance): string {
    const text = `${ownFingerprint(instance)}(${instance.children.map(add).join()})`;
    texts.set(instance, text);
    return text;
  }
  roots.forEach(add);
  return texts;
}
/** The map `after`, but each subtree that is equal in `before` is the same object as there. */
export function shareInstances(before: RegisterMap, after: RegisterMap): RegisterMap {
  const known = new Map([...fingerprints(before.roots)].map(([node, text]) => [text, node]));
  const texts = fingerprints(after.roots);
  function share(node: Instance): Instance {
    const same = known.get(texts.get(node) ?? "");
    return same ?? Object.freeze({ ...node, children: Object.freeze(node.children.map(share)) });
  }
  return adoptMap({ complete: after.complete, roots: after.roots.map(share) });
}
