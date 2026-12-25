import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import {
  open,
  prepare,
  apply,
  walkSyntax,
  literal,
  type Project,
  type Result,
  type SyntaxNode,
  type EditCommand,
  type ComponentSpec,
  type ExternalProperty,
  type Instance,
} from "../../src/index.js";
import { evaluateExpression } from "../../src/values/index.js";
import { parseExpression } from "../../src/syntax/index.js";
function unwrap<T>(r: Result<T, unknown>) {
  if (!r.ok) throw Error(JSON.stringify(r.error));
  return r.value;
}
const register = "reg Word {field {} data[7:0];};\n";
const source = register + "addrmap top { Word ctrl; };";
function project(text = source, writable = true) {
  return unwrap(
    open({
      files: [{ id: "main", text, writable }],
      configurations: [{ id: "default", roots: ["main"] }],
    }),
  );
}
function target(p: Project, name: string, kind?: SyntaxNode["kind"]) {
  for (const doc of p.documents)
    for (const n of walkSyntax(doc)) {
      if (kind && kind !== n.kind) continue;
      if (n.kind === "assignment" && n.property === name) return n;
      if ("name" in n && n.name === name) return n;
    }
  throw Error("Missing target " + name);
}
function instance(p: Project, path: string) {
  const a = unwrap(p.analyze("default"));
  assert(a.status === "valid", Bun.inspect(a.diagnostics));
  const i = a.map.find(path);
  assert(i, path);
  return i;
}
function text(p: Project) {
  return p.serialize()[0]?.text;
}
const draft = { mode: "sourceOnly" } as const;
function save(p: Project, commands: readonly EditCommand[], sourceOnly = false) {
  const c = unwrap(prepare(p, commands, sourceOnly ? draft : undefined));
  const next = unwrap(apply(p, c, sourceOnly ? "draft" : "checked"));
  expect(next.documents[0]?.diagnostics).toEqual([]);
  return next;
}
test("literals round-trip and use only the escapes that SystemRDL defines", () => {
  const strings = [
    Array.from({ length: 32 }, (_, code) => String.fromCharCode(code)).join(""),
    '\\n\\t\\r\\b\\f\\u0001 "quoted" C:\\x \\',
    "😀\ud800\udfff",
  ];
  const evaluated = (source: string) => unwrap(evaluateExpression(unwrap(parseExpression(source))));
  const elements = strings.map((value) => ({ kind: "string", value }) as const);
  for (const element of elements) expect(evaluated(literal(element.value))).toEqual(element);
  expect(evaluated(literal(strings))).toMatchObject({ kind: "array", elements });
  expect(literal(['a\n\t\r"\\', ""])).toBe(`'{"a\n\t\r\\"\\\\", ""}`);
  expect(literal(false)).toBe("false");
  expect(literal(255n)).toBe("0xff");
  expect(literal(-5n)).toBe("(-5)");
});
test("layout preview matches array stride, dimensions, element size and occupied size at a fixed address", () => {
  const p = project("addrmap top {reg {regwidth=32;field {} data;} bank[2] @ 0x100 += 16;};");
  const bank = target(p, "bank");
  const c = unwrap(
    prepare(p, [
      { kind: "replaceExpression", target: bank, slot: "stride", expression: "32" },
      { kind: "replaceExpression", target: bank, slot: { dimension: 0 }, expression: "3" },
      { kind: "replaceExpression", target: target(p, "regwidth"), expression: "64" },
    ]),
  );
  expect(c.layoutChanges.find((x) => x.path === "top.bank")).toMatchObject({
    before: { address: 256n, stride: 16n, dimensions: [2n], size: 4n, occupiedSize: 20n },
    after: { address: 256n, stride: 32n, dimensions: [3n], size: 8n, occupiedSize: 72n },
  });
  expect(instance(unwrap(apply(p, c)), "top.bank[2]")).toMatchObject({ address: 320n });
});
test("a change in array shape alone is visible", () => {
  const p = project("addrmap top {reg {field {} data;} bank[2][3] += 8;};");
  const bank = target(p, "bank");
  const c = unwrap(
    prepare(p, [
      { kind: "replaceExpression", target: bank, slot: { dimension: 0 }, expression: "3" },
      { kind: "replaceExpression", target: bank, slot: { dimension: 1 }, expression: "2" },
    ]),
  );
  expect(c.layoutChanges).toHaveLength(1);
  expect(c.layoutChanges[0]).toMatchObject({
    path: "top.bank",
    before: { dimensions: [2n, 3n] },
    after: { dimensions: [3n, 2n] },
  });
});
test.each(["posedge", "negedge", "bothedge", "level", "nonsticky"])(
  "preserves %s through bare and explicit interrupt edits",
  (modifier) => {
    const original = "field F { " + modifier + " /*keep*/ intr; };";
    const p = project(original);
    const explicit = save(
      p,
      [{ kind: "setProperty", target: target(p, "F"), property: "intr", expression: "true" }],
      true,
    );
    expect(text(explicit)).toBe(original.replace("intr;", "intr = true;"));
    const changed = save(
      explicit,
      [
        {
          kind: "setProperty",
          target: target(explicit, "F"),
          property: "intr",
          expression: "false",
        },
      ],
      true,
    );
    expect(text(changed)).toBe(original.replace("intr;", "intr = false;"));
    expect(
      text(
        save(
          changed,
          [{ kind: "setProperty", target: target(changed, "F"), property: "intr" }],
          true,
        ),
      ),
    ).toBe(original);
  },
);
test("a bare property changes in place and leaves adjacent comments intact", () => {
  const original = "addrmap top { msb0 /* keep */; reg { field {} data; } ctrl; };";
  const p = project(original);
  const next = save(p, [
    { kind: "setProperty", target: target(p, "top"), property: "msb0", expression: "false" },
  ]);
  expect(text(next)).toBe(original.replace("msb0", "msb0 = false"));
  expect(
    text(save(next, [{ kind: "removeProperty", target: target(next, "top"), property: "msb0" }])),
  ).toBe(original.replace("msb0 /* keep */;", "/* keep */\n"));
});
test("a bare dynamic assignment updates in place on one instance", () => {
  const original =
    'property note {type=string;component=reg;default="old";};\n' +
    register +
    "addrmap top { Word a,b; a->note; };";
  const p = project(original);
  const next = save(p, [
    {
      kind: "setInstanceProperty",
      target: instance(p, "top.a"),
      property: "note",
      expression: '"new"',
    },
  ]);
  expect(text(next)).toBe(original.replace("a->note;", 'a->note = "new";'));
  expect(instance(next, "top.a").properties.note).toMatchObject({
    state: "known",
    value: { value: "new" },
  });
  expect(instance(next, "top.b").properties.note).toBeUndefined();
});
test("whole-array overrides apply to all elements without expanding the array", () => {
  const p = project(register + "addrmap top {Word bank[2];};");
  const override = (target: Instance) =>
    ({ kind: "setInstanceProperty", target, property: "desc", expression: '"all"' }) as const;
  expect(prepare(p, [override(instance(p, "top.bank[1]"))])).toMatchObject({
    error: { code: "unsupported-transformation" },
  });
  const next = save(p, [override(instance(p, "top.bank"))]);
  expect(text(next)).toContain('bank->desc = "all";');
  expect(instance(next, "top.bank[1]").properties.desc).toMatchObject({
    value: { kind: "string", value: "all" },
  });
});
test.each([
  ["primary", "control"],
  ["Base", "Record"],
  ["label", "title"],
])("rename follows resolved alias and struct references to %s", (name, replacement) => {
  const original =
    "struct Base {string label;};struct Child:Base {Base inner;};" +
    register +
    'addrmap top #(Base P=Base\'{label:"x"}){desc=P.label;Word primary;alias primary Word mirror;};';
  const p = project(original + " // primary Base label");
  const next = save(p, [{ kind: "rename", target: target(p, name), name: replacement }]);
  expect(text(next)).toBe(original.replaceAll(name, replacement) + " // primary Base label");
});
test("rename follows hierarchical references through comments and preserves layout correspondence", () => {
  const original = register + "addrmap top { Word ctrl; ctrl /* path */ . data -> reset = 1; };";
  const p = project(original);
  const c = unwrap(prepare(p, [{ kind: "rename", target: target(p, "ctrl"), name: "status" }]));
  expect(text(unwrap(apply(p, c)))).toBe(original.replaceAll("ctrl", "status"));
  expect(c.layoutChanges.find((x) => x.path === "top.status")).toMatchObject({
    previousPath: "top.ctrl",
    before: { address: 0n },
    after: { address: 0n },
  });
});
test.each([
  ["R r1, r2;", "r1", ["r1", "r2 4 0"]],
  ["R r1, r2;", "r2", ["r2"]],
  ["R r1 @0, r2 @4;", "r1", ["r1"]],
  ["R r1, r2, r3;", "r1", ["r1", "r2 4 0", "r3 8 4"]],
  ["R r1, r2, r3;", "r1 r3", ["r1", "r2 4 0", "r3"]],
  ["external R r1, r2, r3;", "r1 r2", ["r1", "r2", "r3 8 0"]],
  ["reg {field {} f;} r1, r2;", "r1", ["r1", "r2 4 0"]],
  ["R r1; R r2; R r3;", "r2", ["r2", "r3 8 4"]],
])("a delete from %j of %s keeps the others", (body, names, expected) => {
  const p = project(`reg R {field {} f;};addrmap top {${body}R last @0x100;};`);
  const deleted = names.split(" ");
  const c = unwrap(
    prepare(
      p,
      deleted.map((name) => ({ kind: "delete", target: target(p, name) })),
    ),
  );
  const changes = c.layoutChanges
    .filter(({ path }) => /^top\.r\d$/.test(path))
    .map(({ path, before, after }) => [path.slice(4), after && before?.address, after?.address]);
  expect(changes.map((x) => x.filter((v) => v !== undefined).join(" ")).sort()).toEqual(expected);
});
test("a renamed instance of a list stays the same instance", () => {
  const p = project("reg R {field {} f;};addrmap top {R a, b;};");
  const c = unwrap(prepare(p, [{ kind: "rename", target: target(p, "b"), name: "c" }]));
  expect(c.layoutChanges.map(({ path, previousPath }) => [previousPath, path])).toEqual([
    ["top.b", "top.c"],
    ["top.b.f", "top.c.f"],
  ]);
});
test("delete and recreate the same path reports removal and addition separately", () => {
  const p = project("addrmap top { reg { field {} f; } a; };");
  const c = unwrap(
    prepare(p, [
      { kind: "delete", target: target(p, "a") },
      {
        kind: "insertComponent",
        documentId: "main",
        parent: target(p, "top"),
        component: { kind: "reg", instance: "a", children: [{ kind: "field", instance: "f" }] },
      },
    ]),
  );
  const changes = c.layoutChanges.filter((x) => x.path === "top.a");
  expect(changes).toHaveLength(2);
  expect(changes.some((x) => x.before && !x.after)).toBe(true);
  expect(changes.some((x) => !x.before && x.after)).toBe(true);
});
test("a nested declaration cannot capture an existing outer reference", () => {
  const p = project(
    "reg A { field {} f[7:0]; }; addrmap top { reg B { field {} f[15:0]; }; B b; A a; };",
  );
  expect(prepare(p, [{ kind: "rename", target: target(p, "B"), name: "A" }])).toMatchObject({
    error: { code: "rename-capture" },
  });
});
test("inactive uses require an explicit partial rename", () => {
  const inactive = "\n`ifdef OFF\nWord hidden;\n`endif\n";
  const p = project(source + inactive);
  const command = { kind: "rename", target: target(p, "Word"), name: "Data" } as const;
  expect(prepare(p, [command])).toMatchObject({ error: { code: "incomplete-rename" } });
  const c = unwrap(prepare(p, [{ ...command, partial: true }]));
  expect(c.diagnostics.map((d) => d.code)).toContain("partial-rename");
  expect(text(unwrap(apply(p, c)))).toBe(source.replaceAll("Word", "Data") + inactive);
});
test("a rename of a property includes inactive text", () => {
  const original =
    'property note { type=string; component=field; };\naddrmap top { reg { field {\n`ifdef OFF\nnote = "inactive note";\n`endif\n} f; } a; };';
  const p = project(original);
  const c = unwrap(prepare(p, [{ kind: "rename", target: target(p, "note"), name: "annotation" }]));
  expect(text(unwrap(apply(p, c)))).toBe(original.replaceAll("note ", "annotation "));
});
test("read-only references block a complete rename atomically", () => {
  const files = [
    { id: "defs", text: register },
    { id: "main", text: "addrmap top { Word ctrl; };", writable: false },
  ];
  const p = unwrap(open({ files, configurations: [{ id: "c", roots: ["defs", "main"] }] }));
  expect(prepare(p, [{ kind: "rename", target: target(p, "Word"), name: "New" }])).toMatchObject({
    error: { code: "read-only" },
  });
  expect(p.serialize().map((f) => f.text)).toEqual(files.map((f) => f.text));
});
test("configuration values and top selections require partial rename", () => {
  const original = "enum E { A=0; }; addrmap top #(E MODE=E::A) { reg { field {} f; } rr; };";
  const p = unwrap(
    open({
      files: [{ id: "main", text: original }],
      configurations: [{ id: "c", roots: ["main"], top: "top", parameters: { MODE: "E::A" } }],
    }),
  );
  for (const [name, use] of [
    ["E", "the parameter 'MODE' of configuration 'c'"],
    ["top", "the top of configuration 'c'"],
  ] as const) {
    const c = { kind: "rename", target: target(p, name), name: "Renamed" } as const;
    expect(prepare(p, [c])).toMatchObject({ error: { code: "incomplete-rename" } });
    const candidate = unwrap(prepare(p, [{ ...c, partial: true }]));
    expect(candidate.diagnostics.find((d) => d.code === "partial-rename")?.message).toContain(use);
    expect(apply(p, candidate).ok).toBe(false);
    expect(text(unwrap(apply(p, candidate, "draft")))).toBe(
      original.replaceAll(new RegExp("\\b" + name + "\\b", "g"), "Renamed"),
    );
  }
});
test("top selection uses resolved definitions across configurations", () => {
  const original = "addrmap A {reg {field {} A;} ctrl;} A; addrmap B {reg {field {} f;} ctrl;};";
  const p = unwrap(
    open({
      files: [{ id: "main", text: original }],
      configurations: ["A", "B"].map((top) => ({ id: top, roots: ["main"], top })),
    }),
  );
  const options = { mode: "configured", configurations: ["A"] } as const;
  expect(
    prepare(p, [{ kind: "rename", target: target(p, "B"), name: "C" }], options),
  ).toMatchObject({ error: { code: "incomplete-rename" } });
  const root = target(p, "A", "component");
  assert(root.kind === "component" && root.instances[0]);
  const candidate = unwrap(
    prepare(
      p,
      [
        { kind: "rename", target: root.instances[0], name: "inst" },
        { kind: "rename", target: target(p, "A", "instance"), name: "data" },
      ],
      options,
    ),
  );
  expect(candidate.analyses.A?.topSelection?.definition.range).toEqual(root.nameRange);
  expect(candidate.diagnostics.map((d) => d.code)).toContain("root.instance");
  expect(text(unwrap(apply(p, candidate, "draft")))).toBe(
    original.replace("field {} A", "field {} data").replace("} A; addrmap", "} inst; addrmap"),
  );
});
test("the candidate exposes frozen analyses and only applies to its base", () => {
  const p = project();
  const command = {
    kind: "setProperty",
    target: target(p, "top"),
    property: "desc",
    expression: '"saved"',
  } as const;
  const c = unwrap(prepare(p, [command]));
  expect(c.base).toBe(p);
  expect(Object.isFrozen(c)).toBe(true);
  expect(Object.isFrozen(c.analyses)).toBe(true);
  const a = c.analyses.default;
  assert(a?.status === "valid");
  expect(a.map.find("top")?.properties.desc).toMatchObject({ value: { value: "saved" } });
  const other = unwrap(prepare(p, [{ ...command, expression: '"lost"' }]));
  const next = unwrap(apply(p, c));
  expect(text(next)).toContain('desc = "saved";');
  expect(text(p)).toBe(source);
  for (const result of [
    apply(next, other, "draft"),
    apply(project(), c),
    apply(p, { ...c }, "draft"),
  ])
    expect(result).toMatchObject({ error: { code: "stale-candidate" } });
});
test("copied and foreign syntax and instance targets cannot edit the project", () => {
  const p = project(),
    q = project();
  for (const node of [target(q, "ctrl"), { ...target(p, "ctrl") }])
    expect(prepare(p, [{ kind: "delete", target: node }], draft)).toMatchObject({
      error: { code: "stale-target" },
    });
  for (const malformed of [{ documentId: "main" }, { documentId: "main", range: null }]) {
    const command = { kind: "delete", target: malformed };
    const result: unknown = Reflect.apply(prepare, undefined, [p, [command], draft]);
    expect(result).toMatchObject({ error: { code: "stale-target" } });
  }
  for (const i of [instance(q, "top.ctrl"), { ...instance(p, "top.ctrl") }])
    expect(
      prepare(p, [{ kind: "setInstanceProperty", target: i, property: "desc", expression: '"x"' }]),
    ).toMatchObject({ error: { code: "stale-target" } });
});
test("checked acceptance requires every selected analysis to be valid", () => {
  const p = unwrap(
    open({
      files: [{ id: "main", text: source }],
      configurations: [
        { id: "__proto__", roots: ["main"] },
        { id: "bad", roots: ["main"], top: "missing" },
      ],
    }),
  );
  const commands = [
    { kind: "setProperty", target: target(p, "top"), property: "desc", expression: '"new"' },
  ] as const;
  const c = unwrap(prepare(p, commands));
  expect(Object.getPrototypeOf(c.analyses)).toBeNull();
  expect(c.analyses.__proto__?.status).toBe("valid");
  expect(c.analyses.bad?.status).toBe("failed");
  expect(apply(p, c)).toMatchObject({ error: { code: "validation-required" } });
  expect(text(unwrap(apply(p, c, "draft")))).toContain('desc = "new";');
  const selected = unwrap(
    prepare(p, commands, { mode: "configured", configurations: ["__proto__"] }),
  );
  expect(text(unwrap(apply(p, selected)))).toBe(text(unwrap(apply(p, c, "draft"))));
});
test("checked acceptance uses active source while missing includes require draft", () => {
  const inactive = "`ifdef BAD\n??? malformed ???\n`else\n" + source + "\n`endif\n";
  const p = project(inactive);
  const c = unwrap(prepare(p, []));
  expect(c.analyses.default?.status).toBe("valid");
  expect(text(unwrap(apply(p, c)))).toBe(inactive);
  const missing = '`include "missing"\n' + source;
  const q = project(missing);
  const partial = unwrap(prepare(q, []));
  expect(partial.analyses.default?.status).toBe("partial");
  expect(partial.diagnostics.map((d) => d.code)).toContain("missing-include");
  expect(apply(q, partial)).toMatchObject({ error: { code: "validation-required" } });
  expect(text(unwrap(apply(q, partial, "draft")))).toBe(missing);
});
test("source-only changes preserve mixed line endings and the previous project", () => {
  const original =
    "// keep\r\naddrmap top {\n    reg { field { reset = 8'h00; /* keep */ } data[7:0]; } ctrl; //tail\r\n};\n";
  const p = project(original);
  const command = {
    kind: "replaceExpression",
    target: target(p, "reset"),
    expression: "8'h02",
  } as const;
  const c = unwrap(prepare(p, [command], draft));
  expect(apply(p, c)).toMatchObject({ error: { code: "validation-required" } });
  expect(text(unwrap(apply(p, c, "draft")))).toBe(original.replace("8'h00", "8'h02"));
  expect(text(save(p, [command]))).toBe(original.replace("8'h00", "8'h02"));
  expect(text(p)).toBe(original);
  for (const expression of ["1; sw = w", "1 // consumes suffix"])
    expect(prepare(p, [{ ...command, expression }], draft)).toMatchObject({
      error: { code: "invalid-command" },
    });
});
test("read-only and overlapping edits fail atomically", () => {
  const p = project(source, false);
  expect(prepare(p, [{ kind: "delete", target: target(p, "top") }], draft)).toMatchObject({
    error: { code: "read-only" },
  });
  const q = project();
  const command = {
    kind: "replaceExpression",
    target: target(q, "data"),
    slot: "msb",
    expression: "6",
  } as const;
  expect(prepare(q, [command, { ...command, expression: "5" }])).toMatchObject({
    error: { code: "conflicting-edits" },
  });
  const word = target(q, "Word");
  const both = prepare(q, [{ kind: "delete", target: word }, command]);
  assert(!both.ok);
  const { start } = target(q, "data").range;
  expect(both.error.ranges).toMatchObject([
    { documentId: "main", start: 0, end: register.length - 1 },
    { documentId: "main", start: start + 5, end: start + 6 },
  ]);
  expect(text(q)).toBe(source);
});
test("malformed nested input, recursive specs, positional arguments, and UDP injection return errors", () => {
  const p = project();
  const recursive: ComponentSpec = { kind: "reg", instance: "loop", children: [] };
  Object.assign(recursive, { children: [recursive] });
  const property = {
    name: "p",
    type: "longint unsigned",
    components: ["field"],
    default: "1",
  };
  const bad: unknown[] = [
    null,
    { kind: "setInstanceProperty" },
    { kind: "removeExpression", target: target(p, "ctrl"), slot: "msb" },
    { kind: "setBitRange", target: target(p, "data"), msb: "7" },
    { kind: "declareProperty", documentId: "main" },
    { kind: "createDocument", documentId: "new", components: {} },
    { kind: "createDocument", documentId: "new", components: [recursive] },
    {
      kind: "insertComponent",
      documentId: "main",
      component: { kind: "reg", name: "Z", children: {} },
    },
    {
      kind: "insertInstance",
      documentId: "main",
      instance: { kind: "instance", type: "Word", name: "a", arguments: ["1"] },
    },
    {
      kind: "replaceExpression",
      target: target(p, "ctrl"),
      slot: { argument: 0 },
      expression: "1",
    },
    ...[
      { type: "longint unsigned; default=3" },
      { default: "1; component=all" },
      { components: ["field; default=3"] },
    ].map((fields) => ({
      kind: "declareProperty",
      documentId: "main",
      property: { ...property, ...fields },
    })),
  ];
  for (const item of bad) {
    const result: unknown = Reflect.apply(prepare, undefined, [p, [item], draft]);
    expect(result).toMatchObject({ ok: false });
  }
});
test("adding a document copies nested specs and attaches it to a configuration", () => {
  const p = project("");
  const properties = { sw: "rw", hw: "r" };
  const children: ComponentSpec[] = [
    {
      kind: "reg",
      instance: "control",
      children: [{ kind: "field", instance: "enable", range: { msb: "7", lsb: "0" }, properties }],
    },
  ];
  const c = unwrap(
    prepare(p, [
      {
        kind: "createDocument",
        documentId: "new",
        roots: ["default"],
        components: [{ kind: "addrmap", name: "top", children }],
      },
    ]),
  );
  properties.sw = "w";
  children.length = 0;
  const next = unwrap(apply(p, c));
  expect(next.configurations[0]?.roots).toEqual(["main", "new"]);
  expect(next.serialize()[1]?.text).toContain("sw = rw;");
  expect(instance(next, "top.control.enable")).toMatchObject({ msb: 7, lsb: 0 });
  expect(p.serialize()).toHaveLength(1);
  expect(next.documents[0]?.nodes).toBe(p.documents[0]?.nodes);
});
test("parameter defaults, named arguments and new instances preserve surrounding source", () => {
  const original =
    "reg word #(longint unsigned WIDTH = 8) { field {} f[WIDTH-1:0]; };\naddrmap top { word #(.WIDTH(16)) rr; };\n";
  const p = project(original);
  const next = save(p, [
    {
      kind: "replaceExpression",
      target: target(p, "word"),
      slot: { parameter: "WIDTH" },
      expression: "12",
    },
    {
      kind: "replaceExpression",
      target: target(p, "rr"),
      slot: { argument: "WIDTH" },
      expression: "24",
    },
  ]);
  expect(text(next)).toBe(
    original.replace("WIDTH = 8", "WIDTH = 12").replace("WIDTH(16)", "WIDTH(24)"),
  );
  const inserted = save(next, [
    {
      kind: "insertInstance",
      documentId: "main",
      parent: target(next, "top"),
      instance: {
        kind: "instance",
        type: "word",
        name: "second",
        arguments: { WIDTH: "16" },
        address: "16",
      },
    },
  ]);
  expect(instance(inserted, "top.second")).toMatchObject({ address: 16n });
  expect(instance(inserted, "top.second.f")).toMatchObject({ msb: 15 });
});
test("insertion previews moved implicit registers and field boundaries", () => {
  const original =
    "addrmap top {\n    reg {field {} x[7:0];} first;\n    reg {field {} y;} second;\n};\n";
  const p = project(original),
    top = target(p, "top");
  assert(top.kind === "component" && top.body[0]);
  const c = unwrap(
    prepare(p, [
      {
        kind: "insertComponent",
        documentId: "main",
        parent: top,
        before: top.body[0],
        component: { kind: "reg", instance: "added", children: [{ kind: "field", instance: "f" }] },
      },
      { kind: "replaceExpression", target: target(p, "x"), slot: "msb", expression: "9" },
      { kind: "replaceExpression", target: target(p, "x"), slot: "lsb", expression: "2" },
    ]),
  );
  expect(c.layoutChanges.find((x) => x.path === "top.first")).toMatchObject({
    before: { address: 0n },
    after: { address: 4n },
  });
  expect(c.layoutChanges.find((x) => x.path === "top.second")).toMatchObject({
    before: { address: 4n },
    after: { address: 8n },
  });
  expect(c.layoutChanges.find((x) => x.path === "top.first.x")).toMatchObject({
    before: { lsb: 0, msb: 7 },
    after: { lsb: 2, msb: 9 },
  });
  expect(instance(unwrap(apply(p, c)), "top.added")).toMatchObject({ address: 0n });
});
test("UDP edits preserve order, spacing and comments while adding defaults", () => {
  const original =
    "property note { component = field; /* metadata */ type = bit; };\naddrmap top { reg { field { note = 1; } f; } a; };";
  const p = project(original);
  const property = {
    name: "note",
    type: "longint unsigned",
    components: ["field"],
  } as const;
  const next = save(p, [{ kind: "editPropertyDeclaration", target: target(p, "note"), property }]);
  expect(text(next)).toBe(original.replace("type = bit", "type = longint unsigned"));
  const q = project(original.replace("note = 1", "note"));
  const added = save(q, [
    {
      kind: "editPropertyDeclaration",
      target: target(q, "note"),
      property: { ...property, default: "12" },
    },
  ]);
  expect(instance(added, "top.a.f").properties.note).toMatchObject({
    value: { kind: "integer", value: 12n },
  });
});
test.each(["a", "b"])("deleting %s preserves its comma-list sibling", (name) => {
  const p = project(register + "addrmap top { Word a, b; };");
  expect(text(save(p, [{ kind: "delete", target: target(p, name) }]))).toBe(
    register + "addrmap top { Word " + (name === "a" ? "b" : "a") + "; };",
  );
});
test("deleting a sole inline instance removes only anonymous declarations and retains comments", () => {
  for (const [body, expected] of [
    ["reg { /* inside */ field {} f; } a;", "/* inside */\n"],
    ["reg R { field {} f; } a;", "reg R { field {} f; };"],
  ] as const) {
    const original = "// before\naddrmap top { " + body + " }; // after\n";
    const p = project(original);
    expect(text(save(p, [{ kind: "delete", target: target(p, "a") }], true))).toBe(
      original.replace(body, expected),
    );
  }
});
test.each(["addrmap top { reg { field {} f; } a; };", register + "addrmap top { Word b,a; };"])(
  "duplication retains both comma-list entries in %s",
  (original) => {
    const p = project(original);
    expect(text(save(p, [{ kind: "duplicate", target: target(p, "a"), name: "copy" }]))).toBe(
      original.replace("a;", "a, copy;"),
    );
  },
);
test("duplicating a definition retains the original and omits its comments and inline instances from the copy", () => {
  const original = "addrmap top { reg R { /* once */ field {} f; } a,b; };";
  const p = project(original);
  const next = save(p, [{ kind: "duplicate", target: target(p, "R"), name: "S" }]);
  expect(text(next)).toBe(original.replace("a,b;", "a,b;\nreg S {   field {} f; };"));
});

