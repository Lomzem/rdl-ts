import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { chainFault, editFault, sharedNameFault } from "../../scripts/edit-comparison.js";
import { createMap, open, openSource, type Project, type ProjectInput } from "../../src/index.js";

// Each of these designs has an edit that shows a dependency which few others show, such as a type
// that loses its last instance, or the removal of the property that sets the bit order.
const rare = [51, 70, 73, 76, 108, 132, 154, 1147, 3263];
const seeds = [...Array.from({ length: 50 }, (_, i) => i + 1), ...rare];
test("an analysis after an edit is equal to one without an earlier project", () => {
  for (const seed of seeds)
    expect({ seed, fault: editFault(seed, 25) }).toEqual({ seed, fault: undefined });
}, 60_000);
test("an analysis after an edit is equal to a fresh one if several declarations have one name", () => {
  for (let seed = 1; seed <= 40; seed++)
    expect({ seed, fault: sharedNameFault(seed, 25) }).toEqual({ seed, fault: undefined });
}, 60_000);

const main = { id: "default", roots: ["main"], top: "top" };
const field = "field {} f;";
const map = (body: string, name = "top") => `addrmap ${name} {${body}};\n`;
const plain = `reg {${field}} a;reg {${field}} b;`;
const typed = `reg C {${field}f->nope=1;default sw=zz;} a;\n`;
const far = plain.replace("a;", "a @0xfffffffffffffffc;");
const inside = `reg {${field}regfile {B x;} y;} c;`;
const unclosed = `regfile {reg {${field}} r0;} a {\n${map(plain)}`;
const deep = `drmap ${"{".repeat(63)}reg { f`;
test.each<[string, (string | undefined)?, ...string[]]>([
  [
    "a root component with a name and an instance loses its use",
    "top",
    typed + map(`${plain}C d;`),
    typed + map(plain),
  ],
  [
    "a component in a register moves with it",
    "top",
    `reg B {${field}};\n${map(`B a;B b;${inside}`)}`,
    `reg B {${field}};\n${map(`B a;${inside}`)}`,
  ],
  [
    "another top comes before a default",
    undefined,
    `default regwidth=64;\n${map(plain, "alt")}`,
    `${map(plain, "alt")}default regwidth=64;\n${map(plain, "alt")}`,
  ],
  ["a new address map becomes the top", undefined, map("", "first"), map("", "first") + map(plain)],
  [
    "an instance has the name of the top",
    "top",
    `reg B {${field}};\n${map(`B top;${plain}top.f->sw=r;`)}`,
    `reg B {${field}};\n${map(`B top;${plain}top.f->sw=w;`)}`,
  ],
  [
    "the top is absent",
    "top",
    map(`ispresent=false;${far}`),
    map(`ispresent=false;${far}`) + "// note",
  ],
  [
    "a type gets the name of two fields in a register",
    "top",
    map(`enum E {a;};regfile {default desc="d";reg {${field}field {sw=r;} f;} x;} y;`),
    map(`enum f {a;};regfile {default desc="d";reg {${field}field {sw=r;} f;} x;} y;`),
  ],
  ["an address needs more than 64 bits", "top", map(plain), map(far), map(plain)],
  [
    "a nesting limit applies to an unchanged statement",
    undefined,
    deep,
    `reg { field {addrmap {} f;${deep}`,
  ],
  [
    "text after a malformed statement reaches the nesting limit",
    undefined,
    `${unclosed}${"regfile {".repeat(63)}x`,
    `${unclosed}${"regfile {".repeat(64)}x`,
  ],
])("an analysis is right after an edit if %s", (_, top, ...texts) => {
  const configurations = [{ id: "default", roots: ["main"], top }];
  const inputs = texts.map((text) => ({ files: [{ id: "main", text }], configurations }));
  expect(chainFault(inputs)).toBeUndefined();
});
const register = `reg B {${field}};\n`;
const overlapping = Array.from({ length: 110 }, (_, i) => `reg {${field}} x${i} @0;`).join("");
test.each<[string, before: string, first: string, last: string, after: string]>([
  [
    "a reference reads a property that another statement sets",
    `${register}addrmap top {B a;a.f->intr;`,
    "B c;c.f->next=a.f->intr;",
    "B c;c.f->next=a.f->intr;c.f->sw=r;",
    `${plain.replace("a;", "d;")}};`,
  ],
  [
    "the register that sets the bit order goes away",
    "addrmap top {",
    "reg {field {} f[3:0];} a;",
    "",
    "reg {field {} f[0:3];} b;reg {field {} f;} c;};",
  ],
  [
    "the register that sets the bit order loses its fields",
    "addrmap top {",
    "reg C {field {} f[3:0];};",
    "reg C {};",
    "C a;reg {field {} f[0:3];} b;reg {field {} f;} c;};",
  ],
  [
    "a type loses its last instance",
    `reg C {${field}default sw=zz;};addrmap top {`,
    "C c;",
    "",
    `${plain}};`,
  ],
  [
    "the mode changes the layout in a register file",
    `${register}addrmap top {`,
    "addressing=fullalign;",
    "",
    "regfile {B a;B b[3];} c;};",
  ],
  [
    "the first user of a wrong declaration changes",
    "addrmap top {",
    "enum A {x=E::x;};",
    "enum A {x=1;};",
    `enum E {y=Unknown;x=2;};${plain}};`,
  ],
  [
    "only an inferred bit order differs from systemrdl-compiler",
    "addrmap top {",
    "msb0;",
    "",
    `reg {field {} f[0:3];} a;reg {${field}} b;};`,
  ],
  [
    "the type of an alias changes",
    "addrmap top {",
    "reg C {field {} f;};",
    "reg C {field {sw=r;} f;};",
    `reg D {${field}};D a;alias a C b;};`,
  ],
  [
    "two register files have too many overlaps together",
    "addrmap top {",
    `regfile {reg {${field}} x;} a;`,
    `regfile {${overlapping}} a;`,
    `regfile {${overlapping}} b;};`,
  ],
  [
    "systemrdl-compiler gives an unchanged component another size",
    `${register}addrmap top {regfile {B x[2] += 16;} b;B c;`,
    "",
    "B d;",
    "};",
  ],
  [
    "only the statements that it does not affect have many overlaps",
    `addrmap top {reg {${field}} first;`,
    `regfile {reg {${field}} x;} a;`,
    `regfile {${overlapping}} a;`,
    `regfile {${overlapping}} b;};`,
  ],
  [
    "the type of an external instance changes",
    `addrmap top {\nreg {${field}} first;\n`,
    "reg C {field {} f;};",
    "reg C {field {} f[2];};",
    "\nexternal C b;\n};",
  ],
  [
    "the type of an instance after a comment that ends like a statement changes",
    `addrmap top {\nreg {${field}} first;\nreg {${field}} a;\n`,
    "reg C {field {} f;};",
    "reg C {field {sw=r;} f;};",
    "\nalias // one;\na C b @0x10;\n};",
  ],
  [
    "a signal and a type share a malformed statement",
    `signal {activelow;} s\n${register}addrmap top {reg {${field}} first;`,
    "",
    "reg {field {reset=1;} f;} a;",
    "};",
  ],
  [
    "a property and a type share a malformed statement in the top",
    `addrmap top {desc="d"\n${register}reg {${field}} first;`,
    "",
    "reg {field {reset=1;} f;} a;",
    "};",
  ],
  [
    "a type that loses its last instance shares a malformed statement",
    `reg C {field {reset=zz;} f;}\nsignal {} s;addrmap top {reg {${field}} first;`,
    "C a;",
    "",
    "};",
  ],
  [
    "two signals with one name share a malformed statement",
    `signal S {activelow;};signal T {activehigh;};S s T s;addrmap top {reg {${field}} first;`,
    "",
    "reg {field {reset=1;} f;} a;",
    "};",
  ],
  [
    "a register in a field moves",
    `${register}field F {B b;};addrmap top {reg {${field}} first;`,
    "",
    "B a;",
    "reg {F f;} c;};",
  ],
  ...["b ) C x", "} C b", "C b ,"].map((use): [string, string, string, string, string] => [
    `the type is in a malformed statement: ${use}`,
    "addrmap top {\n  ",
    "reg C {field {} f;};",
    "reg C {field {} f[2];field {} g;};",
    `\n  reg {field {} f;} first;\n  ${use};\n  reg {field {} f;} last;\n};`,
  ]),
])("an analysis is right after an edit in the top if %s", (_, before, first, last, after) => {
  const inputs = [first, last].map((edited) => ({
    files: [{ id: "main", text: before + edited + after }],
    configurations: [main],
  }));
  expect(chainFault(inputs)).toBeUndefined();
  expect(chainFault(inputs.reverse())).toBeUndefined();
});
const small = "B a;B b;B c;";
test.each<[string, Omit<ProjectInput, "files">, Omit<ProjectInput, "files">?]>([
  ["the parameters", { configurations: [{ ...main, parameters: { P: "3" } }] }],
  ["the top", { configurations: [{ ...main, top: "other" }] }],
  ["the macros", { configurations: [{ ...main, macros: { M: "1" } }] }],
  ["a limit", { configurations: [main], limits: { bitWidth: 2 } }],
  [
    "an external property",
    {
      configurations: [main],
      externalProperties: [{ name: "p", type: "longint", components: ["reg"], default: "1" }],
    },
  ],
])("an analysis is right after a change of %s", (_, options) => {
  const body = `${small}reg {field {reset=P;} f[4];p;} d;\n\`ifdef M\nB e;\n\`endif\n`;
  const text = `${register}${map("B a;", "other")}addrmap top #(longint P=1) {${body}};`;
  const files = [{ id: "main", text }];
  const [plain, changed] = [{ configurations: [main] }, options].map((o) => ({ files, ...o }));
  assert(plain && changed);
  expect(chainFault([plain, changed, plain])).toBeUndefined();
});
test("an analysis after an edit has the same limits", () => {
  const inputs = [small, `${small}B d;`, small].map((body) => ({
    files: [{ id: "main", text: register + map(body) }],
    configurations: [main],
    limits: { instances: 8 },
  }));
  expect(chainFault(inputs)).toBeUndefined();
});
function mapOf(project: Project) {
  const analysis = project.analyze("default");
  assert(analysis.ok && analysis.value.status === "valid");
  return analysis.value.map;
}
function opened(text: string, previous?: Project) {
  const project = openSource(text, { previous });
  assert(project.ok);
  return project.value;
}
const design = (first: string) =>
  `addrmap top {reg {field {} f;} r0;${first} reg {field {} f;} same;};`;
