import { nullRecord, DEFAULT_LIMITS } from "../source/index.js";
import { isName, isPropertyName, parseExpression, parseDocument } from "../syntax/index.js";
import type { SyntaxNode } from "../syntax/index.js";
import type { ExternalProperty } from "../elaborate/index.js";
import { declaration } from "./render.js";
import { isPart } from "./instance.js";
import type { ComponentSpec, InstanceSpec, EditCommand } from "./types.js";

export function record(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}
export function list(value: unknown): boolean {
  return Array.isArray(value);
}
function hasTrailingLineComment(value: string) {
  const tokens = [...value.matchAll(/"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g)];
  const last = tokens.at(-1);
  return last?.[0].startsWith("//") && last.index + last[0].length === value.length;
}
function expression(value: string) {
  return typeof value === "string" && parseExpression(value).ok && !hasTrailingLineComment(value);
}
const kinds = ["addrmap", "regfile", "reg", "field", "mem", "signal"];
const ident = (text: unknown) => typeof text === "string" && isName(text);
/** A name as the source writes it, where a reserved word needs an escape. */
const written = (text: unknown) =>
  typeof text === "string" && (isName(text) || /^\\[A-Za-z_]\w*$/.test(text));
const property = (text: unknown) => typeof text === "string" && isPropertyName(text);
function expressions(
  input: Readonly<Record<string, string>> | undefined,
  isKey: (name: string) => boolean,
) {
  if (input !== undefined && !record(input)) return;
  const result = nullRecord<string>();
  for (const [name, value] of Object.entries(input ?? {})) {
    if (!isKey(name) || !expression(value)) return;
    result[name] = value;
  }
  return result;
}
type Spec = ComponentSpec | InstanceSpec;
function specs(input: readonly Spec[] | undefined, depth = 0) {
  if (input !== undefined && !list(input)) return;
  const result: Spec[] = [];
  for (const item of input ?? []) {
    const value = spec(item, depth);
    if (!value) return;
    result.push(value);
  }
  return result;
}
function spec(item: Spec, depth = 0): Spec | undefined {
  if (!record(item) || depth > DEFAULT_LIMITS.syntaxDepth) return;
  const { kind, name, range, address } = item;
  if (name !== undefined && !written(name)) return;
  if (item.dimensions !== undefined && !list(item.dimensions)) return;
  const dimensions = [...(item.dimensions ?? [])];
  if (!dimensions.every(expression) || (address !== undefined && !expression(address))) return;
  if (range !== undefined && (!record(range) || !expression(range.msb) || !expression(range.lsb)))
    return;
  const placement = { dimensions, address, range: range && { msb: range.msb, lsb: range.lsb } };
  if (kind === "instance") {
    const { type, external, stride, alignment } = item;
    const args = expressions(item.arguments, ident);
    if (
      !args ||
      !name ||
      typeof type !== "string" ||
      !type.split("::").every(written) ||
      (external !== undefined && typeof external !== "boolean") ||
      (stride !== undefined && !expression(stride)) ||
      (alignment !== undefined && !expression(alignment))
    )
      return;
    return { kind, name, type, external, stride, alignment, arguments: args, ...placement };
  }
  const { instance } = item;
  if (
    !kinds.includes(kind) ||
    (instance !== undefined && !written(instance)) ||
    (!instance && (!name || dimensions.length || range || address))
  )
    return;
  const properties = expressions(item.properties, property);
  if (!properties) return;
  const children = specs(item.children, depth + 1);
  if (children) return { kind, name, instance, properties, children, ...placement };
}
function propertySpec(p: ExternalProperty): ExternalProperty | undefined {
  if (!record(p) || !list(p.components)) return;
  const { name, type, constraint, default: initial } = p;
  const components = [...p.components];
  if (
    !ident(name) ||
    typeof type !== "string" ||
    !/^[A-Za-z_][A-Za-z_0-9]*(?:::[A-Za-z_][A-Za-z_0-9]*)*(?:\s+unsigned)?(?:\[\])?$/.test(type) ||
    !components.length ||
    !components.every((k) => kinds.includes(k) || k === "constraint" || k === "all") ||
    (initial !== undefined && !expression(initial)) ||
    (constraint !== undefined && constraint !== "componentwidth")
  )
    return;
  const declared = { name, type, constraint, default: initial, components };
  const parsed = parseDocument(declaration(declared));
  if (
    !parsed.diagnostics.length &&
    parsed.nodes.length === 1 &&
    parsed.nodes[0]?.kind === "property"
  )
    return declared;
}
type Slot = Extract<EditCommand, { kind: "replaceExpression" }>["slot"];
function copySlot(slot: NonNullable<Slot>) {
  if (typeof slot === "string")
    return isPart(slot) || slot === "msb" || slot === "lsb" ? slot : undefined;
  if (!record(slot)) return;
  if ("argument" in slot && typeof slot.argument === "string") return { argument: slot.argument };
  if ("parameter" in slot && typeof slot.parameter === "string")
    return { parameter: slot.parameter };
  if ("dimension" in slot && Number.isSafeInteger(slot.dimension) && slot.dimension >= 0)
    return { dimension: slot.dimension };
}
function placeOf({ before, after }: { before?: SyntaxNode; after?: SyntaxNode }) {
  if (after === undefined) return { before };
  return before === undefined ? { after } : undefined;
}
export function capture(c: EditCommand): EditCommand | undefined {
  if (!record(c)) return;
  if ("documentId" in c && (typeof c.documentId !== "string" || !c.documentId)) return;
  const { kind } = c;
  switch (kind) {
    case "createDocument": {
      if (c.roots !== undefined && !list(c.roots)) return;
      const roots = [...(c.roots ?? [])];
      if (roots.some((id) => typeof id !== "string")) return;
      const components = specs(c.components);
      if (components) return { kind, documentId: c.documentId, roots, components };
      return;
    }
    case "insertComponent": {
      const component = spec(c.component),
        place = placeOf(c);
      if (place && component && component.kind !== "instance")
        return { kind, documentId: c.documentId, parent: c.parent, ...place, component };
      return;
    }
    case "insertInstance": {
      const instance = spec(c.instance),
        place = placeOf(c);
      if (place && instance?.kind === "instance")
        return { kind, documentId: c.documentId, parent: c.parent, ...place, instance };
      return;
    }
    case "declareProperty":
    case "editPropertyDeclaration": {
      const property = propertySpec(c.property);
      if (!property) return;
      if (kind === "declareProperty") return { kind, property, documentId: c.documentId };
      return { kind, property, target: c.target };
    }
    case "rename":
      if (!written(c.name) || (c.partial !== undefined && typeof c.partial !== "boolean")) return;
      return { kind, name: c.name, partial: c.partial, target: c.target };
    case "duplicate":
      if (written(c.name)) return { kind, name: c.name, target: c.target };
      return;
    case "delete":
      return { kind, target: c.target };
    case "replaceExpression": {
      const { target, expression: value } = c,
        slot = c.slot && copySlot(c.slot);
      if (!expression(value) || (c.slot !== undefined && !slot)) return;
      return { kind, target, slot, expression: value };
    }
    case "removeExpression": {
      const { slot, target } = c;
      return isPart(slot) ? { kind, target, slot } : undefined;
    }
    case "setBitRange": {
      const { target, msb, lsb } = c;
      return expression(msb) && expression(lsb) ? { kind, target, msb, lsb } : undefined;
    }
    case "removeProperty":
      if (property(c.property)) return { kind, target: c.target, property: c.property };
      return;
    case "removeInstanceProperty":
      if (property(c.property)) return { kind, target: c.target, property: c.property };
      return;
    case "setProperty":
      if (property(c.property) && (c.expression === undefined || expression(c.expression)))
        return { kind, target: c.target, property: c.property, expression: c.expression };
      return;
    case "setInstanceProperty":
      if (property(c.property) && expression(c.expression))
        return { kind, target: c.target, property: c.property, expression: c.expression };
  }
}
