import { expect, test } from "bun:test";
import { compile, openSource } from "../../src/index.js";
import assert from "node:assert/strict";
import { nullRecord } from "../../src/source/index.js";
import {
  createMap,
  type Instance,
  type RegInstance,
  type FieldInstance,
} from "../../src/map/index.js";

test("address hits select array elements and all aliases without enumerating array dimensions", () => {
  const common = {
    external: false,
    explicitAddress: false,
    explicitStride: false,
    defaultRegWidth: 32,
    dimensions: [],
    properties: {},
    parameters: {},
    enums: {},
    children: [],
  };
  const field: FieldInstance = {
    ...common,
    kind: "field",
    name: "data",
    path: "top.bank.ctrl.data",
    width: 8,
    lsb: 0,
    msb: 7,
  };
  const ctrl: RegInstance = {
    ...common,
    kind: "reg",
    name: "ctrl",
    path: "top.bank.ctrl",
    regWidth: 32,
    accessWidth: 32,
    virtual: false,
    address: 4n,
    size: 4n,
    occupiedSize: 4n,
    children: [field],
  };
  const alias: RegInstance = {
    ...ctrl,
    name: "alias",
    path: "top.bank.alias",
    aliasTarget: ctrl.path,
    children: [],
  };
  const count = 1_000_000_000n;
  const bank: Instance = {
    ...common,
    kind: "regfile",
    name: "bank",
    path: "top.bank",
    address: 0n,
    dimensions: [count, 3n],
    stride: 16n,
    size: 8n,
    occupiedSize: 48n * count - 8n,
    children: [ctrl, alias],
  };
  const top: Instance = {
    ...common,
    kind: "addrmap",
    name: "top",
    path: "top",
    address: 0n,
    size: 48n * count,
    occupiedSize: 48n * count,
    children: [bank],
  };
  const map = createMap({ roots: [top], complete: true });
  const path = "top.bank[999999999][2]";
  const hits = map.at(48n * count - 10n);
  expect(hits.map((h) => h.instance.path)).toEqual(["top", path, path + ".alias", path + ".ctrl"]);
  const reg = map.find(path + ".ctrl"),
    data = map.find(path + ".ctrl.data");
  assert(reg?.kind === "reg" && data);
  expect(hits[3]?.instance).toBe(reg);
  expect(hits[3]?.indices).toEqual([count - 1n, 2n]);
  expect(map.parentOf(data)).toBe(reg);
  expect(map.parentOf(reg)).toBe(map.find(path));
  expect(map.find(path + ".alias")).toMatchObject({ aliasTarget: path + ".ctrl" });
  expect(map.find("top.bank[1000000000][0]")).toBeUndefined();
  expect(map.at(9n).map((h) => h.instance.path)).toEqual(["top"]);
  expect([...map.walk()]).toHaveLength(5);
  expect([...map.registers()]).toEqual([ctrl, alias]);
  expect([...map.fields()]).toEqual([field]);
  expect(map.effectiveProperty(reg, "constructor")).toBeUndefined();
  expect(Object.getPrototypeOf(nullRecord())).toBeNull();
  const other = createMap({ roots: [top], complete: false });
  expect(other.find("top.bank.ctrl")).toBe(ctrl);
  expect(other.parentOf(data)).toBeUndefined();
});

