import { describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { open, type Analysis, type ProjectInput, type PropertyValue } from "../../src/index.js";
function analyze(text: string, extra: Partial<ProjectInput> = {}) {
  const p = open({
    files: [{ id: "main", text }],
    configurations: [{ id: "test", roots: ["main"] }],
    ...extra,
  });
  assert(p.ok);
  const r = p.value.analyze("test");
  assert(r.ok);
  return r.value;
}
function known(p: PropertyValue | undefined) {
  assert(p?.state === "known");
  return p.value;
}
function errors(report: Analysis) {
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
}
function rejects(text: string, code: string) {
  const codes = errors(analyze(text));
  expect(codes).not.toContain("syntax.parse");
  expect(codes).toContain(code);
}
function find(report: Analysis, name: string) {
  assert(report.status === "valid");
  const item = [...report.map.walk()].find((n) => n.name === name);
  assert(item);
  return item;
}
const basic = "addrmap top { reg { field {} data; } ctrl; };";

describe("independent SystemRDL conformance fixtures", () => {
  test("5.1.4 permits identical names in type, element, and property namespaces", () => {
    const report = analyze(
      'property item {type=string;component=reg;}; reg item { item="metadata"; field {} data; }; addrmap top { item item; };',
    );
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "item").properties.item)).toEqual({
      kind: "string",
      value: "metadata",
    });
  });
  test("5.1.4 rejects use of a component type before its declaration", () => {
    rejects(
      "addrmap top { later ctrl; reg later { field {} data; }; };",
      "name.before-declaration",
    );
  });
  test.each([
    ["a later type", "reg {A x;field A {};} c;", "outer"],
    ["an earlier type", "reg {field A {};A x;} c;", undefined],
    ["the anonymous component around it", "reg {A x;} A;", "outer"],
    ["the named component around it", "reg A {A x;};A c;", "outer"],
    ["a later anonymous component", "reg {A x;field {} A;} c;", "outer"],
  ])("5.1.4 a type name does not find %s before its declaration is complete", (_, body, desc) => {
    const report = analyze(`field A {desc="outer";};addrmap top {${body}};`);
    assert(report.status === "valid");
    expect(report.diagnostics).toEqual([]);
    const [field] = [...report.map.fields()].filter(({ name }) => name === "x");
    const known = field?.properties.desc;
    expect(known?.state === "known" ? known.value : undefined).toEqual(
      desc === undefined ? undefined : { kind: "string", value: desc },
    );
  });
  test("5.1.4 a reference finds an outer signal and not a later inner one", () => {
    const signal = "signal {activehigh;} s;";
    const source = (before: string, after: string) =>
      `addrmap top {${signal}reg {${before}field {resetsignal=s;} f;${after}} c;};`;
    const target = (text: string) => {
      const report = analyze(text);
      assert(report.status === "valid");
      const value = known(find(report, "f").properties.resetsignal);
      return value.kind === "reference" ? value.path.map(({ name }) => name).join(".") : undefined;
    };
    expect(target(source("", signal))).toBe("top.s");
    expect(target(source(signal, ""))).toBe("top.c.s");
  });
  test("5.1.1 the name of an anonymous component is a type if no type has that name", () => {
    const warned = (text: string) => {
      const report = analyze(text);
      assert(report.status === "valid");
      const fields = [...report.map.fields()].map(({ path }) => path);
      return [fields, report.diagnostics.map(({ code, message }) => `${code}: ${message}`)];
    };
    const anonymous = "reg {field {} own;} A;A b;";
    expect(warned(`addrmap top {${anonymous}};`)).toEqual([
      ["top.A.own", "top.b.own"],
      [
        "type.tool-dependent: systemrdl-compiler refuses 'A' as a type, because its component is anonymous.",
      ],
    ]);
    expect(warned(`reg A {field {} outer;};addrmap top {${anonymous}};`)).toEqual([
      ["top.A.own", "top.b.outer"],
      [
        "type.tool-dependent: 'A' is the declared type. A tool can also take the nearer anonymous component of this name (5.1.1).",
      ],
    ]);
    expect(warned("addrmap top {reg {field {} own;} a;reg A {field {} f;};A b;};")[1]).toEqual([]);
  });
  test("an enumerator is a number in a component without an instance too", () => {
    const report = analyze(
      "enum E {one=1;};property p {type=number;component=field;};field Unused {reset=E::one;p=E::one;};addrmap top {reg {field {} f;} c;};",
    );
    expect(report.status).toBe("valid");
    expect(report.diagnostics.map(({ code }) => code)).toEqual(["property.enum", "property.enum"]);
  });
  test("5.1.4 rejects a UDP assignment before its declaration", () => {
    rejects(
      "reg word { field { custom=1; } data; }; property custom {type=bit;component=field;}; addrmap top {word ctrl;};",
      "name.before-declaration",
    );
  });
  test("5.1.4 resolves shadowed types at their lexical declaration scope", () => {
    const report = analyze(
      "reg word {regwidth=32;field {} data;}; regfile block {reg word {regwidth=64;field {} data;}; word inner;}; addrmap top {word outer;block nested;};",
    );
    expect(errors(report)).toEqual([]);
    expect(find(report, "outer")).toMatchObject({ size: 4n });
    expect(find(report, "inner")).toMatchObject({ size: 8n });
  });
  test("accepted compilation-unit policy isolates root defaults between inputs", () => {
    const report = analyze("", {
      files: [
        { id: "first", text: "default regwidth=64; reg wide {field {} data;};" },
        {
          id: "second",
          text: "reg plain {field {} data;}; addrmap top {wide first;plain second;};",
        },
      ],
      configurations: [{ id: "test", roots: ["first", "second"] }],
    });
    expect(errors(report)).toEqual([]);
    expect(find(report, "first")).toMatchObject({ size: 8n });
    expect(find(report, "second")).toMatchObject({ size: 4n });
  });
  test("5.2.1 uses the instance identifier as the implied name", () => {
    const report = analyze(basic);
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "ctrl").properties.name)).toEqual({ kind: "string", value: "ctrl" });
  });
  test("5.2.2.1 allows disjoint donttest and dontcompare masks", () => {
    const report = analyze(
      "addrmap top { reg {field {donttest=8'h0f;dontcompare=8'hf0;} data[8];} ctrl;};",
    );
    expect(errors(report)).toEqual([]);
  });
  test("5.2.2.1 rejects a mask whose width differs from the field", () => {
    for (const mask of [
      "4'h1",
      "64'h1",
      "64'h1+1",
      "1+64'h1",
      "true?1:64'h1",
      "{2{32'h0}}",
      "64'(1)",
      "+64'h1",
      "bit'(64'h1)",
      "bit'(E::A)",
    ])
      rejects(
        `enum E {A=64'h1;};addrmap top {reg {field {donttest=${mask};} data[8];} ctrl;};`,
        "field.maskwidth",
      );
  });
  test("5.2.2.1 accepts a mask without a size if the field can hold it", () => {
    const report = (mask: string) =>
      analyze(`addrmap top {reg {field {donttest=${mask};} data[8];} ctrl;};`);
    expect(errors(report("255"))).toEqual([]);
    expect(errors(report("1<<64'h0"))).toEqual([]);
    expect(errors(report("256"))).toEqual(["field.maskwidth"]);
  });
  test("5.2.2.1 reads a number as a boolean outside a field", () => {
    const report = analyze("addrmap top {default donttest=1;reg {field {} data;} ctrl;};");
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "ctrl").properties.donttest)).toEqual({
      kind: "boolean",
      value: true,
    });
  });
  test("5.1.2.4 rejects stride on scalar instances", () => {
    rejects("addrmap top {reg {field {} data;} ctrl += 8;};", "array.stride");
  });
  test("5.1.2.4 rejects simultaneous fixed-address and alignment operators", () => {
    rejects("addrmap top {reg {field {} data;} ctrl @ 0 %= 8;};", "address.conflict");
  });
  test("6.3.1 allows empty default arrays in struct values", () => {
    const report = analyze(
      "struct metadata {longint unsigned values[];}; property info {type=metadata;component=field;}; addrmap top {reg {field {info=metadata'{};} data;} ctrl;};",
    );
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "data").properties.info)).toMatchObject({
      kind: "struct",
      structType: "metadata",
      fields: { values: { kind: "array", elements: [] } },
    });
  });
  test("6.3.2 rejects duplicate struct members", () => {
    rejects(
      'struct metadata {string label; string label;}; property info {type=metadata;component=field;}; addrmap top {reg {field {info=metadata\'{label:"x"};} data;} ctrl;};',
      "struct.duplicate",
    );
  });
  test("8 and 17.1 resolve global reset signal references", () => {
    const report = analyze(
      "signal {activelow;} rst; addrmap top {reg {field {reset=0;resetsignal=rst;} data;} ctrl;};",
    );
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "data").properties.resetsignal)).toEqual({
      kind: "reference",
      path: [{ name: "rst" }],
    });
  });
  test("9 property targets preserve hardware-reference identity", () => {
    const report = analyze(
      "addrmap top {reg {field {anded;} source[8];field {} sink;sink->next=source->anded;} ctrl;};",
    );
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "sink").properties.next)).toEqual({
      kind: "reference",
      path: [{ name: "top" }, { name: "ctrl" }, { name: "source" }],
      property: "anded",
    });
  });
  test("10.5 allows alias types with matching named fields and positions", () => {
    const report = analyze(
      "reg primary_type {field {} data[8];}; reg alias_type {field {sw=r;} data[8];}; addrmap top {primary_type primary;alias primary alias_type alternate_ctrl;};",
    );
    expect(errors(report)).toEqual([]);
    expect(find(report, "alternate_ctrl")).toMatchObject({ aliasTarget: "top.primary" });
  });
  test("10.5 rejects aliases whose fields have different names", () => {
    rejects(
      "reg primary_type {field {} data[8];}; reg alias_type {field {} other[8];}; addrmap top {primary_type primary;alias primary alias_type alternate_ctrl;};",
      "alias.fields",
    );
  });
  test("10.5 rejects aliases whose matching fields have different positions", () => {
    rejects(
      "reg primary_type {field {} data[7:0];}; reg alias_type {field {} data[15:8];}; addrmap top {primary_type primary;alias primary alias_type alternate_ctrl;};",
      "alias.fields",
    );
  });
  test("11.2 rejects memory instances without external storage", () => {
    rejects("addrmap top {mem {memwidth=32;mementries=4;} ram;};", "memory.external");
  });
  test("11.2 places virtual registers inside an external memory", () => {
    const report = analyze(
      "addrmap top {external mem {memwidth=32;mementries=4;reg {field {} data[32];} entry @ 8;} ram @ 0x100;};",
    );
    expect(errors(report)).toEqual([]);
    expect(find(report, "ram")).toMatchObject({ size: 16n });
    expect(find(report, "entry")).toMatchObject({ address: 0x108n });
  });
  test("11.2 a memory entry holds the next power of two bytes", () => {
    const report = analyze(
      "addrmap top {external mem {memwidth=24;mementries=4;reg {field {} data[24];} entry[4];} ram;};",
    );
    expect(errors(report)).toEqual([]);
    expect(find(report, "ram")).toMatchObject({ size: 16n });
  });
  test("11.2 rejects virtual fields extending beyond memory width", () => {
    rejects(
      "addrmap top {external mem {memwidth=24;mementries=4;reg {field {} data[32];} entry;} ram;};",
      "memory.fieldwidth",
    );
  });
  test("15.1 rejects signal as a UDP value type while allowing signal applicability", () => {
    rejects("property link {type=signal;component=field;};" + basic, "udp.type");
    const valid = analyze(
      'property label {type=string;component=signal;}; addrmap top {signal {label="reset";} rst;reg {field {} data;} ctrl;};',
    );
    expect(errors(valid)).toEqual([]);
  });
  test("15.1 rejects reserved enums as UDP declaration types", () => {
    rejects("property access {type=accesstype;component=field;};" + basic, "udp.type");
  });
  test("15.2 requires a named enumerator of the UDP's exact enum type", () => {
    rejects(
      "enum mode {idle=0;}; property p {type=mode;component=field;};addrmap top {reg {field {p=0;} data;} ctrl;};",
      "property.type",
    );
    rejects(
      "enum mode {idle=0;};enum other {idle=0;};property p {type=mode;component=field;};addrmap top {reg {field {p=other::idle;} data;} ctrl;};",
      "property.type",
    );
  });
  test("15.2 type-checks every element of UDP arrays", () => {
    rejects(
      'property labels {type=string[];component=field;};addrmap top {reg {field {labels=\'{"valid",7};} data;} ctrl;};',
      "property.type",
    );
  });
  test("6.3.2 allows assignment of a derived struct to a concrete base type", () => {
    const report = analyze(
      'struct base {string label;}; struct derived : base {boolean active;}; property info {type=base;component=field;}; addrmap top {reg {field {info=derived\'{label:"x",active:true};} data;} ctrl;};',
    );
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "data").properties.info)).toMatchObject({
      kind: "struct",
      structType: "derived",
      declaredType: "base",
      fields: { label: { kind: "string", value: "x" }, active: { kind: "boolean", value: true } },
    });
  });
  test("6.2.5 rejects duplicate enumerator values even when implicit", () => {
    rejects(
      "enum mode {first=1;second=0;third;}; property p {type=mode;component=field;};addrmap top {reg {field {p=mode::third;} data;} ctrl;};",
      "enum.duplicate-value",
    );
  });
  test("8.2 treats signals with neither sync nor async set as synchronous", () => {
    const report = analyze("addrmap top {signal {} ready;reg {field {} data;} ctrl;};");
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "ready").properties.sync)).toEqual({ kind: "boolean", value: true });
  });
  test("8.3 rejects an instance width differing from its predefined signalwidth", () => {
    rejects(
      "addrmap top {signal sig {signalwidth=8;};sig ready[4];reg {field {} data;} ctrl;};",
      "component.width",
    );
  });
  test("5.1.4 rejects duplicate dynamic assignments in one scope", () => {
    rejects(
      "addrmap top {reg {field {} data[8];} ctrl;ctrl.data->reset=1;ctrl.data->reset=2;};",
      "property.duplicate",
    );
  });
  const countProperty = "property count {type=longint unsigned;component=all;};";
  test.each([
    ["a property", "addrmap top #(longint unsigned P=3) {reg {count=P;field {} f;} a;};"],
    ["a named type", "addrmap top #(longint unsigned P=3) {reg T {count=P;field {} f;};T a;};"],
    [
      "a level between",
      "addrmap top #(longint unsigned P=3) {regfile {reg {count=P;field {} f;} a;} b;};",
    ],
    [
      "a default for a later level",
      "addrmap top #(longint unsigned P=3) {default count=P;reg {field {} f;} a;};",
    ],
    [
      "an inner default value",
      "addrmap top #(longint unsigned P=2) {reg T #(longint unsigned Q=P+1) {count=Q;field {} f;};T a;};",
    ],
    [
      "an inner parameter of the same name",
      "addrmap top #(longint unsigned P=9) {reg T #(longint unsigned P=3) {count=P;field {} f;};T a;};",
    ],
    [
      "the default of an inner parameter that comes before the one that hides it",
      "addrmap top #(longint unsigned P=3) {reg T #(longint unsigned Q=P,longint unsigned P=9) {count=Q;field {} f;};T a;};",
    ],
    [
      "an outer register of the same name",
      "addrmap top #(longint unsigned P=3) {regfile {reg {field {} f;} P;reg {count=P;field {} f;} a;} b;};",
    ],
    [
      "a statement before a field of the same name, and in the size of that field",
      "addrmap top #(longint unsigned P=3) {reg {count=P;field {} P[P];} a;};",
    ],
    [
      "a statement before a signal of the same name",
      "addrmap top #(longint unsigned P=3) {regfile {reg {count=P;field {} f;} a;signal {} P;} b;};",
    ],
    [
      "a member of a structure",
      "struct S {longint unsigned n;};addrmap top #(S P=S'{n:3}) {reg {count=P.n;field {} f;} a;};",
    ],
  ])("5.1.1.2 a nested definition reads an outer parameter in %s", (_, source) => {
    const report = analyze(countProperty + source);
    expect(errors(report)).toEqual([]);
    assert(report.status === "valid");
    const count = [...report.map.registers()].find(({ name }) => name === "a")?.properties.count;
    expect(known(count)).toMatchObject({ value: 3n });
  });
  test("5.1.1.2 each instance passes its own parameters to its nested definitions", () => {
    const report = analyze(
      "regfile T #(longint unsigned P=1) {reg {field {} f[P ? 8 : 4];} a[P+1];};" +
        "addrmap top {T one;T #(.P(0)) two;T #(.P(2)) three;};",
    );
    expect(errors(report)).toEqual([]);
    assert(report.status === "valid");
    const { map } = report;
    const sizes = ["one", "two", "three"].map((name) => {
      const field = map.find("top." + name + ".a.f");
      return [map.find("top." + name + ".a")?.dimensions, field?.kind === "field" && field.width];
    });
    expect(sizes).toEqual([
      [[2n], 8],
      [[1n], 4],
      [[3n], 8],
    ]);
  });
  test.each([
    ["without a value", "T a;", "parameter.value"],
    ["with a component as its value", "T #(.P(b)) a;", "parameter.reference"],
  ])("5.1.1.2 a parameter %s does not read the outer parameter it hides", (_, instance, code) => {
    const report = analyze(
      `${countProperty}addrmap top #(longint unsigned P=2) {reg {field {} f;} b;reg T #(longint unsigned P) {count=P;field {} f;};${instance}};`,
    );
    expect(errors(report)).toContain(code);
    assert(report.status === "partial");
    expect(report.map.find("top.a")?.properties.count?.state).toBe("unavailable");
  });
  test("5.1.1.2 a definition does not see the parameters around its instance", () => {
    rejects(
      "reg T {regwidth=P;field {} f;};addrmap top #(longint P=32) {T a;};",
      "expression.name",
    );
  });
  test("5.1.1.2 a signal hides an outer parameter of the same name", () => {
    const report = analyze(
      "addrmap top #(longint P=1) {reg {signal {} P;field {reset=P;} f;} ctrl;};",
    );
    expect(known(find(report, "f").properties.reset)).toMatchObject({ kind: "reference" });
  });
  test("5.1.1.2 a reference to an outer parameter leads to the nearest declaration", () => {
    const source =
      "addrmap top #(longint P=8) {reg A {regwidth=P;field {} f;};reg B #(longint P=16) {regwidth=P;field {} f;};A a;B b;};";
    const report = analyze(source);
    assert(report.status === "valid");
    const definitions = report.references
      .filter(({ name }) => name === "P")
      .map(({ definition }) => definition.start);
    expect(definitions).toEqual([source.indexOf("P=8"), source.indexOf("P=16")]);
  });
  test("5.1.2.3 places a register without an address after the previous register", () => {
    const report = analyze(
      "reg T {field {} f;};addrmap top {T a @0x20;T b[2] @0;T c;T d @0x40;T e;T g %=0x20;};",
    );
    assert(report.status === "valid");
    const registers = [...report.map.registers()];
    const addresses = registers.map(({ name, address }) => name + " " + address);
    expect(addresses).toEqual(["a 32", "b 0", "c 8", "d 64", "e 68", "g 96"]);
    expect(find(report, "top")).toMatchObject({ size: 100n });
  });
  test("5.1.2.3 a component ends at its highest child, wherever that child is declared", () => {
    const report = analyze(
      "reg T {field {} f;};addrmap top {regfile {T a @0x20;T b @0;} low;T next;};",
    );
    expect(find(report, "low")).toMatchObject({ size: 0x24n });
    expect(find(report, "next")).toMatchObject({ address: 0x24n });
  });
  test("5.1.2.2.1 rejects an address that is not a multiple of the alignment", () => {
    const design = (address: number) =>
      `addrmap top {alignment=8;regfile {reg {field {} f;} ctrl @${address};} block;};`;
    rejects(design(4), "address.alignment");
    rejects(
      "addrmap top {alignment=8;reg {field {} f;} a @0;reg {field {} f;} b @12;};",
      "address.alignment",
    );
    expect(errors(analyze(design(8)))).toEqual([]);
  });
  test("10.7.1 a register can differ from its map in bit order, but not in itself", () => {
    const register = (ranges: string) => analyze(`addrmap top {lsb0;reg {${ranges}} ctrl;};`);
    const report = register("field {} a[8:11];field {} b[4];");
    assert(report.status === "valid");
    expect(find(report, "b")).toMatchObject({ lsb: 7, msb: 4 });
    expect(report.diagnostics).toMatchObject([{ code: "field.bit-order", severity: "warning" }]);
    expect(errors(register("field {} a[0:3];field {} b[7:4];"))).toEqual(["field.bit-order"]);
  });
  test("warns once for each cause of a difference from systemrdl-compiler", () => {
    const warnings = (body: string) => {
      const report = analyze(`reg T {field {} f;};addrmap top {${body}};`);
      expect(report.status).toBe("valid");
      return report.diagnostics.map(({ code, severity, message }) => [code, severity, message]);
    };
    const place = (code: string, what: string, own: string, other: string, more = "") => [
      code + ".tool-dependent",
      "warning",
      `The ${what} is ${own}, but systemrdl-compiler gives ${other}.${more}`,
    ];
    expect(warnings("T a[2] += 16;T b;T c @0x40;T d;")).toEqual([
      place("address", "offset of 'b'", "0x14", "0x20"),
    ]);
    expect(warnings("T a[2] += 16;T b;T c;T d;T e[2] += 8;T f;T g;")).toEqual([
      place("address", "offset of 'b'", "0x14", "0x20", " 3 later components shift with it."),
      place("address", "offset of 'f'", "0x2c", "0x3c", " 1 later component shifts with it."),
    ]);
    expect(warnings("T a[2] += 16;T b @0x14;")).toEqual([
      [
        "address.tool-dependent",
        "warning",
        "systemrdl-compiler refuses 'b' at 0x14, because it ends 'a' at 0x20.",
      ],
    ]);
    const refuses = (code: string, what: string) => [
      code + ".tool-dependent",
      "warning",
      "systemrdl-compiler refuses " + what,
    ];
    const dimensions = refuses("alias", "'b', because the array 'a' has other dimensions.");
    expect(warnings("T a[2];alias a T b;")).toEqual([dimensions]);
    expect(warnings("T a[2] += 16;alias a T b @0x18;")).toEqual([
      refuses("address", "'b' at 0x18, because it ends 'a' at 0x20."),
      dimensions,
    ]);
    expect(warnings("T a;alias a T b @0;")).toEqual([
      refuses("address", "'b' at 0x0, because it ends 'a' at 0x4."),
    ]);
    expect(warnings("T a;alias a T b[2];")).toEqual([]);
    expect(warnings("external mem {mementries=5;T a[2] += 16;} m;")).toEqual([
      refuses("address", "'m', because its registers end at 0x20, after its end."),
    ]);
    expect(warnings("external mem {mementries=8;T a[2] += 16;} m;")).toEqual([]);
    const both = analyze("addrmap top {reg {field {} f;} a[2] += 16;reg {field {} f;} b @0x10;};");
    expect(both.diagnostics.map(({ code }) => code)).toEqual(["address.overlap"]);
    const absent = "reg {ispresent=false;field {} f;} x;";
    expect(warnings(`T a[2] += 16;T b;${absent}T c;`)).toEqual([
      place("address", "offset of 'b'", "0x14", "0x20", " 1 later component shifts with it."),
    ]);
    expect(warnings("T a[2] += 16;T b %= 32;")).toEqual([]);
    expect(warnings("regfile {T a @0x20;T b @0;} block;T c;")).toEqual([]);
    expect(warnings("regfile {T a[2] += 16;} block[2];")).toEqual([
      place("address", "stride of 'block'", "0x14", "0x20"),
    ]);
    const wide = "reg {regwidth=64;field {sw=r;} f;} wide @0;reg {field {sw=w;hw=r;} f;} low @0;";
    expect(warnings(`regfile {${wide}} block;T b;`)).toEqual([
      place("address", "offset of 'b'", "0x8", "0x4"),
    ]);
    expect(warnings("reg {field {} a[0:3];} x;T y;regfile {T z[2];} block;")).toEqual([
      place("field", "position of 'f'", "[31:31]", "[0:0]", " 1 later field shifts with it."),
    ]);
    expect(warnings("reg {field {} a[0:3];} x;reg {field {} b[3:3];field {} c;} y;")).toEqual([
      place("field", "position of 'c'", "[2:2]", "[4:4]"),
    ]);
    const first = "reg {field {} a[0:3];} x;";
    expect(warnings(`${first}reg {field {ispresent=false;} b;field {} c;} y;`)).toEqual([
      place("field", "position of 'c'", "[30:30]", "[1:1]"),
    ]);
    expect(warnings(`lsb0=false;${first}T y;`)).toEqual([]);
  });
  test("gives each instance that systemrdl-compiler puts at another place", () => {
    const places = (text: string) => {
      const report = analyze(`reg T {field {} f;};${text}`);
      assert(report.status === "valid");
      const data = report.diagnostics.map((d) => d.toolDifference);
      return [
        data,
        report.toolPlaces.map(({ instance, ...place }) => {
          expect(report.map.find(instance.path)).toBe(instance);
          return [instance.path, place];
        }),
      ];
    };
    expect(places("addrmap top {T a[2];T b;};")).toEqual([[], []]);
    expect(
      places("regfile B {T a[2] += 16;T b;};addrmap top {B x[2];B y @0x80;B z @0x100;T a;};"),
    ).toEqual([
      [
        { path: "top.x.b", what: "offset", own: 0x14n, other: 0x20n },
        { path: "top.x", what: "stride", own: 0x18n, other: 0x24n },
        { path: "top.a", what: "offset", own: 0x118n, other: 0x124n },
      ],
      [
        ["top.x", { address: 0n, stride: 0x24n }],
        ["top.x.a", { address: 0n, stride: 0x10n }],
        ["top.x.b", { address: 0x20n }],
        ["top.y.b", { address: 0xa0n }],
        ["top.z.b", { address: 0x120n }],
        ["top.a", { address: 0x124n }],
      ],
    ]);
    expect(places("addrmap top {T a[2] += 16;T b @0x14;};")).toEqual([
      [{ path: "top.b", what: "offset", own: 0x14n }],
      [],
    ]);
    expect(
      places("addrmap top {regfile {regfile {T c;} n;T a[2] @0x10 += 16;} x[2];};")[1],
    ).toEqual([
      ["top.x", { address: 0n, stride: 0x30n }],
      ["top.x.n", { address: 0n }],
      ["top.x.n.c", { address: 0n }],
      ["top.x.a", { address: 0x10n, stride: 0x10n }],
    ]);
    const spread = "regfile B {T a[2] += 16;};addrmap top";
    expect(places(`${spread} {B q[2] += 0x14;};`)).toEqual([
      [{ path: "top.q", what: "stride", own: 0x14n }],
      [],
    ]);
    expect(places(`${spread} {B q[2] += 0x20;};`)).toEqual([[], []]);
    expect(places("addrmap top {reg {field {} a[0:3];} x;regfile {T y[2];} z;};")).toEqual([
      [
        {
          path: "top.z.y.f",
          what: "position",
          own: { lsb: 31, msb: 31 },
          other: { lsb: 0, msb: 0 },
        },
      ],
      [["top.z.y.f", { lsb: 0, msb: 0 }]],
    ]);
  });
  test("13.4 a nested address map has its own bit order", () => {
    const report = analyze("reg T {field {} f;};addrmap top {msb0;T a;addrmap {T b;} inner;};");
    assert(report.status === "valid");
    const positions = [...report.map.fields()].map(({ path, lsb }) => path + " " + lsb);
    expect(positions).toEqual(["top.a.f 31", "top.inner.b.f 0"]);
  });
  test("5.1.3.1 accepts a default and an assignment of one property in one scope", () => {
    const report = analyze('addrmap top {default desc="a"; desc="b"; reg {field {} f;} ctrl;};');
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "ctrl").properties.desc)).toMatchObject({ value: "a" });
    expect(known(find(report, "top").properties.desc)).toMatchObject({ value: "b" });
  });
  test("15.1 validates reference element kinds in struct-valued UDPs", () => {
    rejects(
      "struct metadata {field target;};property info {type=metadata;component=field;};addrmap top {reg {field {} data;} ctrl;ctrl.data->info=metadata'{target:ctrl};};",
      "reference.type",
    );
  });
  test("15.1 supports arrays of typed component references", () => {
    const report = analyze(
      "property peers {type=field[];component=reg;};addrmap top {reg {field {} first;field {} second;} ctrl;ctrl->peers='{ctrl.first,ctrl.second};};",
    );
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "ctrl").properties.peers)).toMatchObject({
      kind: "array",
      elements: [
        { kind: "reference", path: [{ name: "top" }, { name: "ctrl" }, { name: "first" }] },
        { kind: "reference", path: [{ name: "top" }, { name: "ctrl" }, { name: "second" }] },
      ],
    });
  });
  test("8.3.2 supports reset values supplied by matching-width signals", () => {
    const report = analyze(
      "addrmap top {reg {field {} data[8]=0;} ctrl;signal {signalwidth=8;} reset_value[8];ctrl.data->reset=reset_value;};",
    );
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "data").properties.reset)).toEqual({
      kind: "reference",
      path: [{ name: "top" }, { name: "reset_value" }],
    });
  });
  test("deferred runtime-dependent references make coverage incomplete", () => {
    const report = analyze(
      "addrmap top {signal {} select;reg {field {} left;field {} right;field {} target;} ctrl;ctrl.target->next=select ? ctrl.left : ctrl.right;};",
    );
    expect(report.status).toBe("partial");
    expect(report.diagnostics.some((entry) => entry.code === "unsupported.runtime-reference")).toBe(
      true,
    );
  });
  test("6.2.6 rejects references to out-of-bounds instance-array elements", () => {
    rejects(
      "property target {type=field;component=addrmap;};addrmap top {reg {field {} data;} bank[2];target=bank[9].data;};",
      "reference.index",
    );
  });
  test("6.2.5 keeps shadowed enum types distinct even when member names and values match", () => {
    rejects(
      "enum mode {idle=0;};property value {type=mode;component=field;};addrmap top {enum mode {idle=0;};reg {field {value=mode::idle;} data;} ctrl;};",
      "property.type",
    );
  });
  test("Annex B.14 accepts implicit unsigned longint parameter types", () => {
    const report = analyze(
      "reg word #(longint WIDTH=32) {regwidth=WIDTH;field {} data;};addrmap top{word ctrl;};",
    );
    expect(errors(report)).toEqual([]);
    expect(find(report, "ctrl")).toMatchObject({ size: 4n });
  });
  test("5.1.4 rejects dynamic references to elements declared later", () => {
    rejects(
      "addrmap top{reg{field{}first;first->next=later;field{}later;}ctrl;};",
      "name.before-declaration",
    );
  });
  test("unused component definitions still validate literal property types", () => {
    rejects(
      'reg unused {field {reset="bad";} data;};addrmap top {reg {field {} data;} ctrl;};',
      "property.type",
    );
  });
  test("7.1 follows SystemVerilog left associativity for exponentiation", () => {
    const report = analyze("addrmap top {reg {field {reset=2 ** 3 ** 2;} data[16];} ctrl;};");
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "data").properties.reset)).toMatchObject({
      kind: "integer",
      value: 64n,
    });
  });
  test("10.5.1 rejects differing reset properties on corresponding alias fields", () => {
    rejects(
      "reg primary_type{field{reset=0;}data;};reg alias_type{field{reset=1;}data;};addrmap top{primary_type primary;alias primary alias_type mirror;};",
      "alias.property",
    );
  });
  test("10.5.1 requires explicitly chosen alias storage to match its primary", () => {
    rejects(
      "reg word{field{}data;};addrmap top{external word primary;internal alias primary word mirror;};",
      "alias.storage",
    );
  });
  test("11.2 rejects overlapping virtual registers", () => {
    rejects(
      "addrmap top{external mem{memwidth=32;mementries=4;reg{field{}data[32];}first@0;reg{field{}data[32];}second@0;}ram;};",
      "memory.overlap",
    );
  });
  test("11.2(j) forbids complementary access from sharing virtual addresses", () => {
    rejects(
      "addrmap top {external mem {memwidth=32;mementries=4;reg {field {sw=r;} data;} first @0;reg {field {sw=w;} data;} second @0;} ram;};",
      "memory.overlap",
    );
  });
  test("11.2 inherits memory software access for virtual fields without an override", () => {
    const report = analyze(
      "addrmap top{external mem{memwidth=32;mementries=1;sw=r;reg{field{}data[32];}entry;}ram;};",
    );
    expect(errors(report)).toEqual([]);
    expect(known(find(report, "data").properties.sw)).toMatchObject({
      kind: "enum",
      enumName: "accesstype",
      memberName: "r",
    });
  });
});

