import { builtinProperties, sideEffectOf, synonymsOf } from "../elaborate/index.js";
import type {
  FieldInstance,
  Instance,
  PropertyValue,
  RdlValue,
  ReferenceValue,
} from "../map/index.js";

/** Turns a path of one map into text that is equal for two paths that lead to the same instance. */
export type Resolve = (path: string) => string;

export const unresolved: Resolve = (path) => path;
const pathOf = (value: ReferenceValue) => value.path.map((segment) => segment.name).join(".");
function referenceText(value: ReferenceValue, resolve: Resolve) {
  const indices = value.path.flatMap((segment) => segment.indices ?? []).join(",");
  const output = value.property && synonymsOf(value.property)[0];
  return `>${resolve(pathOf(value))}[${indices}]${output ?? ""}`;
}
/**
 * A path in two parts: the innermost container that also holds `reader`, and the way from there. Two
 * paths have the same text if this container is the same and the way too.
 */
export function seenFrom(reader: Instance, resolve: Resolve): Resolve {
  const own = reader.path.split(".");
  return (path) => {
    const names = path.split(".");
    const different = names.findIndex((name, i) => name !== own[i]);
    const start = different < 0 ? names.length : different;
    return `${resolve(names.slice(0, start).join("."))}:${names.slice(start).join(".")}`;
  };
}
/** Two values have the same text if they mean the same. The width of a number has no effect. */
export function valueText(value: RdlValue, resolve: Resolve): string {
  switch (value.kind) {
    case "boolean":
      return value.value ? "true" : "false";
    case "integer":
      return String(value.value);
    case "string":
      return JSON.stringify(value.value);
    case "enum":
      return `${value.enumName}::${value.memberName}=${value.value}`;
    case "enumType":
      return `${value.name}{${value.members
        .map((m) => `${m.name}=${m.value}`)
        .sort()
        .join()}}`;
    case "array":
      return `[${value.elements.map((element) => valueText(element, resolve)).join()}]`;
    case "struct": {
      const names = Object.keys(value.fields).sort();
      const fields = names.map((name) => {
        const field = value.fields[name];
        return field ? `${name}:${valueText(field, resolve)}` : name;
      });
      return `${value.declaredType ?? value.structType}{${fields.join()}}`;
    }
    case "reference":
      return referenceText(value, resolve);
  }
}
/** Compares scalars without making text, because most values are scalars. */
export function sameValue(before: RdlValue, after: RdlValue) {
  if (before === after) return true;
  if (before.kind !== after.kind) return false;
  if (before.kind === "integer" && after.kind === "integer") return before.value === after.value;
  if (before.kind === "boolean" && after.kind === "boolean") return before.value === after.value;
  if (before.kind === "string" && after.kind === "string") return before.value === after.value;
  if (before.kind === "enum" && after.kind === "enum")
    return (
      before.memberName === after.memberName &&
      before.value === after.value &&
      before.enumName === after.enumName
    );
  return valueText(before, unresolved) === valueText(after, unresolved);
}
/** Each of the short names is one value of the first property. */
export const readEffects = ["onread", "rclr", "rset"];
export const writeEffects = ["onwrite", "woclr", "woset"];
const effectNames = new Map(
  [readEffects, writeEffects].flatMap((names) => names.map((name) => [name, names])),
);
/** All names that the source can use for a property. `canonical` turns each one into the first. */
export const namesOf = (name: string) => effectNames.get(name) ?? synonymsOf(name);
export function canonical(name: string, value: RdlValue): [name: string, value: RdlValue] {
  const [first = name] = namesOf(name);
  const effect = value.kind === "boolean" && value.value ? sideEffectOf(name) : undefined;
  return [first, effect ?? value];
}
/** Text explains the hardware. A user can attach any other value to change it. */
export function isDocumentation(name: string, value: RdlValue) {
  if (name === "name" || name === "desc") return true;
  return !builtinProperties[name] && value.kind === "string";
}
/**
 * True if a field only marks bits that have no use. SystemRDL has no property for this, so the name
 * is the only sign.
 */
export const isReserved = ({ name }: FieldInstance) =>
  /^_?(?:rsvd|reserved|unused|undefined|unimplemented)(?:_?\d+(?:_\d+)*)?$/iu.test(name);
function propertyText(
  instance: Instance,
  name: string,
  property: PropertyValue,
  { documentation, resolve }: ContentRules,
) {
  if (property.state === "unavailable") return `${name}?${instance.path}`;
  if (property.state === "unset" || property.origin === "builtin") return;
  if (!documentation && isDocumentation(name, property.value)) return;
  const initial = builtinProperties[name]?.default;
  if (initial && sameValue(property.value, initial)) return;
  const [first, value] = canonical(name, property.value);
  return `${first}=${valueText(value, resolve)}`;
}
export interface ContentRules {
  readonly documentation: boolean;
  readonly resolve: Resolve;
}
function layoutText(instance: Instance, resolve: Resolve) {
  if (instance.kind === "field")
    return `${instance.reset} ${instance.interruptType} ${instance.lsb <= instance.msb}`;
  if (instance.kind === "signal") return instance.signalWidth;
  const array = `${instance.external} ${instance.dimensions.join("*")}+${instance.stride}`;
  if (instance.kind === "mem") return `${array} ${instance.memWidth} ${instance.memEntries}`;
  if (instance.kind !== "reg") return array;
  const alias = instance.aliasTarget && resolve(instance.aliasTarget);
  return `${array} ${instance.regWidth} ${instance.accessWidth} ${instance.virtual} ${alias}`;
}
/** Where an instance is in its parent. */
export function placeText(instance: Instance, parent?: Instance) {
  if (instance.kind === "signal") return "";
  if (instance.kind === "field")
    return `${Math.min(instance.lsb, instance.msb)}+${Math.abs(instance.lsb - instance.msb)}`;
  const base = parent && "address" in parent ? parent.address : 0n;
  return String(instance.address - base);
}
/**
 * Two instances have the same text if they differ only in name and place. A reference to a part of
 * the instance counts as equal, because it moves with the instance. The order in the source has no
 * meaning, because each child has its place.
 */
export function contentText(root: Instance, rules: ContentRules): string {
  const inside = root.path + ".";
  const resolve: Resolve = (path) =>
    path === root.path || path.startsWith(inside)
      ? "." + path.slice(root.path.length)
      : rules.resolve(path);
  const local = { ...rules, resolve };
  function text(instance: Instance): string {
    const properties: string[] = [];
    for (const name in instance.properties) {
      const property = instance.properties[name];
      const line = property && propertyText(instance, name, property, local);
      if (line) properties.push(line);
    }
    const children = instance.children.map(
      (child) => `${child.name}@${placeText(child, instance)}${text(child)}`,
    );
    const own = `${instance.kind} ${layoutText(instance, resolve)}`;
    return `(${own};${properties.sort().join(";")};${children.sort().join("")})`;
  }
  return text(root);
}