test("multidimensional lookup rejects incomplete and invalid indices and preserves base addresses", () => {
  const a = compile("addrmap top { reg { field {} f; } bank[2][4] @ 0x100 += 0x10; };");
  assert(a.status === "valid");
  const cell = a.map.find("top.bank[1][3]");
  expect(cell).toMatchObject({ path: "top.bank[1][3]", address: 0x170n, dimensions: [] });
  expect(Object.isFrozen(cell)).toBe(true);
  expect(a.map.find("top.bank[1][3].f")?.path).toBe("top.bank[1][3].f");
  expect(a.map.find("top.bank")).toMatchObject({ address: 0x100n, dimensions: [2n, 4n] });
  for (const suffix of ["[2][0]", "[1]", "[-1][0]"])
    expect(a.map.find("top.bank" + suffix)).toBeUndefined();
});
test("nested array elements contribute independent address offsets", () => {
  const a = compile(
    "addrmap top { regfile { reg { field {} f; } bank[2] @ 0x10 += 0x8; } group[3] @ 0x100 += 0x40; };",
  );
  assert(a.status === "valid");
  expect(a.map.find("top.group[2].bank[1]")).toMatchObject({ address: 0x198n });
  expect(a.map.find("top.group.bank")).toMatchObject({ address: 0x110n });
});
/** The `%=`, the `@` and the `+=` of each instance, as `16 @ +=`. */
function placesOf(roots: readonly Instance[]) {
  const map = createMap({ roots, complete: true });
  return Object.fromEntries(
    [...map.walk()].flatMap((node) => {
      if (!("address" in node)) return [];
      const parts = [node.alignment, node.explicitAddress && "@", node.explicitStride && "+="];
      return [[node.path.slice("top.".length), parts.filter(Boolean).join(" ")]];
    }),
  );
}
test("an instance tells its own alignment and whether the source gives its address and stride", () => {
  const text = `\`define AT @0x400
    \`define STEP += 8
    \`define ALIGN(n) %= n
    reg R {field {} f;};
    regfile G #(longint unsigned A = 8, longint unsigned P = 64) {
      alignment = 4; R plain; R aligned %= A; R at @P; R list[2] += 8 %= (A * 2);
    };
    addrmap top {
      R none; R sized %= 8'd64; R grouped %= (64); R macro \`ALIGN(32); R fixed \`AT;
      R zero[2] @0x500 += 8, after, tight[2], spread[2] \`STEP; G g; G #(.A(32), .P(0x100)) h %= 0x200;
      external mem {mementries = 8; memwidth = 32; R v @8; R next_v;} m @0x2000;
    };`;
  const report = compile(text);
  assert(report.status === "valid");
  const { roots } = report.map;
  const expected = {
    "": "",
    none: "",
    sized: "64",
    grouped: "64",
    macro: "32",
    fixed: "@",
    zero: "@ +=",
    after: "",
    tight: "",
    spread: "+=",
    m: "@",
    "m.v": "@",
    "m.next_v": "",
    g: "",
    "g.plain": "",
    "g.aligned": "8",
    "g.at": "@",
    "g.list": "16 +=",
    h: "512",
    "h.plain": "",
    "h.aligned": "32",
    "h.at": "@",
    "h.list": "64 +=",
  };
  expect(placesOf(roots)).toEqual(expected);
  expect(placesOf(structuredClone(roots))).toEqual(expected);
  expect(report.map.find("top.h.list[1]")).toMatchObject({
    alignment: 64n,
    explicitAddress: false,
    explicitStride: true,
  });
});
test("a container tells the width that a new register in it gets", () => {
  const text = `enum W {half = 16;};
    regfile Before {reg {field {} f;} r0;};
    default regwidth = W::half;
    regfile Sized #(longint unsigned N = 8) {default regwidth = N; Before old; regfile {reg {field {} f;} r0;} new;};
    addrmap top {
      Sized a; Sized #(.N(64)) b;
      regfile {reg {field {} f;} r0; default regwidth = 32;} late;
      external mem {mementries = 2; memwidth = 32;} ram;
    };`;
  const report = compile(text);
  assert(report.status === "valid");
  const widths = [...report.map.walk()].flatMap((node) =>
    "defaultRegWidth" in node ? [[node.path, node.defaultRegWidth]] : [],
  );
  expect(Object.fromEntries(widths)).toEqual({
    top: 16,
    "top.a": 8,
    "top.a.old": 32,
    "top.a.new": 8,
    "top.b": 64,
    "top.b.old": 32,
    "top.b.new": 64,
    "top.late": 32,
    "top.ram": 16,
  });
});
test("a default for the width of registers that no register takes gives no message of its value", () => {
  const report = compile(
    "enum W {x = 8;}; addrmap top {reg {field {} f;} a; default regwidth = W::x;};",
  );
  expect(report).toMatchObject({ status: "valid", diagnostics: [] });
  assert(report.status === "valid");
  expect(report.map.find("top")).toMatchObject({ defaultRegWidth: 8 });
});
test("a default for the width of registers without a usable value gives no width", () => {
  const report = compile('addrmap top {reg {field {} f;} a; default regwidth = "wide";};');
  assert(report.status === "valid");
  const root = report.map.find("top");
  assert(root?.kind === "addrmap");
  expect(root.defaultRegWidth).toBeUndefined();
});
/** The enums that a field can name, as the text of each declaration. */
function enumsAt(text: string, path: string, previous = text) {
  const first = openSource(previous);
  assert(first.ok);
  first.value.analyze("default");
  const project = openSource(text, { previous: first.value });
  assert(project.ok);
  const analysis = project.value.analyze("default");
  assert(analysis.ok && analysis.value.status === "valid");
  const { map } = analysis.value,
    field = map.find(path);
  assert(field?.kind === "field");
  return map.enumsFor(field)?.map(({ definition, ...declared }) => {
    const { range } = declared.source;
    expect(text.slice(range.start, range.end)).toContain(definition.name);
    expect(analysis.value.enums).toContainEqual(declared);
    return text.slice(range.start, range.end);
  });
}
test("a map tells the enums that a field can name", () => {
  const text = `enum A {root=0;}; enum B {b=0;}; enum Hidden {h=0;};
    reg R {enum Own {o=0;}; field {enum In {i=0;};} f; field {} g; enum After {a=0;};};
    enum Late {l=0;};
    \`ifdef NONE
    enum Never {n=0;};
    \`endif
    addrmap top {
      enum A {top=0;}; struct Hidden {longint m;};
      R typed[2];
      reg {field {} f; field {} g;} inline;
      enum Next {n=0;}; inline.f->encode = Next; enum Last {n=0;};
    };`;
  const outer = ["enum A {root=0;};", "enum B {b=0;};", "enum Hidden {h=0;};"];
  const inTop = ["enum A {top=0;};", "enum B {b=0;};", "enum Late {l=0;};"];
  expect(enumsAt(text, "top.typed.f")).toEqual(["enum In {i=0;};", "enum Own {o=0;};", ...outer]);
  expect(enumsAt(text, "top.typed[1].g")).toEqual(["enum Own {o=0;};", ...outer]);
  expect(enumsAt(text, "top.inline.g")).toEqual(inTop);
  expect(enumsAt(text, "top.inline.f")).toEqual([
    "enum A {top=0;};",
    "enum Next {n=0;};",
    ...inTop.slice(1),
  ]);
  const renamed = text.replaceAll("enum B ", "enum C ");
  expect(enumsAt(renamed, "top.inline.g", text)).toEqual(
    inTop.map((line) => line.replace("enum B", "enum C")),
  );
});
test("the enums for a reset follow the effective assignment on each instance of a field type", () => {
  const report = compile(`enum Mode {root;}; enum Hidden {hidden;};
    field F {enum Early {early;}; reset=Mode::root; enum Mode {local;}; encode=Mode;};
    default reset=0;
    field G {encode=Mode; enum Tail {tail;};};
    reg R {
      enum Mode {init;}; struct Hidden {boolean s;};
      F a, b=Mode::init, c=0; G d;
      enum Here {here;}; c->reset=Here::here; enum Last {last;};
    };
    addrmap top {
      R first[2], second; enum Mode {top;}; second.c->reset=Mode::top; enum Late {late;};
    };`);
  assert(report.status === "valid");
  const { map } = report;
  function members(path: string, property?: "encode" | "reset") {
    const field = map.find("top." + path);
    assert(field?.kind === "field");
    return map
      .enumsFor(field, property)
      ?.flatMap(({ definition }) => definition.members.map((m) => m.name));
  }
  expect(members("first.a", "reset")).toEqual(["early", "root", "hidden"]);
  expect(members("first.b", "reset")).toEqual(["init"]);
  expect(members("first[1].c", "reset")).toEqual(["init", "here"]);
  expect(members("second.c", "reset")).toEqual(["top", "hidden"]);
  expect(members("first.d", "reset")).toEqual(["tail", "root", "hidden"]);
  expect(members("second.c", "encode")).toEqual(["early", "local", "hidden"]);
  expect(members("second.c")).toEqual(["early", "local", "hidden"]);
});
test("a reset initializer sees earlier declarations in the same macro expansion", () => {
  const report = compile(`\`define INIT enum Before {first;}; F f=Before::first; enum After {last;};
    field F {enum Inside {member;};};
    addrmap top {reg {\`INIT
    } ctrl;};`);
  assert(report.status === "valid");
  const field = report.map.find("top.ctrl.f");
  assert(field?.kind === "field");
  expect(report.map.enumsFor(field, "reset")).toMatchObject([
    { name: "Before", source: { generated: true } },
  ]);
});
test("a reset names its effective enum even when a new assignment would hide it", () => {
  const report = compile(`enum Mode {same=1;};
    default reset=Mode::same;
    field F {enum Mode {same=1;};};
    reg R {
      enum Mode {same=1;}; F a, b=bit'(Mode::same), c=Mode::same;
      field {enum Mode {same=1;}; reset=longint'(Mode::same);} d;
    };
    addrmap top {enum Mode {same=1;}; R r0[2]; r0.c->reset=Mode::same;};`);
  assert(report.status === "valid");
  const { map, enums } = report;
  for (const [name, index] of [
    ["a", 0],
    ["b", 2],
    ["c", 4],
    ["d", 3],
  ] as const) {
    const field = map.find("top.r0[1]." + name);
    assert(field?.kind === "field");
    const member = map.resetMember(field);
    const declared = enums[index];
    assert(declared);
    expect(member).toEqual({ type: "Mode", name: "same", definition: declared.nameRange });
    expect(Object.isFrozen(member) && Object.isFrozen(member?.definition)).toBe(true);
    const use = map.propertySource(field, "reset")?.range;
    assert(use);
    const ref = report.references.find(
      (r) => r.name === "Mode" && r.range.start >= use.start && r.range.end <= use.end,
    );
    expect(member?.definition).toEqual(ref?.definition);
    if (name === "a")
      expect(map.enumsFor(field, "reset")?.[0]?.nameRange).toEqual(enums[1]?.nameRange);
  }
});
test("a reset links only a direct member or a lossless bit or longint cast", () => {
  const report = compile(`enum E {big=128'h1_00000000_00000001; one=1;};
    addrmap top {reg {
      regwidth=256;
      field {} a[128]=bit'(E::big);
      field {} b[2]=longint'(E::big);
      field {} c[2]=1;
      field {} d[2]=E::one+0;
      field {} e[2]=2'(E::one);
      field {} f[2]=bit'(E::one+0);
      field {} g[2];
    } r0;};`);
  assert(report.status === "valid");
  const { map } = report;
  const fields = [...map.fields()];
  expect(fields.map((f) => f.reset)).toEqual([(1n << 64n) + 1n, 1n, 1n, 1n, 1n, 1n, undefined]);
  expect(fields.map((f) => map.resetMember(f)?.name)).toEqual([
    "big",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});
test.each([
  ["((\\reg::\\field))", true],
  ["bit'((\\reg::\\field))", true],
  ["((longint'(\\reg::\\field)))", true],
  ["longint unsigned'(\\reg::\\field)", true],
  ["longint unsigned'(\\reg::big)", false],
  ["`RESET", true],
  ["\\bit'(\\reg::\\field)", false],
  ["\\longint'(\\reg::\\field)", false],
  ["bit'((longint'(\\reg::\\field)))", false],
  ["((bit'((\\reg::\\field + 0))))", false],
] as const)(
  "the reset %s links to its enum member only for a direct, lossless use",
  (expression, linked) => {
    const report = compile(`\`define RESET ((bit'(((\\reg::\\field)))))
    enum \\reg { \\field=1; big=128'h1_00000000_00000001; };
    reg R #(longint \\bit=2, longint \\longint=2) { field {} f[2]=${expression}; };
    addrmap top { R r0; };`);
    assert(report.status === "valid");
    const field = report.map.find("top.r0.f"),
      [declared] = report.enums;
    assert(field?.kind === "field" && declared);
    expect(field.reset).toBe(1n);
    expect(report.map.resetMember(field)).toEqual(
      linked ? { type: "reg", name: "field", definition: declared.nameRange } : undefined,
    );
  },
);
test("a local enum keeps the value of the parameter of each instance", () => {
  const report = compile(`reg R #(longint N=0) {
      enum E {v=N;};
      field {reset=bit'(E::v);} f[4];
    };
    addrmap top {R #(.N(1)) a; R #(.N(3)) b; R #(.N(2)) c; c.f->reset=2;};`);
  assert(report.status === "valid");
  const { map } = report;
  const [reference] = report.references.filter((r) => r.name === "E");
  assert(reference);
  for (const [name, expected] of [
    ["a", 1n],
    ["b", 3n],
    ["c", 2n],
  ] as const) {
    const field = map.find("top." + name + ".f");
    assert(field?.kind === "field");
    expect(field.reset).toBe(expected);
    expect(map.enumsFor(field, "reset")?.[0]?.definition.members[0]?.value).toBe(
      name === "c" ? undefined : expected,
    );
    expect(map.resetMember(field)?.definition).toEqual(
      name === "c" ? undefined : reference.definition,
    );
  }
});
test.each(["}", "reg { field { };"])(
  "an incomplete address map ending in %s keeps its own enums before and after repair",
  (ending) => {
    const body = `enum Mode { outer=0; };
      addrmap top {
        enum Mode { inner=1; };
        reg { field { reset=bit'(Mode::inner); } f; } r0;
        enum Late { other=2; };`;
    const partial = openSource(body + ending);
    assert(partial.ok);
    const before = partial.value.analyze("default");
    assert(before.ok && before.value.status === "partial");
    const text = body + "};";
    const repaired = openSource(text, { previous: partial.value });
    assert(repaired.ok);
    const after = repaired.value.analyze("default"),
      fresh = compile(text);
    assert(after.ok && after.value.status === "valid" && fresh.status === "valid");
    const field = fresh.map.find("top.r0.f");
    assert(field?.kind === "field");
    const expected = fresh.map.enumsFor(field, "reset");
    expect(expected).toMatchObject([{ name: "Mode", nameRange: fresh.enums[1]?.nameRange }]);
    for (const { map } of [before.value, after.value]) {
      const f = map.find(field.path);
      assert(f?.kind === "field");
      expect(map.enumsFor(f, "reset")).toEqual(expected);
      expect(map.enumsFor(f)).toEqual(expected);
      expect(map.resetMember(f)).toEqual(fresh.map.resetMember(field));
      expect(map.find("top")?.enums).toEqual(fresh.map.find("top")?.enums);
    }
  },
);
test("enum choices and reset links move with declarations even on a reused field", () => {
  const text = (extra: string) => `addrmap top {
    reg {field {} f;} first;
    ${extra}
    enum Mode {on=1;};
    reg {field {reset=Mode::on;} f;} second;
  };`;
  const first = openSource(text(""));
  assert(first.ok);
  const before = first.value.analyze("default");
  assert(before.ok && before.value.status === "valid");
  const original = before.value.map;
  const field = original.find("top.second.f");
  assert(field?.kind === "field");
  const changed = text("enum Added {other=0;};");
  const update = openSource(changed, { previous: first.value });
  assert(update.ok);
  const next = update.value.analyze("default"),
    fresh = compile(changed);
  assert(next.ok && next.value.status === "valid" && fresh.status === "valid");
  const current = next.value.map,
    other = fresh.map.find(field.path);
  assert(other?.kind === "field");
  expect(current.find(field.path)).toBe(field);
  expect(current.resetMember(field)).toEqual(fresh.map.resetMember(other));
  expect(current.resetMember(field)?.definition).toEqual(fresh.enums[1]?.nameRange);
  expect(original.resetMember(field)?.definition).toEqual(before.value.enums[0]?.nameRange);
  for (const property of ["reset", "encode"] as const) {
    expect(current.enumsFor(field, property)).toEqual(fresh.map.enumsFor(other, property));
    expect(current.enumsFor(field, property)?.map((e) => e.name)).toEqual(["Added", "Mode"]);
    expect(original.enumsFor(field, property)?.map((e) => e.name)).toEqual(["Mode"]);
  }
});
test("the enums of a field do not depend on absent instances and on the names of others", () => {
  const text = `addrmap top {
    reg {field {} f;} First, Last; enum A {a;}; enum First {b;};
    reg {field {} own; ispresent = false;} gone; regfile {enum Inner {c;}; reg {field {} f;} r0;} x;
    enum Last {d;};
  };`;
  expect(enumsAt(text, "top.First.f")).toEqual([]);
  expect(enumsAt(text, "top.x.r0.f")).toEqual([
    "enum Inner {c;};",
    "enum A {a;};",
    "enum First {b;};",
  ]);
});
test("the enums of an analysis are those of the whole source", () => {
  const text = `// enum Comment {a;};
    \`define MADE(name) enum name {m;}
    enum E {a; b;}; reg R {field {enum \\Inner {i;};} f; enum E {c;};}; property text {type = string; component = field;};
    \`ifdef NONE
    enum Never {n;};
    \`endif
    regfile Unused {reg {field {text = "enum Quoted {q;};"; enum Deep {d;};} f;} a; struct S {boolean m;}; enum Last {l;};};
    \`MADE(Made);
    addrmap top {R a; enum Mine {m;}; reg {field {encode = Mine; reset = Mine::m;} f;} b;};
    enum After {z;};`;
  const names = ["E", "\\Inner", "E", "Deep", "Last", "Made", "Mine", "After"];
  for (const [source, status] of [
    [text, "valid"],
    [text.replace("reset =", "reset"), "partial"],
    [text.replace("addrmap top", "regfile F"), "failed"],
  ] as const) {
    const report = compile(source);
    expect(report.status).toBe(status);
    const { enums } = report;
    expect(enums.map(({ name }) => name)).toEqual(names.map((name) => name.replace("\\", "")));
    const written = enums.filter(({ source: { generated } }) => !generated);
    expect(enums.length - written.length).toBe(1);
    for (const { name, nameRange, source: place } of written) {
      expect(source.slice(nameRange.start, nameRange.end).replace("\\", "")).toBe(name);
      expect(source.slice(place.range.start, place.range.end)).toMatch(/^enum [^}]*\};$/);
    }
    if (report.status !== "valid") continue;
    const mine = enums.find(({ name }) => name === "Mine");
    assert(mine);
    const uses = report.references.filter(({ name }) => name === "Mine");
    expect(uses).toHaveLength(2);
    for (const { definition } of uses) expect(definition).toEqual(mine.nameRange);
  }
  expect(compile("addrmap top {reg {field {} f;} a;};").enums).toEqual([]);
});
test("a map without a source knows no enums for a field", () => {
  const report = compile("enum E {a;}; addrmap top {reg {field {} f=E::a;} a;};");
  assert(report.status === "valid");
  const { roots } = report.map,
    field = report.map.find("top.a.f");
  const copy = createMap({ complete: true, roots: structuredClone(roots) }),
    copied = copy.find("top.a.f");
  assert(field?.kind === "field" && copied?.kind === "field");
  expect(copy.resetMember(copied)).toBeUndefined();
  expect(report.map.resetMember(copied)).toBeUndefined();
  expect(report.map.resetMember(field)?.name).toBe("a");
  expect(copy.enumsFor(copied)).toBeUndefined();
  expect(report.map.enumsFor(copied)).toBeUndefined();
  expect(report.map.enumsFor(field)).toHaveLength(1);
});
test("a bridge places its views without an address of their own", () => {
  const view = "addrmap {reg {field {} f;} ctrl;}";
  const report = compile(`addrmap top {bridge; ${view} a; ${view} b @0;};`);
  assert(report.status === "valid");
  expect(placesOf(report.map.roots)).toMatchObject({ a: "", b: "@" });
});
test("an edit that gives an instance the address that it has changes only that fact", () => {
  const text = (at: string) => `addrmap top {reg {field {} f;} a; reg {field {} f;} b${at};};`;
  const first = openSource(text(""));
  assert(first.ok && first.value.analyze("default").ok);
  const next = openSource(text(" @4"), { previous: first.value });
  const after = next.ok && next.value.analyze("default");
  assert(after && after.ok && after.value.status === "valid");
  expect(placesOf(after.value.map.roots)).toMatchObject({ a: "", b: "@" });
});
