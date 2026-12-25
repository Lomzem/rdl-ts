import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  compareMaps,
  createMap,
  type ComponentChange,
  type FieldChange,
  type Instance,
  type PropertyValue,
  type RegisterMap,
} from "../../src/index.js";
import { mapOf, valueText } from "./describe.js";

const bitOf = { f: 0, g: 1, h: 2, rsvd: 3 };
const flags = ["swwe=true;", "swwel=true;", "precedence=hw;", "counter;", "intr;", "we=true;"];
const fields = fc.uniqueArray(
  fc.record({
    name: fc.constantFrom("f", "g", "h", "rsvd"),
    offset: fc.constantFrom(0, 0, 4),
    text: fc.constantFrom("", "", "reset=1;", "onread=rclr;", "sw=r;", 'desc="a";', ...flags),
  }),
  { minLength: 1, maxLength: 3, selector: ({ name }) => name },
);
const register = fc.record({
  name: fc.constantFrom<string>("a", "b", "c", "d"),
  slot: fc.nat(5),
  text: fc.constantFrom("", "", 'desc="b";', 'name="n";', "accesswidth=16;"),
  fields,
  /** The size of one of two fields with the same bits. Zero means that these fields are absent. */
  twin: fc.constantFrom(0, 0, 4, 5),
  key: fc.nat(7),
  /** The key of the register that this one reads. It stays the same if one of them moves. */
  reads: fc.nat(7),
});
const file = fc.record({
  name: fc.constantFrom<string>("u", "v", "x"),
  base: fc.nat(3),
  kind: fc.constantFrom("regfile", "external regfile", "external mem"),
  signals: fc.uniqueArray(
    fc.record({
      name: fc.constantFrom<string>("s", "t"),
      text: fc.constantFrom("", "", "activelow;"),
    }),
    { maxLength: 2, selector: ({ name }) => name },
  ),
  registers: fc.uniqueArray(register, {
    minLength: 1,
    maxLength: 4,
    comparator: (a, b) => a.name === b.name || a.slot === b.slot,
  }),
});
const memoryLacks = new Set(["sw=r;", "onread=rclr;"]);
const design = fc.record({
  top: fc.constantFrom("top", "top", "top", "next"),
  dimensions: fc.constantFrom("[2]", "[3]", "[2][2]"),
  stride: fc.constantFrom(4, 8),
  files: fc.uniqueArray(file, {
    maxLength: 3,
    comparator: (a, b) => a.name === b.name || a.base === b.base,
  }),
});
type Generated<T> = T extends fc.Arbitrary<infer Value> ? Value : never;
type File = Generated<typeof file>;
/** A file without a name is not a register file. Its registers are in the address map itself. */
function fileText({ name, base, kind, registers, signals }: File) {
  const isMemory = kind === "external mem";
  const wires = isMemory ? [] : signals;
  const gate = wires[0] ? `field {swwe=${wires[0].name};} gated[9:9];` : "";
  const items = registers.map((item) => {
    const own = item.fields.map((f) => {
      const bit = bitOf[f.name] + f.offset;
      return `field {${isMemory && memoryLacks.has(f.text) ? "" : f.text}} ${f.name}[${bit}:${bit}];`;
    });
    const twin = `field {sw=r; hw=w;} in[${item.twin + 15}:16]; field {sw=w; hw=r;} out[19:16];`;
    const body =
      item.text +
      own.join("") +
      "field {} link[8:8];" +
      gate +
      (item.twin && !isMemory ? twin : "");
    return `reg {${body}} ${item.name} @ ${(name ? 0 : base * 0x40) + item.slot * 4};`;
  });
  const size = isMemory ? "mementries=16; memwidth=32;" : "";
  const pins = wires.map((wire) => `signal {${wire.text}} ${wire.name};`);
  const body = [...pins, ...items].join("");
  return name ? `${kind} {${size} ${body}} ${name} @ ${base * 0x40};` : body;
}
function linksOf(files: readonly File[]) {
  const all = files.flatMap(({ name, registers }) =>
    registers.map((item) => ({ ...item, path: name ? `${name}.${item.name}` : item.name })),
  );
  return all.flatMap(({ path, key, reads }) => {
    const [target, ...others] = all.filter((item) => item.key === reads && item.key !== key);
    const [field] = target?.fields.map(({ name }) => name).sort() ?? [];
    return target && !others.length ? [`${path}.link->next = ${target.path}.${field};`] : [];
  });
}
const designText = ({ top, dimensions, stride, files }: Generated<typeof design>) =>
  `addrmap ${top} {${files.map(fileText).join("")}
    reg {field {} f;} list${dimensions} @ 0x400 += ${stride}; ${linksOf(files).join("")}};`;

