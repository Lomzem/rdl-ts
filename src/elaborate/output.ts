import { freezeNew, none, nullRecord } from "../source/index.js";
import type { Instance } from "../map/index.js";
import { flag, int, value, type Session } from "./session.js";
import type { Item } from "./allocation.js";
import type { ItemCopy, KeptItem, Part } from "./parts.js";
import type { Draft } from "./types.js";
import type { Default, Scope } from "./scope.js";
import { keepViews } from "./enum-names.js";
import { evaluate } from "./expressions.js";
import { builtinProperties } from "./properties.js";
import { convert } from "./structs.js";

const noNames = Object.freeze(nullRecord<never>());
function record<V>(entries: ReadonlyMap<string, V | undefined>): Readonly<Record<string, V>> {
  if (!entries.size) return noNames;
  const known = nullRecord<V>();
  for (const [name, entry] of entries) if (entry !== undefined) known[name] = entry;
  return freezeNew(known);
}
function enumsOf(d: Draft) {
  const encode = value(d, "encode");
  if (encode?.kind !== "enumType") return record(d.scope.enums);
  const { name, members } = encode;
  return record(new Map([...d.scope.enums, [name, { name, members }]]));
}
function output(run: Session, d: Draft, base = 0n): Instance {
  const address = base + d.address;
  const present: Instance[] = [];
  for (const c of d.children) if (c.present) present.push(output(run, c, address));
  return instance(run, d, address, present, enumsOf(d));
}
function moved(old: Instance, distance: bigint): Instance {
  if (!distance) return old;
  const children = old.children.map((c) => moved(c, distance));
  if ("address" in old)
    return Object.freeze({
      ...old,
      address: old.address + distance,
      children: Object.freeze(children),
    });
  // Only a faulty design has a register in a field.
  const isSame = children.every((child, i) => child === old.children[i]);
  return isSame ? old : Object.freeze({ ...old, children: Object.freeze(children) });
}
/** An instance of the top that did not change, at the place that the layout now gives to it. */
function placed(old: Instance, { address, occupiedSize }: Item) {
  if (!("address" in old)) return old;
  const instance = moved(old, address - old.address);
  return old.occupiedSize === occupiedSize
    ? instance
    : Object.freeze({ ...instance, occupiedSize });
}
function keep(d: Draft, instance?: Instance): KeptItem {
  const { name, kind, present, alias, dimensions, size, otherSize, accessWidth, placement } = d;
  const { address, occupiedSize, stride } = d,
    syntax = { range: d.syntax.range },
    children = instance?.children ?? none;
  const known = { name, kind, present, alias, dimensions, size, otherSize, accessWidth, placement };
  return { ...known, syntax, children, address, occupiedSize, stride, instance };
}
/** Gives a signal of the source, which stays the same instance if no edit affects it. */
export function outputRoot(run: Session, d: Draft): Instance {
  const known = d.part.kept?.items[d.part.items.length]?.instance;
  const instance = known ?? output(run, d);
  d.part.items = [...d.part.items, keep(d, instance)];
  return instance;
}
/** The items of the parts that an edit moved. Other analyses can keep the parts as they were. */
export type MovedItems = Map<Part, KeptItem[]>;
/** Gives the instance of the top, and keeps what each statement adds to it for the next edit. */
export function outputTop(
  run: Session,
  d: Draft,
  items: readonly (Draft | ItemCopy)[],
  parts: readonly Part[],
  movedItems: MovedItems,
): Instance {
  const children: Instance[] = [];
  const known = new Map<Part, KeptItem[]>();
  for (const item of items) {
    if (!("part" in item)) {
      const { from, index, ...copy } = item;
      if (!copy.instance) continue;
      const instance = placed(copy.instance, copy);
      children.push(instance);
      if (instance === copy.instance) continue;
      const own = movedItems.get(from) ?? [...from.items];
      own[index] = { ...copy, instance };
      movedItems.set(from, own);
      continue;
    }
    const instance = item.present ? output(run, item) : undefined;
    if (instance) children.push(instance);
    const own = known.get(item.part);
    if (own) own.push(keep(item, instance));
    else known.set(item.part, [keep(item, instance)]);
  }
  for (const [part, own] of known) part.items = own;
  run.part = d.part;
  const definitions = parts.flatMap(({ enums }) => enums ?? []);
  const enums = record(new Map(definitions.map((definition) => [definition.name, definition])));
  return instance(run, d, d.address, children, enums, items);
}
/** A number of bits, or 0 if no `number` is equal to it. */
function bits(run: Session, d: Draft, count: bigint) {
  const result = Number(count);
  if (Number.isSafeInteger(result)) return result;
  run.report(
    "component.bits",
    `A width or a bit position must not exceed ${Number.MAX_SAFE_INTEGER}.`,
    d.syntax.range,
  );
  return 0;
}
/** The width that a register at the end of a body gets without one of its own, if it is known. */
function defaultRegWidth(run: Session, { scope }: Draft) {
  let width = builtinProperties.regwidth?.default;
  for (let s: Scope | undefined = scope; s; s = s.parent) {
    const known = s.defaults.get("regwidth");
    if (!known) continue;
    width = run.quietly(() => valueOf(run, known));
    break;
  }
  const result = width?.kind === "integer" ? Number(width.value) : undefined;
  return Number.isSafeInteger(result) ? result : undefined;
}
function valueOf(run: Session, { node, scope }: Default) {
  const { type = "" } = builtinProperties[node.property] ?? {};
  const v = evaluate(run, scope, node.expression?.ast);
  return v && convert(run, scope, type, v, node.range);
}
type Child = Pick<Draft, "kind">;
const isContent = ({ kind }: Child) => kind !== "signal";
function instance(
  run: Session,
  d: Draft,
  address: bigint,
  present: readonly Instance[],
  enums: Instance["enums"],
  declared: readonly Child[] = d.children,
): Instance {
  run.part = d.part;
  if (d.kind !== "mem" && declared.some(isContent) && !present.some(isContent))
    run.report(
      "component.empty",
      "A present component cannot have only absent children.",
      d.declaration.range,
    );
  if (d.kind === "field") keepViews(run, d);
  const common = {
    name: d.name,
    path: d.path,
    typeName: d.typeName,
    external: d.external,
    dimensions: d.dimensions.length ? Object.freeze(d.dimensions) : none,
    properties: Object.freeze(d.properties),
    parameters: record(d.scope.parameters),
    enums,
    children: present.length ? Object.freeze(present) : none,
  };
  const { size, occupiedSize, stride, placement } = d;
  const layout = {
    address,
    size,
    occupiedSize,
    stride,
    alignment: placement.alignment,
    explicitAddress: placement.address !== undefined,
    explicitStride: placement.stride !== undefined,
  };
  const kind = d.kind;
  switch (kind) {
    case "signal":
      return Object.freeze({ ...common, kind, signalWidth: bits(run, d, int(d, "signalwidth")) });
    case "field": {
      const reset = value(d, "reset");
      return Object.freeze({
        ...common,
        kind,
        lsb: bits(run, d, d.lsb),
        msb: bits(run, d, d.msb),
        width: bits(run, d, int(d, "fieldwidth")),
        reset: reset?.kind === "integer" ? reset.value : undefined,
        interruptType: flag(d, "intr") ? (d.interruptType ?? "level") : undefined,
      });
    }
    case "mem":
      return Object.freeze({
        ...common,
        ...layout,
        kind,
        defaultRegWidth: defaultRegWidth(run, d),
        memEntries: int(d, "mementries"),
        memWidth: bits(run, d, int(d, "memwidth")),
      });
    case "reg":
      return Object.freeze({
        ...common,
        ...layout,
        kind,
        regWidth: bits(run, d, int(d, "regwidth")),
        accessWidth: bits(run, d, int(d, "accesswidth")),
        virtual: d.parent?.kind === "mem",
        aliasTarget: d.primary?.path,
      });
    case "addrmap":
    case "regfile":
      return Object.freeze({
        ...common,
        ...layout,
        kind,
        defaultRegWidth: defaultRegWidth(run, d),
      });
  }
}