test("a map after an edit shares the instances that did not change, and knows their new places", () => {
  const before = design("reg {field {} f;} changed;"),
    after = design("reg {field {sw=r;} f;} changed;");
  const project = opened(before);
  const [old, edited] = [mapOf(project), mapOf(opened(after, project))];
  // The first register is elaborated again, because its field can set the bit order.
  expect(edited.find("top.r0")).toBe(old.find("top.r0"));
  const same = old.find("top.same"),
    changed = old.find("top.changed");
  assert(same && changed);
  expect(edited.find("top.same")).toBe(same);
  expect(old.source(same)?.range.start).toBe(before.indexOf("same"));
  expect(edited.source(same)?.range.start).toBe(after.indexOf("same"));
  expect(old.source(changed)?.range.start).toBe(before.indexOf("changed"));
});
test.each([
  ["a declaration", "reg {field {} f;} cha", "reg {field {} f;} chan"],
  ["a field", "reg {field {} f;} changed;", "reg {field {} f} changed;"],
  ["the start of a body", "re field {} f;} changed;", "reg field {} f;} changed;"],
  [
    "a string",
    'reg {desc="\n    field {} f;\n  } changed;',
    'reg {desc="a\n    field {} f;\n  } changed;',
  ],
])("an edit keeps other registers while %s is incomplete", (_, first, second) => {
  const others = Array.from({ length: 300 }, (__, i) => `  reg {field {} f;} r${i};\n`).join("");
  let project: Project | undefined;
  const kept = [first, second].map((text) => {
    project = opened(`addrmap top {\n${others}  ${text}\n  reg {field {} f;} last;\n};`, project);
    const analysis = project.analyze("default");
    assert(analysis.ok && analysis.value.status !== "failed");
    return analysis.value.map.find("top.r7");
  });
  assert(kept[0]);
  expect(kept[1]).toBe(kept[0]);
});
test("a project forgets a configuration that an edit removed, and accepts no other previous project", () => {
  const files = [{ id: "main", text: design("") }];
  const [first, second] = ["first", "second"].map((id) => ({ id, roots: ["main"] }));
  assert(first && second);
  const both = { files, configurations: [first, second] };
  const instances = (project: Project) =>
    ["first", "second"].map((id) => {
      const analysis = project.analyze(id);
      return (
        analysis.ok && analysis.value.status === "valid" && analysis.value.map.find("top.same")
      );
    });
  const step = (input: ProjectInput, previous: Project | null) => {
    const project = open(input, { previous });
    assert(project.ok);
    return project.value;
  };
  const project = step(both, null);
  const [kept, removed] = instances(project);
  const [same, other] = instances(step(both, step({ files, configurations: [first] }, project)));
  expect(same).toBe(kept);
  expect(other).toEqual(removed);
  expect(other).not.toBe(removed);
  for (const previous of [{}, 0, "", false]) {
    const wrong: unknown = Reflect.apply(open, undefined, [both, { previous }]);
    expect(wrong).toMatchObject({ error: { code: "invalid-input" } });
  }
});
test("a register that an edit moved stays the same in the next edit", () => {
  const project = opened(design(""));
  mapOf(project);
  const second = opened(design("reg {field {} f;} more;"), project);
  const moved = mapOf(second).find("top.same");
  expect(moved).toMatchObject({ address: 8n });
  expect(mapOf(opened(design("reg {field {sw=r;} f;} more;"), second)).find("top.same")).toBe(
    moved,
  );
});
test("two edits of one project do not affect each other", () => {
  const project = opened(design(""));
  const old = mapOf(project).find("top.same");
  mapOf(opened(design("reg {field {} f;} more;"), project));
  const other = design("").replace("field {}", "field {sw=r;}");
  expect(mapOf(opened(other, project)).find("top.same")).toBe(old);
});
test("an edit keeps other registers although many overlap", () => {
  const many = Array.from({ length: 110 }, (_, i) => `reg {field {} f;} m${i} @0;`).join("");
  let project = opened(many && `addrmap top {${many}reg {field {} f;} same @8;};`);
  const same = () => {
    const analysis = project.analyze("default");
    assert(analysis.ok && analysis.value.status === "partial");
    return analysis.value.map.find("top.same");
  };
  const first = same();
  for (let i = 0; i < 3; i++) {
    project = opened(
      `addrmap top {${many}reg {field {} f;} same @8;reg {field {} f;} e${i} @16;};`,
      project,
    );
    expect(same()).toBe(first);
  }
});
test("a map answers questions about each of two instances with one path", () => {
  const block = (offset: number) =>
    `regfile {reg {field {reset=${offset};} f[2];} inner[2];} same[2]`;
  const text = `addrmap top {${block(0)} @0;${block(1)} @64;};`;
  const analysis = opened(text).analyze("default");
  assert(analysis.ok && analysis.value.status === "partial");
  const { map } = analysis.value,
    [top] = map.roots;
  const second = top?.children[1];
  assert(second);
  expect(map.find("top.same[1]")?.children[0]).not.toBe(second.children[0]);
  const start = text.lastIndexOf("same");
  expect(map.source(second)?.range.start).toBe(start);
  expect(map.definition(second)?.range.start).toBe(text.lastIndexOf("regfile"));
  expect(map.parentOf(second)).toBe(top);
  const element = map.at(64n + 8n + 4n).find(({ instance }) => instance.kind === "reg")?.instance;
  const field = element?.children[0];
  assert(element && field);
  expect(element.path).toBe("top.same[1].inner[1]");
  expect(map.source(field)?.range.start).toBe(text.lastIndexOf("f[2]"));
  expect(map.propertySource(field, "reset")?.range.start).toBe(text.lastIndexOf("reset"));
  expect(map.effectiveProperty(field, "reset")).toBe(field.properties.reset);
  expect(map.parentOf(field)).toBe(element);
  expect(map.parentOf(element)?.path).toBe("top.same[1]");
  expect(map.source(structuredClone(field))).toBeUndefined();
});
test("a map knows the container of each instance, in whatever order a caller asks", () => {
  const same =
    "regfile {reg {field {} f;field {} g;} a;reg {field {} f;} a;reg {field {} f;} b[2];}";
  const analysis = opened(`addrmap top {${same} x @0;${same} x @64;${same} y[2] @256;};`).analyze(
    "default",
  );
  assert(analysis.ok && analysis.value.status === "partial");
  const { map } = analysis.value;
  const pairs = [...map.walk()].flatMap((parent) =>
    parent.children.map((child) => ({ parent, child })),
  );
  expect(pairs.length).toBeGreaterThan(20);
  for (const step of [1, 7, pairs.length - 1])
    for (const i of pairs.keys()) {
      const { parent, child } = pairs[(i * step) % pairs.length] ?? {};
      assert(parent && child);
      expect(map.parentOf(child)).toBe(parent);
    }
});
test("a map answers no question about an instance that is not in it", () => {
  const project = opened(design("reg {field {reset=1;} f;} changed;"));
  const [old, edited] = [
    mapOf(project),
    mapOf(opened(design("reg {field {reset=0;} f;} changed;"), project)),
  ];
  const field = old.find("top.changed.f");
  assert(field);
  for (const foreign of [field, structuredClone(field)]) {
    expect(edited.source(foreign)).toBeUndefined();
    expect(edited.definition(foreign)).toBeUndefined();
    expect(edited.propertySource(foreign, "reset")).toBeUndefined();
    expect(edited.effectiveProperty(foreign, "reset")).toBeUndefined();
    expect(edited.parentOf(foreign)).toBeUndefined();
  }
});
test("a map can be made again from a copy of its instances", () => {
  const map = mapOf(opened(design("reg {field {reset=1;} f;} other;")));
  const { complete, roots } = map;
  const copy = createMap(structuredClone({ complete, roots }));
  expect(copy.find("top.other")).toEqual(structuredClone(map.find("top.other")));
  expect(copy.at(4n).map(({ instance }) => instance.path)).toEqual(["top", "top.other"]);
});

test("a project keeps no earlier project alive", async () => {
  let project = opened(design(""));
  const earlier: WeakRef<object>[] = [];
  for (let i = 0; i < 100; i++) {
    earlier.push(new WeakRef(project), new WeakRef(mapOf(project)));
    project = opened(design(`reg {field {reset=${i % 2};} f;} edit${i};`), project);
  }
  // A reference that was read in this turn stays alive until the next one.
  await new Promise((resolve) => setTimeout(resolve));
  Bun.gc(true);
  expect(mapOf(project).find("top.edit99")).toBeDefined();
  // The collector can take a few stale pointers on the stack for references.
  expect(earlier.filter((item) => item.deref()).length).toBeLessThan(5);
});