/** What the test knows about a pair or a lone instance, from the comparison or from the paths. */
interface Entry {
  readonly before?: Instance;
  readonly after?: Instance;
  readonly kinds: readonly string[];
}
function entriesOf(change: ComponentChange | FieldChange): Entry[] {
  if (change.status === "shifted")
    return change.members.map((pair) => ({ ...pair, kinds: ["address"] }));
  if (change.status !== "changed") return [{ ...change, kinds: [] }];
  const kinds = change.differences.map((d) => {
    if (d.kind === "resized") return "bits";
    if (d.kind === "aliasTarget" || d.kind === "property") {
      const name = d.kind === "property" ? d.name : d.kind;
      if (d.impact === "renamed") return `${name} of a new path`;
    }
    if (d.kind !== "property") return d.kind;
    return d.name === "name" ? "title" : d.name;
  });
  const own: Entry = { before: change.before, after: change.after, kinds: [...new Set(kinds)] };
  return "fields" in change ? [own, ...change.fields.flatMap(entriesOf)] : [own];
}
/** Follows each instance of the old map to the new map, and fails if one is lost or counted twice. */
class Ledger {
  readonly entries: Entry[];
  private readonly old = new Map<Instance, Entry>();
  private readonly next = new Map<Instance, Entry>();
  private readonly parents = new Map<Instance, Instance>();
  private readonly byPath = [new Map<string, Instance>(), new Map<string, Instance>()] as const;
  constructor(before: RegisterMap, after: RegisterMap, changes: readonly ComponentChange[]) {
    for (const [side, map] of [before, after].entries())
      for (const instance of map.walk()) {
        this.byPath[side]?.set(instance.path, instance);
        for (const child of instance.children) this.parents.set(child, instance);
      }
    this.entries = changes.flatMap(entriesOf);
    for (const entry of this.entries) this.record(entry);
    this.follow(before.roots, after.roots);
    for (const instance of before.walk()) this.settle(instance, "before");
    for (const instance of after.walk()) this.settle(instance, "after");
  }
  private record(entry: Entry) {
    for (const [side, instance] of [
      [this.old, entry.before],
      [this.next, entry.after],
    ] as const) {
      if (!instance) continue;
      assert(!side.has(instance), `${instance.path} is in two changes`);
      side.set(instance, entry);
    }
  }
  /** An instance that no change lists has a counterpart with its name in the same parent. */
  private follow(before: readonly Instance[], after: readonly Instance[]) {
    for (const instance of before) {
      if (this.old.has(instance)) continue;
      const same = after.find((other) => other.name === instance.name && !this.next.has(other));
      if (!same) continue;
      const entry = { before: instance, after: same, kinds: [] };
      this.entries.push(entry);
      this.record(entry);
    }
    for (const instance of before)
      this.follow(instance.children, this.old.get(instance)?.after?.children ?? []);
  }
  /** The fields of a lone register are lone too. */
  private settle(instance: Instance, side: "before" | "after") {
    const known = side === "before" ? this.old : this.next;
    const entry = known.get(instance);
    assert(entry, `${instance.path} is lost`);
    if (entry.before && entry.after) return;
    for (const child of instance.children)
      if (child.kind === "field") this.record({ [side]: child, kinds: [] });
  }
  parentOf(instance: Instance) {
    return this.parents.get(instance);
  }
  partnerOf(before: Instance) {
    return this.old.get(before)?.after;
  }
  holds(container: Instance, instance?: Instance): boolean {
    if (!instance) return false;
    return container === instance || this.holds(container, this.parentOf(instance));
  }
  /** The instances that the properties of an instance refer to. */
  targetsOf(instance: Instance) {
    const paths = this.byPath[this.old.has(instance) ? 0 : 1];
    return new Map(
      Object.entries(instance.properties).flatMap(([name, property]) => {
        if (property.state !== "known" || property.value.kind !== "reference") return [];
        return [[name, paths.get(valueText(property.value))] as const];
      }),
    );
  }
  /** The place of a lone instance in the new map is where its parent is now. */
  readonly newPath = (path: string): string => {
    const instance = this.byPath[0].get(path);
    const after = instance && this.partnerOf(instance);
    if (after) return after.path;
    const end = path.lastIndexOf(".");
    return end < 0 ? path : this.newPath(path.slice(0, end)) + path.slice(end);
  };
}
type NewPath = Ledger["newPath"];
function propertyText(property: PropertyValue, newPath: NewPath) {
  if (property.state !== "known") return property.state;
  const { value } = property;
  if (value.kind === "enumType") return value.name;
  return value.kind === "reference" ? newPath(valueText(value)) : valueText(value);
}
/** Each of these follows from other values, or no comparison looks at it. */
const skipped = new Set(
  `size occupiedSize width reset lsb msb kind path children properties parameters enums typeName
  source definition`.split(/\s+/u),
);
const attributes = new Set(["fieldwidth", "regwidth", "accesswidth", "memwidth", "mementries"]);
/** Each value that a comparison must look at, by the name of its difference. */
function valuesOf(instance: Instance, newPath: NewPath = (path) => path) {
  const values = new Map<string, string>();
  for (const [name, value] of Object.entries(instance))
    if (!skipped.has(name)) values.set(name, String(value));
  if (!instance.dimensions.length) values.delete("stride");
  if (instance.kind === "field") {
    values.set("bits", `${instance.msb}:${instance.lsb}`);
  }
  if (!("address" in instance)) values.delete("external");
  for (const [name, property] of Object.entries(instance.properties)) {
    const isDefault = property.state === "known" && property.origin === "builtin";
    if (attributes.has(name) || property.state === "unset" || (name === "name" && isDefault))
      continue;
    values.set(name === "name" ? "title" : name, propertyText(property, newPath));
  }
  return values;
}
const parentPath = ({ path }: Instance) => path.slice(0, Math.max(path.lastIndexOf("."), 0));
/** Follows the target of a reference and its counterpart upwards, to a container of the reader. */
function hasNewName(ledger: Ledger, reader: Entry, from?: Instance, to?: Instance): boolean {
  if (!from || !to) return from !== to;
  if (ledger.holds(from, reader.before) || ledger.holds(to, reader.after))
    // A register file and a memory with one path are no pair, but they are the same place.
    return from.path !== to.path && ledger.partnerOf(from) !== to;
  if (from.name !== to.name) return true;
  return hasNewName(ledger, reader, ledger.parentOf(from), ledger.parentOf(to));
}
function differingKinds(entry: Entry, ledger: Ledger) {
  const { before, after } = entry;
  if (!before || !after) return [];
  const [a, b] = [valuesOf(before, ledger.newPath), valuesOf(after)];
  a.set("parent", ledger.newPath(parentPath(before)));
  b.set("parent", parentPath(after));
  const [from, to] = [ledger.targetsOf(before), ledger.targetsOf(after)];
  return [...new Set([...a.keys(), ...b.keys()])].flatMap((name) => {
    if (a.get(name) !== b.get(name)) return [name];
    const isMoved = hasNewName(ledger, entry, from.get(name), to.get(name));
    return isMoved ? [`${name} of a new path`] : [];
  });
}
/** The registers and signals without a counterpart whose values occur one time on each side. */
function missedPairs({ entries, newPath }: Ledger) {
  const contents = new Map<string, [before: number, after: number]>();
  for (const { before, after } of entries) {
    const instance = before && after ? undefined : (before ?? after);
    if (instance?.kind !== "reg" && instance?.kind !== "signal") continue;
    const resolve = before ? newPath : undefined;
    const own = valuesOf(instance, resolve);
    own.delete("name");
    own.delete("address");
    own.set("kind", instance.kind);
    if (instance.kind === "signal")
      own.set("parent", resolve?.(parentPath(instance)) ?? parentPath(instance));
    const children = instance.children.map((child) =>
      [...valuesOf(child, resolve)].map(String).sort(),
    );
    const key = JSON.stringify([[...own].map(String).sort(), children.map(String).sort()]);
    const [a, b] = contents.get(key) ?? [0, 0];
    contents.set(key, before ? [a + 1, b] : [a, b + 1]);
  }
  return [...contents].filter(([, [a, b]]) => a === 1 && b === 1);
}