test("reference index distinguishes enum types from identically named members", () => {
  const text =
    "enum mode {mode=0;}; property p {type=mode;component=field;}; addrmap top {reg {field {p=mode::mode;} data;} ctrl;};";
  const report = analyze(text);
  expect(errors(report)).toEqual([]);
  assert(report.status === "valid");
  const typeStart = text.indexOf("mode");
  const memberStart = text.indexOf("mode=0");
  const useStart = text.indexOf("mode::mode");
  const typeReferences = report.references.filter((ref) => ref.definition.start === typeStart);
  expect(typeReferences.some((ref) => ref.range.start === useStart)).toBe(true);
  expect(typeReferences.some((ref) => ref.range.start === useStart + 6)).toBe(false);
  expect(
    report.references.some(
      (ref) => ref.definition.start === memberStart && ref.range.start === useStart + 6,
    ),
  ).toBe(true);
});

test("reference index includes members selected through an instance array", () => {
  const text =
    "property refs {type=ref;component=reg;}; addrmap top {reg {field {} data;} ctrl[2]; reg {field {} value;} output; output->refs=ctrl[0].data;};";
  const report = analyze(text);
  expect(errors(report)).toEqual([]);
  assert(report.status === "valid");
  const declaration = text.indexOf("data;");
  const use = text.indexOf(".data") + 1;
  expect(
    report.references.some(
      (ref) =>
        ref.definition.start === declaration &&
        ref.range.start === use &&
        ref.range.end === use + 4,
    ),
  ).toBe(true);
});

