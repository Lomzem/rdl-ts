import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  compareMaps,
  createMap,
  type ComponentChange,
  type Difference,
  type FieldChange,
  type Instance,
  type MapComparison,
  type RegisterMap,
} from "../../src/index.js";
import { anyMapOf, describeChanges, mapOf, shareInstances } from "./describe.js";

interface Register {
  readonly name: string;
  readonly slot: number;
  readonly reset: number;
  readonly sw: "rw" | "r";
  readonly desc: string;
  readonly fields: readonly string[];
}
interface File {
  readonly name: string;
  readonly base: number;
  readonly registers: readonly Register[];
}
/** Few names, places and values, so that two designs often share some of them. */
const register: fc.Arbitrary<Register> = fc.record({
  name: fc.constantFrom("a", "b", "c", "d"),
  slot: fc.nat(5),
  reset: fc.nat(1),
  sw: fc.constantFrom("rw", "r"),
  desc: fc.constantFrom("one", "two"),
  fields: fc.uniqueArray(fc.constantFrom("f", "g", "h", "rsvd"), { minLength: 1 }),
});
const registers = fc.uniqueArray(register, {
  minLength: 1,
  maxLength: 4,
  comparator: (a, b) => a.name === b.name || a.slot === b.slot,
});
const file: fc.Arbitrary<File> = fc.record({
  name: fc.constantFrom("u", "v", "x"),
  base: fc.nat(3),
  registers,
});
const files = fc.uniqueArray(file, {
  minLength: 1,
  maxLength: 3,
  comparator: (a, b) => a.name === b.name || a.base === b.base,
});
function registerText({ name, slot, reset, sw, desc, fields }: Register) {
  const body = fields.map((field, i) => `field {sw=${sw}; reset=${reset};} ${field}[${i}:${i}];`);
  return `reg {desc="${desc}"; ${body.join(" ")}} ${name} @ ${slot * 4};`;
}
const topText = (body: string) => `addrmap top {${body}};`;
const designText = (design: readonly File[]) =>
  topText(
    design
      .map(
        ({ name, base, registers: items }) =>
          `regfile {${items.map(registerText).join("")}} ${name} @ ${base * 0x40};`,
      )
      .join(""),
  );
const design = files.map(designText);
const run = { seed: 7301, numRuns: 400 };

function valueOf(value: unknown) {
  const text = JSON.stringify(value, (key, item: unknown) => {
    if (key === "provenance" || key === "origin") return;
    return typeof item === "bigint" ? String(item) : item;
  });
  return text ?? null;
}
type Sides = { readonly before?: unknown; readonly after?: unknown };
/** The facts of a comparison in a fixed order. `turn` exchanges the two sides of each fact. */
function facts({ unlisted, changes }: MapComparison, turn: boolean) {
  const ends = <T>({ before, after }: { before?: T; after?: T }) =>
    turn ? [after, before] : [before, after];
  const paths = (pair: { before?: Instance; after?: Instance }) =>
    ends(pair).map((instance) => instance?.path ?? null);
  const difference = (d: Difference) => {
    const sides: Sides = d;
    const kind = d.kind === "resized" ? "bits" : d.kind;
    return [kind, d.kind === "property" ? d.name : "", ...ends(sides).map(valueOf)].join(" ");
  };
  function fact(change: FieldChange | ComponentChange): string {
    if (change.status === "shifted") {
      const members = change.members.map((pair) => paths(pair).join(" ")).sort();
      return JSON.stringify([String(turn ? -change.delta : change.delta), members]);
    }
    if (change.status !== "changed")
      return JSON.stringify([change.status === "undetermined", paths(change)]);
    const fields = "fields" in change ? change.fields : [];
    const differences = change.differences.map(difference).sort();
    return JSON.stringify([paths(change), change.inferred, differences, fields.map(fact).sort()]);
  }
  return [unlisted, ...changes.map(fact).sort()];
}
test("a comparison with an equal map is empty", () => {
  return fc.assert(
    fc.property(design, (text) => {
      const { unlisted, changes } = compareMaps(mapOf(text), mapOf(text));
      assert.deepEqual({ unlisted, changes }, { unlisted: "unchanged", changes: [] });
    }),
    run,
  );
});
test("a comparison in the other direction has the same facts with exchanged sides", () => {
  return fc.assert(
    fc.property(design, design, fc.boolean(), (a, b, complete) => {
      const [before, after] = [mapOf(a), createMap({ roots: mapOf(b).roots, complete })];
      const [there, back] = [compareMaps(before, after), compareMaps(after, before)];
      assert.deepEqual(facts(there, true), facts(back, false));
    }),
    run,
  );
});