test.each([
  ["external reg R {field {} f;} a;", "reg R2 {field {} f;};"],
  ["internal /* here */ reg R {field {} f;} a;", "reg R2 {field {} f;};"],
  ["reg R {field {} f;} external a;", "reg R2 {field {} f;};"],
  ["external R a;", "external R a2;"],
])("the copy of %j has its place and no rest of the instances", (statement, copy) => {
  const source = (body: string) => `reg R {field {} f;};\r\naddrmap top {\r\n  ${body}\r\n};`;
  const p = project(source(statement));
  const parent = target(p, "top", "component");
  const node = [...walkSyntax(parent.children)].find((n) => "name" in n && n.name);
  assert(node && "name" in node);
  const next = save(p, [{ kind: "duplicate", target: node, name: `${node.name}2` }]);
  expect(text(next)).toBe(source(`${statement}\r\n  ${copy}`));
});
test("declaring a property preserves the existing file and emits a parsed declaration", () => {
  const original = "// keep\r\n";
  const p = project(original);
  const next = save(
    p,
    [
      {
        kind: "declareProperty",
        documentId: "main",
        property: {
          name: "note",
          type: "string",
          components: ["reg", "field"],
          default: '"new"',
        },
      },
    ],
    true,
  );
  expect(text(next)).toBe(
    original + 'property note { type = string; component = reg | field; default = "new"; };\r\n',
  );
  expect(next.documents[0]?.nodes[0]).toMatchObject({
    kind: "property",
    name: "note",
    components: ["reg", "field"],
  });
});
const group = (type: string, extra: Partial<ExternalProperty> = {}): ExternalProperty => ({
  name: "group",
  type,
  components: ["reg"],
  ...extra,
});
test("one edit replaces a property and sets the new one on bodies and instances", () => {
  const p = project(
    "property old { type = string; component = reg; };\n" +
      register +
      'addrmap top {\n    reg { old = "x"; field {} f; } a;\n    Word b, c;\n};\n',
  );
  const top = target(p, "top");
  assert(top.kind === "component" && top.body[0]);
  const names = ["SDI", 'line\n  "two"'];
  const next = save(p, [
    { kind: "delete", target: target(p, "old", "property") },
    { kind: "declareProperty", documentId: "main", property: group("string[]") },
    { kind: "removeProperty", target: top.body[0], property: "old" },
    { kind: "setProperty", target: top.body[0], property: "group", expression: literal(names) },
    {
      kind: "setInstanceProperty",
      target: instance(p, "top.b"),
      property: "group",
      expression: literal(names),
    },
  ]);
  const elements = names.map((value) => ({ kind: "string", value }));
  for (const path of ["top.a", "top.b"])
    expect(instance(next, path).properties.group).toMatchObject({ value: { elements } });
  expect(instance(next, "top.c").properties.group).toBeUndefined();
});
test("an inserted component keeps line breaks inside its strings", () => {
  const p = project("addrmap top {\r\n    reg { field {} f; } a;\r\n};\r\n");
  const desc = "one\ntwo\r\n three";
  const child: ComponentSpec = {
    kind: "field",
    instance: "f",
    properties: { desc: literal(desc) },
  };
  const next = save(p, [
    {
      kind: "insertComponent",
      documentId: "main",
      parent: target(p, "top"),
      component: { kind: "reg", instance: "b", children: [child] },
    },
  ]);
  expect(instance(next, "top.b.f").properties.desc).toMatchObject({ value: { value: desc } });
});
test("removing an instance property affects only the assignment to that instance", () => {
  const p = project(
    register +
      'addrmap top { regfile { Word inner; } rf; Word a; rf.inner->desc = "x"; a->desc = "y"; };',
  );
  const remove = (from: Project, path: string) =>
    ({ kind: "removeInstanceProperty", target: instance(from, path), property: "desc" }) as const;
  const next = save(p, [remove(p, "top.rf.inner")]);
  expect(text(next)).toBe(text(p)?.replace(' rf.inner->desc = "x";', ""));
  expect(prepare(next, [remove(next, "top.rf.inner")])).toMatchObject({
    error: { code: "missing-target" },
  });
});
test.each(
  ["\n", "\r\n"].flatMap((eol) =>
    [
      ['    name = "x";', []],
      ['\t  name = "x"; \t', []],
      ['    name = "x"; desc = "y";', []],
      ['    name = "x"; // keep', ["    // keep"]],
      ['    /* keep */ name = "x";', ["    /* keep */"]],
      ['    name = "x"; reg { field {} f; } b;', ["    reg { field {} f; } b;"]],
      ["    name =", '        "x";', []],
    ].map((lines) => ({ eol, before: lines.slice(0, -1), after: lines.at(-1) ?? [] })),
  ),
)("removing assignments removes only the lines that they leave empty: %j", (row) => {
  const { eol, before, after } = row;
  const file = (lines: readonly (string | readonly string[])[]) =>
    ["addrmap top {", ...lines.flat(), "    reg { field {} f; } a;", "};", ""].join(eol);
  const p = project(file(before));
  const component = target(p, "top");
  assert(component.kind === "component");
  const names = component.body.flatMap((node) =>
    node.kind === "assignment" ? [node.property] : [],
  );
  const next = save(
    p,
    names.map((property) => ({ kind: "removeProperty", target: component, property })),
  );
  expect(text(next)).toBe(file([after]));
});
test("a comment that touches a replaced value stays", () => {
  const source = 'addrmap top { name = /* kept */"x"/* too */; reg { field {} f; } a; };';
  const p = project(source);
  const command = { kind: "setProperty", target: target(p, "top"), property: "name" } as const;
  const next = save(p, [{ ...command, expression: '"y"' }]);
  expect(text(next)).toBe(source.replace('"x"', '"y"'));
});
test.each(['addrmap top {\n    name = "x";\n};\n', 'addrmap top { name = "x"; };\n'])(
  "two removals of one assignment conflict in %s",
  (source) => {
    const p = project(source);
    const command = { kind: "removeProperty", target: target(p, "top"), property: "name" } as const;
    expect(prepare(p, [command, command])).toMatchObject({ error: { code: "conflicting-edits" } });
  },
);
test("a component can replace the assignment that it is inserted before", () => {
  const p = project('addrmap top {\n    name = "x";\n    reg { field {} f; } a;\n};\n');
  const top = target(p, "top");
  assert(top.kind === "component");
  const component: ComponentSpec = {
    kind: "reg",
    instance: "b",
    children: [{ kind: "field", instance: "f" }],
  };
  const next = save(p, [
    { kind: "insertComponent", documentId: "main", parent: top, before: top.body[0], component },
    { kind: "removeProperty", target: top, property: "name" },
  ]);
  expect(instance(next, "top").children.map(({ name }) => name)).toEqual(["b", "a"]);
});
test("one edit changes a property type and all of its values", () => {
  const p = project(
    'property group { type = string; component = reg; default = "none"; };\n' +
      register +
      'addrmap top { default group = "D"; reg { group = "X"; field {} f; } a; Word b; reg { field {} f; } c; b->group = "Y"; };',
  );
  const top = target(p, "top");
  assert(top.kind === "component" && top.body[0] && top.body[1]);
  const next = save(p, [
    {
      kind: "editPropertyDeclaration",
      target: target(p, "group", "property"),
      property: group("string[]", { default: literal(["none"]) }),
    },
    { kind: "replaceExpression", target: top.body[0], expression: literal(["D"]) },
    { kind: "setProperty", target: top.body[1], property: "group", expression: literal(["X"]) },
    {
      kind: "setInstanceProperty",
      target: instance(p, "top.b"),
      property: "group",
      expression: literal(["Y"]),
    },
  ]);
  for (const [path, value] of [
    ["top.a", "X"],
    ["top.b", "Y"],
    ["top.c", "D"],
  ] as const)
    expect(instance(next, path).properties.group).toMatchObject({
      value: { kind: "array", elements: [{ value }] },
    });
  expect(target(next, "group", "property")).toMatchObject({
    attributes: [{}, {}, { expression: { text: `'{"none"}` } }],
  });
});
test("a nested instance with the selected top name can be renamed independently", () => {
  const original = "addrmap top { reg { field {} top; } rr; };";
  const p = unwrap(
    open({
      files: [{ id: "main", text: original }],
      configurations: [{ id: "default", roots: ["main"], top: "top" }],
    }),
  );
  const next = save(p, [{ kind: "rename", target: target(p, "top", "instance"), name: "data" }]);
  expect(text(next)).toBe(original.replace("field {} top", "field {} data"));
});
test("renaming an enum keeps a field with the same name", () => {
  const p = project(
    "enum state {busy=1;};addrmap top {reg {field {encode=state;reset=2'(state::busy);} state[1:0];} ctrl;};",
  );
  const next = save(p, [{ kind: "rename", target: target(p, "state", "enum"), name: "Mode" }]);
  expect(text(next)).toBe(
    "enum Mode {busy=1;};addrmap top {reg {field {encode=Mode;reset=2'(Mode::busy);} state[1:0];} ctrl;};",
  );
});

test("setting an already bare property emits no edits", () => {
  const p = project("addrmap top {msb0;reg {field {} data;} ctrl;};");
  const candidate = unwrap(
    prepare(p, [{ kind: "setProperty", target: target(p, "top"), property: "msb0" }]),
  );
  expect(candidate.edits).toEqual([]);
});
