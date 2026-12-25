import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  apply,
  open,
  prepare,
  type EditCommand,
  type ExternalProperty,
  type Project,
  type Result,
} from "../../src/index.js";

function unwrap<T>(result: Result<T, { readonly code: string }>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
type Files = Readonly<Record<string, string>>;
function load(files: Files, macros: readonly Files[] = [{}], root = "main") {
  const ids = Object.keys(files);
  const includes = ids.flatMap((from) => ids.map((to) => ({ from, request: to, to })));
  return unwrap(
    open({
      files: ids.map((id) => ({ id, text: files[id] ?? "" })),
      configurations: macros.map((m, i) => ({ id: `c${i}`, roots: [root], includes, macros: m })),
    }),
  );
}
const isValid = (project: Project) =>
  project.configurations.map(({ id }) => unwrap(project.analyze(id)).status === "valid");
const owner = (type: string, initial?: string): ExternalProperty => ({
  name: "owner",
  type,
  components: ["reg"],
  default: initial,
  origin: "editor",
});
const declare = (property: ExternalProperty, documentId = "main") =>
  ({ kind: "declareProperty", documentId, property }) as const;
function instance(project: Project, path: string) {
  const analysis = unwrap(project.analyze("c0"));
  const found = analysis.status !== "failed" && analysis.map.find(path);
  assert(found, path);
  return found;
}
const use = (project: Project, expression: string): EditCommand => ({
  kind: "setInstanceProperty",
  target: instance(project, "top.a"),
  property: "owner",
  expression,
});

const top = "addrmap top { reg { field {} f; } a; };\n";
const enumeration = "enum E { x = 0; };\n";
const make = "`define MAKE(n) enum n { x = 0; }\n`define TWO signal{}t;enum E { x = 0; };\n";
const guarded = (body: string) => "`ifndef G\n`define G\n" + body + "`endif\n";
test.each<[string, Files, ExternalProperty]>([
  [
    "a guard with an else branch",
    { main: guarded(enumeration + top + "`else\nenum E { x = 1; };\n") },
    owner("E"),
  ],
  [
    "a second type in an inactive branch",
    { main: enumeration + top + "`ifdef OFF\nenum E { x = 1; };\n`endif\n" },
    owner("E"),
  ],
  [
    "a repeated include of the type",
    { main: '`include "types"\n' + top + '`include "types"\n', types: guarded(enumeration) },
    owner("E"),
  ],
  [
    "an include cycle back to the document",
    { main: guarded(enumeration + '`include "leaf"\n' + top), leaf: '`include "main"\n' },
    owner("E"),
  ],
  [
    "a component before a type from a macro",
    { main: "reg R { field {} f; };\n" + make + "`MAKE(E);\n" + top },
    owner("E"),
  ],
  [
    "a macro call that touches the one before it",
    { main: "`define NAMED enum E { x = 0; };\n`define S signal {} s;\n`NAMED`S\n" + top },
    owner("E"),
  ],
  [
    "a statement with two instances after the type",
    { main: "signal S {};\n" + enumeration + "S s1, s2;\n" + top },
    owner("E"),
  ],
  [
    "an external statement with two instances after the type",
    { main: "signal S {};\n" + enumeration + "external S s1,\ns2;\n" + top },
    owner("E"),
  ],
  [
    "a type from a macro that an unused file also declares",
    { main: make + "`MAKE(E);\n" + top, unused: enumeration },
    owner("E"),
  ],
  [
    "a long run of NUL characters",
    { main: `// ${"\0".repeat(80_000)}\n${enumeration}${top}` },
    owner("E"),
  ],
  [
    "a struct default that holds an array",
    { main: "struct S { longint items[]; };\n" + top },
    owner("S", "S'{items: '{1, 2}}"),
  ],
  ["an array default in parentheses", { main: top }, owner("string[]", '(\'{"a"})')],
  ["a choice of array defaults", { main: top }, owner("string[]", 'true ? \'{"a"} : \'{"b"}')],
  [
    "a type from a macro that only the default needs",
    { main: make + "`MAKE(E);\n" + top },
    owner("number", "8'(E::x)"),
  ],
])("a property declared in a file with %s is usable in the same edit", (_, files, property) => {
  const project = load(files);
  expect(isValid(project)).toEqual([true]);
  const value = property.type === "E" ? "E::x" : (property.default ?? "");
  const next = unwrap(
    apply(project, unwrap(prepare(project, [declare(property), use(project, value)]))),
  );
  expect(instance(next, "top.a").properties.owner).toMatchObject({ state: "known" });
});
test.each(['`include "types"', '`include "types"\n`define LAST', "enum E { x = 0; };"])(
  "a declaration can follow a last line without an end: %s",
  (main) => {
    const files = { outer: '`include "main"\n' + top, main, types: enumeration };
    const project = load(files, [{}], "outer");
    const commands = [use(project, "E::x"), declare(owner("E"))];
    const next = unwrap(apply(project, unwrap(prepare(project, commands))));
    expect(instance(next, "top.a").properties.owner).toMatchObject({ state: "known" });
  },
);
test("a declaration needs no more expanded text than the source", () => {
  const main = enumeration + top;
  const configurations = [{ id: "c0", roots: ["main"] }];
  const files = [{ id: "main", text: main }];
  const project = unwrap(
    open({ files, configurations, limits: { expandedCharacters: main.length } }),
  );
  const candidate = unwrap(prepare(project, [declare(owner("E"))], { mode: "sourceOnly" }));
  expect(candidate.edits.map((e) => e.start)).toEqual([enumeration.length]);
});
// An expansion or a search of the source for each command exceeds the time limit of a test.
test("one batch declares a property and uses it in thousands of components", () => {
  const ids = Array.from({ length: 3_000 }, (_, i) => i);
  const text = "some text ".repeat(20);
  const types = ids.map((i) => `reg r${i} { field { desc = "${text}"; } f; };\n`).join("");
  const instances = ids.map((i) => `r${i} i${i};\n`).join("");
  const project = load({ main: types + "addrmap top {\n" + instances + "};\n" });
  const property = { property: "owner", expression: '"x"' };
  const analysis = unwrap(project.analyze("c0"));
  assert(analysis.status === "valid");
  const nodes = project.documents[0]?.nodes.slice(0, ids.length) ?? [];
  const commands: EditCommand[][] = [
    nodes.map((target) => ({ kind: "setProperty", target, ...property })),
    Array.from(analysis.map.registers(), (target) => {
      return { kind: "setInstanceProperty", target, ...property };
    }),
  ];
  for (const uses of commands) {
    expect(uses.length).toBe(ids.length);
    const candidate = unwrap(prepare(project, [declare(owner("string")), ...uses]));
    const next = unwrap(apply(project, candidate));
    for (const path of ["top.i0", "top.i2999"])
      expect(instance(next, path).properties.owner).toMatchObject({ state: "known" });
  }
});
test("a property without a usable place in the document is a typed error", () => {
  const project = load({ main: '`include "part"\n' + top, part: "`ifdef A\n`endif\n" }, [{}, {}]);
  const missing = prepare(project, [declare(owner("E"))]);
  expect(missing).toMatchObject({ error: { code: "no-declaration-place" } });
  const inside = load({
    main: 'addrmap top {\n`include "part"\n};\n',
    part: "reg { field {} f; } a;\n",
  });
  expect(prepare(inside, [declare(owner("string"), "part")])).toMatchObject({
    error: { code: "no-declaration-place" },
  });
  const late = load({ main: top + enumeration });
  expect(prepare(late, [declare(owner("E"))]).ok).toBe(true);
  const document = {
    kind: "createDocument",
    documentId: "new",
    roots: ["c1"],
    components: [{ kind: "reg", name: "N", properties: { owner: "1" }, children: [] }],
  } as const;
  const apart = unwrap(
    open({
      files: [
        { id: "main", text: "" },
        { id: "other", text: "" },
      ],
      configurations: [
        { id: "c0", roots: ["main"] },
        { id: "c1", roots: ["other"] },
      ],
    }),
  );
  for (const commands of [
    [declare(owner("E")), use(late, "E::x")],
    [use(late, "E::x"), declare(owner("E"))],
  ])
    expect(prepare(late, commands)).toMatchObject({
      error: { code: "used-before-declaration" },
    });
  expect(prepare(apart, [document, declare(owner("number"))])).toMatchObject({
    error: { code: "used-before-declaration" },
  });
  expect(prepare(apart, [document, declare(owner("number"), "other")]).ok).toBe(true);
  const component = {
    kind: "reg",
    name: "R",
    properties: { owner: "E::x" },
    children: [],
  } as const;
  const insert = { kind: "insertComponent", documentId: "main", component } as const;
  const before = late.documents[0]?.nodes[0];
  expect(prepare(late, [declare(owner("E")), { ...insert, before }])).toMatchObject({
    error: { code: "used-before-declaration" },
  });
  expect(prepare(late, [declare(owner("E")), insert]).ok).toBe(true);
});

test("a file that is only read in a macro argument has no place before a use", () => {
  const outer = '`define DROP(x)\n`DROP(\n`include "main"\n)\n' + top;
  const project = load({ outer, main: "signal {} s;\n" }, [{}], "outer");
  expect(prepare(project, [declare(owner("number")), use(project, "1")])).toMatchObject({
    error: { code: "used-before-declaration" },
  });
});
test("a property for all components can be set on an instance", () => {
  const project = load({ main: "property owner { type = number; component = all; };\n" + top });
  const next = unwrap(apply(project, unwrap(prepare(project, [use(project, "1")]))));
  expect(instance(next, "top.a").properties.owner).toMatchObject({ state: "known" });
});

const line = fc.constantFrom(
  enumeration,
  "`MAKE(E);\n",
  "`TWO\n",
  '`include "types"\n',
  '`include "leaf"\n',
  "reg R { field {} f; };\n",
  "signal {} s;\n",
  "signal W {};\nW w1,\nw2;\n",
  "`define X\n",
  "// note\n",
  "",
);
const { block } = fc.letrec<{ block: string }>((tie) => ({
  block: fc.oneof(
    { maxDepth: 2, depthSize: "small" },
    line,
    fc
      .tuple(
        fc.constantFrom("`ifdef A\n", "`ifndef A\n", "`ifdef B\n", "`ifndef X\n"),
        fc.array(tie("block"), { maxLength: 2 }),
        fc.option(fc.array(tie("block"), { maxLength: 2 })),
      )
      .map(
        ([open, yes, no]) => open + yes.join("") + (no ? "`else\n" + no.join("") : "") + "`endif\n",
      ),
  ),
}));
const guard = fc.constantFrom(
  (body: string) => body,
  guarded,
  (body: string) => guarded(body + "`else\nsignal {} again;\n"),
);
const sources = fc
  .record({
    before: fc.array(block, { maxLength: 3 }),
    after: fc.array(block, { maxLength: 2 }),
    guard,
    types: guard,
    leaf: fc.constantFrom(
      "",
      '`include "main"\n',
      '`include "types"\n',
      "reg L { field {} f; };\n",
    ),
    root: fc.constantFrom("main", "outer"),
  })
  .map((s) => ({
    root: s.root,
    files: {
      outer: '`include "main"\n`include "types"\n`include "main"\n',
      main: make + s.guard(s.before.join("") + top + s.after.join("")),
      types: s.types(enumeration).replaceAll("G\n", "TYPES\n"),
      leaf: s.leaf.includes("main") ? guarded(s.leaf).replaceAll("G\n", "LEAF\n") : s.leaf,
    },
  }));
type Read = (files: Files, root?: string) => Project;
/** Tries every line. A line works if one declaration is valid and a second one is a duplicate. */
function firstWorkingLine(files: Files, read: Read, id: string, type: string) {
  const text = files[id] ?? "";
  const declaration = `property owner { type = ${type}; component = reg; };\n`;
  const attempt = (offset: number, inserted: string, root?: string) => {
    const changed = text.slice(0, offset) + inserted + text.slice(offset);
    return isValid(read({ ...files, [id]: root ? changed + top : changed }, root));
  };
  const readers = attempt(0, "}\n").map((valid) => !valid);
  const root = readers.includes(true) ? undefined : id;
  const starts = [0, ...Array.from(text.matchAll(/\n/g), (m) => m.index + 1)];
  return starts.find((offset) => {
    if (/^(?:`define|\/\/)/.test(text.slice(offset, offset + 7))) return false;
    if (!attempt(offset, declaration, root).every(Boolean)) return false;
    const duplicate = attempt(offset, declaration + declaration, root).map((valid) => !valid);
    return duplicate.every((found, i) => found || (root === undefined && !readers[i]));
  });
}
test("a declaration goes to the first line that works in every configuration", async () => {
  const seen = { placed: 0, used: 0, refused: 0 };
  await fc.assert(
    fc.property(
      sources,
      fc.constantFrom("E", "string"),
      fc.constantFrom("main", "types"),
      ({ files, root }, type, id) => {
        const read = (changed: Files, start: string = root) =>
          load(changed, [{}, { A: "" }], start);
        const project = read(files);
        fc.pre(isValid(project).every(Boolean));
        const expected = firstWorkingLine(files, read, id, type);
        const command = declare(owner(type), id);
        const candidate = prepare(project, [command]);
        if (expected === undefined) {
          seen.refused++;
          expect(candidate).toMatchObject({ error: { code: "no-declaration-place" } });
          return;
        }
        seen.placed++;
        expect(unwrap(candidate).edits.map((e) => e.start)).toEqual([expected]);
        const set = use(project, type === "E" ? "E::x" : '"x"');
        const both = prepare(project, [command, set]);
        const next = unwrap(apply(project, unwrap(candidate)));
        const later = unwrap(
          prepare(next, [{ ...set, ...use(next, type === "E" ? "E::x" : '"x"') }]),
        );
        if (!both.ok) {
          expect(both.error.code).toBe("used-before-declaration");
          expect(later.diagnostics).not.toEqual([]);
          return;
        }
        seen.used++;
        const used = unwrap(apply(project, both.value));
        expect(instance(used, "top.a").properties.owner).toMatchObject({ state: "known" });
      },
    ),
    { seed: 5301, numRuns: 150 },
  );
  for (const count of Object.values(seen)) expect(count).toBeGreaterThan(10);
}, 30_000);