/** Compares everything that a caller sees, except which of two equal objects it gets. */
function assertSharingHasNoEffect(before: RegisterMap, after: RegisterMap) {
  const shared = shareInstances(before, after);
  const visible = (result: MapComparison) => {
    const { unlisted, counts } = result;
    return { unlisted, counts, changes: describeChanges(result) };
  };
  const expected = visible(compareMaps(before, after));
  assert.deepEqual(visible(compareMaps(before, shared)), expected);
  const own = new Set<Instance>(before.walk());
  return [...shared.walk()].filter((node) => own.has(node)).length;
}
const edits = fc.array(fc.constantFrom("keep", "keep", "keep", "reset", "move", "rename"), {
  minLength: 1,
  maxLength: 12,
});
/** Applies one edit to each register, again from the first edit if there are more registers. */
function edited(items: readonly File[], kinds: readonly string[]): File[] {
  let next = 0;
  return items.map((item) => ({
    ...item,
    registers: item.registers.map((old) => {
      const kind = kinds[next++ % kinds.length];
      if (kind === "reset") return { ...old, reset: 1 - old.reset };
      if (kind === "move") return { ...old, slot: old.slot + 6 };
      return kind === "rename" ? { ...old, name: old.name + "x" } : old;
    }),
  }));
}
test("instances that both maps share have no effect on a comparison", async () => {
  let shared = 0;
  await fc.assert(
    fc.property(files, edits, fc.boolean(), (items, kinds, missing) => {
      const mapFrom = (design: readonly File[]) => {
        const text = designText(design);
        return anyMapOf(missing ? text.replaceAll("reset=1;", "reset=none;") : text);
      };
      shared += assertSharingHasNoEffect(mapFrom(items), mapFrom(edited(items, kinds)));
    }),
    { ...run, numRuns: 200 },
  );
  assert(shared > run.numRuns);
});

test("a shared register in a register file separates the registers that moved around it", () => {
  const group = "regfile {reg {field {} f;} c @ 0x10;} group @ 0;";
  const text = (offset: number) =>
    topText(
      `${group} reg {field {} f;} a @ ${offset + 4}; reg {field {sw=r;} f;} b @ ${offset + 0x14};`,
    );
  const [before, after] = [anyMapOf(text(0)), anyMapOf(text(0x100))];
  assertSharingHasNoEffect(before, after);
  const { changes } = compareMaps(before, shareInstances(before, after));
  assert.deepEqual(
    changes.map(({ status }) => status),
    ["changed", "changed"],
  );
});