type Edit = "keep" | "rename" | "move" | "turn" | "text" | "twin";
const edits = fc.array(
  fc.constantFrom<Edit>("keep", "keep", "rename", "rename", "move", "turn", "text", "twin"),
  { minLength: 1, maxLength: 8 },
);
type Design = Generated<typeof design>;
type Register = File["registers"][number];
const editors: Record<Edit, (item: Register) => Register> = {
  keep: (item) => item,
  rename: (item) => ({ ...item, name: item.name + "x" }),
  move: (item) => ({ ...item, slot: item.slot + 6 }),
  turn: (item) => ({ ...item, fields: [...item.fields].reverse() }),
  text: ({ fields: [first, ...rest], ...item }) => ({
    ...item,
    fields: first ? [{ ...first, text: "counter;" }, ...rest] : [],
  }),
  twin: (item) => ({ ...item, twin: item.twin === 4 ? 5 : item.twin }),
};
/** Applies one edit to each register, and can move the first one to a new file or to the top. */
function edited({ files, ...rest }: Design, kinds: readonly Edit[], home?: string): Design {
  let next = 0;
  const change = (item: Register) => editors[kinds[next++ % kinds.length] ?? "keep"](item);
  const changed = files.map((f) => {
    const [wire, ...wires] = f.signals;
    const renamed = wire && kinds.includes("rename") ? { ...wire, name: "sx" } : wire;
    return {
      ...f,
      signals: renamed ? [...wires, renamed].reverse() : wires,
      registers: f.registers.map(change),
    };
  });
  const [first, ...others] = changed;
  const [moved, ...stay] = first?.registers ?? [];
  if (home === undefined || !first || !moved) return { ...rest, files: changed };
  const place: File = { ...first, name: home, base: 5, registers: [moved] };
  return {
    ...rest,
    files: [...(stay.length ? [{ ...first, registers: stay }] : []), ...others, place],
  };
}
const designs = fc.oneof(
  fc.tuple(design, design),
  fc
    .tuple(design, edits, fc.constantFrom(undefined, "y", "", ""), fc.boolean())
    .map(([old, kinds, home, turned]): [Design, Design] => {
      const next = edited(old, kinds, home);
      return turned ? [next, old] : [old, next];
    }),
);
const run = { seed: 7301, numRuns: 300 };
test("each instance is in one pair or is lone, and a pair lists each value that differs", async () => {
  const seen = new Set<string>();
  await fc.assert(
    fc.property(designs, fc.boolean(), ([a, b], partial) => {
      const complete = !partial;
      const before = mapOf(designText(a));
      const after = createMap({ roots: mapOf(designText(b)).roots, complete });
      const { changes } = compareMaps(before, after);
      const ledger = new Ledger(before, after, changes);
      for (const entry of ledger.entries) {
        const label = `${entry.before?.path} > ${entry.after?.path}`;
        const kinds = differingKinds(entry, ledger).sort();
        assert.deepEqual([label, [...entry.kinds].sort()], [label, kinds]);
        for (const kind of kinds) seen.add(kind);
      }
      if (complete) assert.deepEqual(missedPairs(ledger), []);
    }),
    run,
  );
  const layout = "name parent address dimensions stride accessWidth external virtual bits".split(
    " ",
  );
  const values =
    "interruptType title desc sw reset next onread swwe swwel precedence counter intr we";
  const references = ["next of a new path", "swwe of a new path"];
  expect(
    [...layout, ...values.split(" "), ...references].filter((kind) => !seen.has(kind)),
  ).toEqual([]);
});