test("reference indexing never treats comment text as an identifier use", () => {
  const text =
    "enum mode {idle=0;}; property p {type=mode;component=field;}; addrmap top {reg {field {p=/*mode*/ mode::idle;} data;} ctrl;};";
  const report = analyze(text);
  expect(errors(report)).toEqual([]);
  assert(report.status === "valid");
  const comment = text.indexOf("/*mode*/");
  expect(
    report.references.some((ref) => ref.range.start >= comment && ref.range.end <= comment + 8),
  ).toBe(false);
});

test("10.1(h) permits only complementary register access at a shared address", () => {
  const read = "reg {field {sw=r;} data;} rd @0;";
  const pair = (body: string) => "addrmap top {" + read + body + "};";
  const report = analyze(pair("reg {field {sw=w;} a;field {sw=w1;} b;} writer @0;"));
  assert(report.status === "valid", Bun.inspect(report.diagnostics));
  expect(report.map.at(0n).map((hit) => hit.instance.name)).toEqual(["top", "rd", "writer"]);
  for (const body of [
    "reg {field {sw=rw;} data;} ctrl @0;",
    "reg {field {sw=w;} a;field {sw=r;} b;} mixed @0;",
    "reg {} empty @0;",
    "regfile {reg {field {sw=w;} data;} writer;} block @0;",
  ])
    rejects(pair(body), "address.overlap");
});