interface Edited {
  readonly register: Register;
  readonly kind: "keep" | "remove" | "add";
  readonly rename: boolean;
  readonly move: boolean;
  readonly change: "none" | "reset" | "desc";
}
const edit: fc.Arbitrary<Edited> = fc.record({
  register,
  kind: fc.constantFrom("keep", "keep", "keep", "remove", "add"),
  rename: fc.boolean(),
  move: fc.boolean(),
  change: fc.constantFrom("none", "reset", "desc"),
});
/** Gives each register its own names and places, so that edits cannot collide. */
function script(edits: readonly Edited[], distinct: boolean) {
  return edits.map(({ register: item, kind, rename, move, change }, i) => {
    const marks = Array.from({ length: distinct ? i + 1 : 1 }, (_, bit) => `f${bit}`);
    const old: Register = { ...item, name: `r${i}`, slot: i, fields: marks };
    const next: Register = {
      ...old,
      name: rename ? `n${i}` : old.name,
      // The distance differs for each register, so that no two moves form a run.
      slot: move ? 100 + 3 ** i : old.slot,
      reset: change === "reset" ? 1 - old.reset : old.reset,
      desc: change === "desc" ? old.desc + "!" : old.desc,
    };
    return { old: kind === "add" ? undefined : old, next: kind === "remove" ? undefined : next };
  });
}
const content = (item: Register) => [item.sw, item.reset, item.fields.join()].join();
type Step = ReturnType<typeof script>[number];
/** Applies the documented rules to the script. It never looks at the result of a comparison. */
function expectedFacts(steps: readonly Step[]) {
  const lone = steps.filter(({ old, next }) => old?.name !== next?.name);
  const removed = lone.flatMap(({ old }) => old ?? []);
  const added = lone.flatMap(({ next }) => next ?? []);
  const pairs = steps.flatMap(({ old, next }) =>
    old && next && old.name === next.name ? [{ old, next, inferred: false }] : [],
  );
  function infer(same: (old: Register, next: Register) => boolean) {
    const found = removed.flatMap((old) => {
      const candidates = added.filter((next) => same(old, next));
      const [next] = candidates;
      const rivals = next ? removed.filter((other) => same(other, next)) : [];
      return next && candidates.length === 1 && rivals.length === 1 ? [{ old, next }] : [];
    });
    for (const { old, next } of found) {
      removed.splice(removed.indexOf(old), 1);
      added.splice(added.indexOf(next), 1);
      pairs.push({ old, next, inferred: true });
    }
  }
  infer((old, next) => old.slot === next.slot && content(old) === content(next));
  infer((old, next) => content(old) === content(next) && old.desc === next.desc);
  return [
    ...removed.map(({ name }) => `removed top.${name} breaking`),
    ...added.map(({ name }) => `added top.${name} additive`),
    ...pairs.flatMap(({ old, next, inferred }) => {
      const label = `top.${next.name}${inferred ? "?" : ""}`;
      return [
        ...(old.name === next.name ? [] : [`${label} name ${old.name} > ${next.name} renamed`]),
        ...(old.slot === next.slot
          ? []
          : [`${label} address ${old.slot * 4} > ${next.slot * 4} breaking`]),
        ...(old.desc === next.desc
          ? []
          : [`${label} desc ${old.desc} > ${next.desc} documentation`]),
        ...(old.reset === next.reset
          ? []
          : old.fields.map(
              (f) => `top.${next.name}.${f} reset ${old.reset} > ${next.reset} behaviour`,
            )),
      ];
    }),
  ].sort();
}
test("a comparison finds each edit of a known script, or its ambiguous form", () => {
  const edits = fc.array(edit, { minLength: 1, maxLength: 7 });
  return fc.assert(
    fc.property(edits, fc.boolean(), (items, distinct) => {
      const steps = script(items, distinct);
      const anchor = registerText({
        name: "z",
        slot: 50,
        reset: 0,
        sw: "r",
        desc: "",
        fields: ["z"],
      });
      const text = (side: "old" | "next") =>
        topText(
          anchor + steps.map((step) => (step[side] ? registerText(step[side]) : "")).join(""),
        );
      const result = compareMaps(mapOf(text("old")), mapOf(text("next")));
      assert.deepEqual(describeChanges(result).sort(), expectedFacts(steps));
    }),
    run,
  );
});

/** The names of the new registers in a change that only has pairs. */
function newNames(change: ComponentChange) {
  const pairs = change.status === "shifted" ? change.members : [change];
  return pairs.map(({ after }) => after?.name).join();
}
const nameOf = ({ name }: { readonly name: string }) => name;
interface Place {
  readonly name: string;
  readonly before: number;
  readonly after: number;
}
/** Compares all places, where the library sorts them. */
function runsOf(places: readonly Place[]) {
  const between = (a: number, b: number, x: number) => Math.min(a, b) < x && x < Math.max(a, b);
  const distance = ({ before, after }: Place) => after - before;
  const separates = (a: Place, b: Place) => (p: Place) =>
    distance(p) !== distance(a) &&
    (between(a.before, b.before, p.before) || between(a.after, b.after, p.after));
  const run = (a: Place) =>
    places.filter((b) => distance(a) === distance(b) && !places.some(separates(a, b)));
  const runs = places.filter((place) => distance(place) !== 0).map(run);
  return [...new Set(runs.map((run) => run.map(nameOf).join()))].sort();
}
test("a shift holds the largest run of registers that moved by one distance", () => {
  const steps = fc.record({ gap: fc.integer({ min: 1, max: 3 }), delta: fc.nat(2) });
  return fc.assert(
    fc.property(fc.array(steps, { minLength: 2, maxLength: 8 }), (items) => {
      let next = 0;
      const places = items.map(({ gap, delta }, i) => {
        next += gap * 4;
        return { name: `r${i}`, before: next, after: next + delta * 0x100 };
      });
      const text = (side: "before" | "after") =>
        topText(places.map((p) => `reg {field {} f;} ${p.name} @ ${p[side]};`).join(""));
      const [before, after] = [mapOf(text("before")), mapOf(text("after"))];
      const result = compareMaps(before, after);
      assertSharingHasNoEffect(before, after);
      assert.deepEqual(result.changes.map(newNames).sort(), runsOf(places));
    }),
    run,
  );
});