test("10.1(h) ignores an absent writable field when checking read-only register access", () => {
  const design = (present: boolean) => `addrmap top {
    reg { field {sw=r;} data; field {sw=w; ispresent=${present};} extra; } rd @0;
    reg { field {sw=w;} data; } writer @0;
  };`;
  const report = analyze(design(false));
  assert(report.status === "valid", Bun.inspect(report.diagnostics));
  expect(report.map.at(0n).map((hit) => hit.instance.name)).toEqual(["top", "rd", "writer"]);
  rejects(design(true), "address.overlap");
});

test("15.2.1(c) binds a bare boolean UDP without a default or a value", () => {
  const report = analyze(
    "property flag_p {type=boolean;component=field;};addrmap top {reg {field {flag_p;} data;} ctrl;};",
  );
  expect(find(report, "data").properties.flag_p).toEqual({ state: "unset" });
});

test("an absent top explains why analysis failed", () => {
  const report = analyze("addrmap top {ispresent=false;reg {field {} data;} ctrl;};");
  expect(report.status).toBe("failed");
  expect(errors(report)).toEqual(["top.absent"]);
});

test.each(["field", "register", "addrmap", "sibling", "signal"])(
  "5.1.4 resolves enum types and members beside a same-named %s",
  (collision) => {
    const top = collision === "addrmap" ? "state" : "top";
    const reg = collision === "register" ? "state" : "ctrl";
    const field = collision === "field" ? "state" : "data";
    const signal = collision === "signal" ? "signal {} state;" : "";
    const sibling = collision === "sibling" ? "field {} state[2:2];" : "";
    const enumeration = "enum state {idle=0;busy=1;};";
    const body = `${signal} reg {${sibling} field {encode=state; reset=2'(state::busy);} ${field}[1:0];} ${reg};`;
    const text =
      collision === "addrmap" || collision === "register"
        ? `addrmap ${top} {${enumeration} ${body}};`
        : `${enumeration} addrmap top {${body}};`;
    const report = analyze(text);
    assert(report.status === "valid", Bun.inspect(report.diagnostics));
    const data = report.map.find([top, reg, field].join("."));
    expect(data).toMatchObject({
      reset: 1n,
      properties: { encode: { state: "known", value: { kind: "enumType", name: "state" } } },
    });
    const uses = report.references.filter(
      (r) => r.definition.start === text.indexOf("state {idle"),
    );
    expect(uses.map((r) => r.range.start)).toEqual([
      text.indexOf("state; reset"),
      text.indexOf("state::"),
    ]);
  },
);

test.each([
  ["top.state.data", "reg { field { p = state::busy; } data; } state;"],
  ["top.ctrl.state", "reg { field { p = state::busy; } state; } ctrl;"],
  ["top.ctrl.data", "reg { field {} state; field { p = state::busy; } data; } ctrl;"],
])("5.1.4 resolves an enum UDP on %s beside a same-named instance", (path, body) => {
  const report = analyze(`enum state {idle=0;busy=1;};
    property p {type=state;component=field;};
    addrmap top { ${body} };`);
  assert(report.status === "valid", Bun.inspect(report.diagnostics));
  expect(known(report.map.find(path)?.properties.p)).toMatchObject({
    kind: "enum",
    enumName: "state",
    memberName: "busy",
    value: 1n,
  });
});

test("5.1.4 resolves a struct UDP beside a same-named register", () => {
  const report = analyze(`struct info {string label;};
    property p {type=info;component=field;};
    addrmap top { reg { field { p = info'{ label: "x" }; } data; } info; };`);
  expect(errors(report)).toEqual([]);
  expect(known(find(report, "data").properties.p)).toMatchObject({
    kind: "struct",
    structType: "info",
    fields: { label: { kind: "string", value: "x" } },
  });
});

test("5.1.4 resolves an enum parameter override inside a same-named regfile", () => {
  const report = analyze(`enum state {idle=0;busy=1;};
    reg Word #(state MODE=state::idle) {field {} data;};
    addrmap top { regfile { Word #(.MODE(state::busy)) ctrl; } state; };`);
  expect(errors(report)).toEqual([]);
  expect(find(report, "ctrl").parameters.MODE).toMatchObject({
    kind: "enum",
    enumName: "state",
    memberName: "busy",
    value: 1n,
  });
});
test.each([
  ["an address", "Q a @(100000'd1 << 99999);Q b;", "layout.range"],
  ["a stride", "Q a[2] += (100000'd1 << 99999);", "layout.range"],
  ["a dimension", "Q a[100000'd1 << 99999];", "layout.range"],
  ["an array", `Q a${"[2]".repeat(1_000)};`, "address.range"],
  ["the end of a component", "Q a @0xffff_ffff_ffff_fff0;Q b[8];", "address.range"],
  [
    "the end of an absent component",
    "reg {ispresent=false;field {} f;} a[2] @0xffff_ffff_ffff_fffc;Q b;",
    "address.range",
  ],
  [
    "a memory",
    "external mem {memwidth=0x10_0000_0000_0000;mementries=0x1_0000;} a;",
    "address.range",
  ],
])("reports %s that needs more than 64 bits, with a short message", (_, body, code) => {
  const { diagnostics } = analyze(`reg Q {field {} f;};addrmap top {${body}};`);
  expect(diagnostics.map((d) => d.code)).toEqual([code]);
  expect(diagnostics[0]?.message.length).toBeLessThan(100);
});
test.each(["Q a @0xffff_ffff_ffff_fffc;", "external mem {memwidth=64;mementries=1 << 61;} a;"])(
  "accepts a component that ends at the last 64-bit address: %s",
  (body) => {
    const report = analyze(`reg Q {field {} f;};addrmap top {${body}};`);
    expect(errors(report)).toEqual([]);
    expect(find(report, "top")).toMatchObject({ size: 1n << 64n });
  },
);
test("a tool difference above 64 bits has a short message", () => {
  const report = analyze(
    "reg Q {field {} f;};addrmap top {regfile {Q a[1] += (1 << 63);} x[1 << 50];Q b;};",
  );
  expect(report.diagnostics.map(({ message }) => message)).toContain(
    "The offset of 'b' is 0x10000000000000, but systemrdl-compiler gives more than 64 bits.",
  );
});
