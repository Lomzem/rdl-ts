import { expect, test } from "bun:test";
import { heapStats } from "bun:jsc";
import assert from "node:assert/strict";
import { open, type ProjectInput, type PropertyValue } from "../../src/index.js";
function analyze(text: string, extra: Partial<ProjectInput> = {}) {
  const p = open({
    files: [{ id: "main.rdl", text }],
    configurations: [{ id: "test", roots: ["main.rdl"] }],
    ...extra,
  });
  assert(p.ok);
  const r = p.value.analyze("test");
  assert(r.ok);
  return r.value;
}
const unset: PropertyValue = { state: "unset" };
function known(p: PropertyValue | undefined) {
  assert(p?.state === "known");
  return p.value;
}
import { builtinProperties, isDynamicallyAssignable } from "../../src/elaborate/index.js";
function valid(text: string, extra?: Partial<ProjectInput>) {
  const r = analyze(text, extra);
  assert(r.status === "valid", JSON.stringify(r.diagnostics));
  return r;
}
function errors(text: string) {
  return analyze(text).diagnostics.filter((d) => d.severity === "error");
}
test("each component kind lists exactly its builtin properties, with their builtin values", () => {
  const { map } = valid(
    "signal {} s; addrmap top { regfile { reg { field {} f; } r0; } file; external mem { reg { field {} f; } r0; } block; };",
  );
  for (const path of ["s", "top", "top.file", "top.file.r0", "top.block", "top.file.r0.f"]) {
    const instance = map.find(path);
    assert(instance);
    const { name, properties } = instance;
    const rules = Object.entries(builtinProperties).filter(([, rule]) =>
      rule.components.includes(instance.kind),
    );
    expect(Object.keys(properties)).toEqual(rules.map(([key]) => key));
    expect(properties.name).toMatchObject({ origin: "builtin", value: { value: name } });
    for (const [key, { default: value }] of rules) {
      const actual = properties[key];
      if (actual?.state === "known" && (actual.origin !== "builtin" || key === "name")) continue;
      expect(actual).toEqual(value ? { state: "known", origin: "builtin", value } : unset);
    }
    expect("constructor" in properties || "toString" in properties).toBe(false);
  }
});
test("parameters specialize shared declarations and exact addresses", () => {
  const report = valid(
    "reg word #(longint unsigned WIDTH=32) { regwidth=WIDTH; field {} bits[8]; }; addrmap top { word #(.WIDTH(64)) first @0x1000000000000000; word second; };",
  );
  expect(report.diagnostics).toEqual([]);
  const [first, second] = report.map.roots[0]?.children ?? [];
  assert(first?.kind === "reg" && second?.kind === "reg");
  expect(first.size).toBe(8n);
  expect(second.size).toBe(4n);
  expect(first.address).toBe(0x1000000000000000n);
  expect(second.address).toBe(0x1000000000000008n);
});
test("UDP defaults require binding and assignments enforce type", () => {
  const report = valid(
    'property label {type=string;component=field;default="initial";}; addrmap top {reg {field {label;} bound; field {} plain;} ctrl;};',
  );
  expect(report.diagnostics).toEqual([]);
  const [bound, plain] = report.map.find("top.ctrl")?.children ?? [];
  assert(bound && plain);
  expect(bound.properties.label).toMatchObject({
    state: "known",
    value: { kind: "string", value: "initial" },
    origin: "default",
  });
  expect(plain.properties.label).toBeUndefined();
  expect(
    errors(
      "property label {type=string;component=field;}; addrmap top {reg {field {label=12;} f;} ctrl;};",
    ).some((d) => d.code === "property.type"),
  ).toBe(true);
});
test("UDP applicability width constraints and external duplicates", () => {
  expect(
    errors(
      "property p {type=bit;component=field;constraint=componentwidth;}; addrmap top {reg {field {p=8'hff;} f[4];} ctrl;};",
    ).some((d) => d.code === "udp.componentwidth"),
  ).toBe(true);
  expect(
    errors(
      "property p {type=boolean;component=field;}; addrmap top {p=true; reg {field {} f;} ctrl;};",
    ).some((d) => d.code === "property.component"),
  ).toBe(true);
  const report = analyze(
    "property p {type=boolean;component=field;}; addrmap top {reg {field {} f;} ctrl;};",
    {
      externalProperties: [{ name: "p", type: "boolean", components: ["field"], origin: "caller" }],
    },
  );
  expect(report.diagnostics.some((d) => d.code === "udp.duplicate")).toBe(true);
});
test("a default applies only to the declarations after it", () => {
  const report = valid(
    'addrmap top { default desc="first"; reg A {field {} f;}; default name="second"; reg B {field {} f;}; A a; B b; };',
  );
  for (const [path, name] of [
    ["top.a", "a"],
    ["top.b", "second"],
  ] as const) {
    const properties = report.map.find(path)?.properties;
    expect(known(properties?.desc)).toMatchObject({ value: "first" });
    expect(known(properties?.name)).toMatchObject({ value: name });
  }
});
test.each(["reset=9; we=true; wel=true;", "wel=true; we=true; reset=9;"])(
  "the order of the assignments %s does not change the order of the errors",
  (assignments) => {
    const report = analyze("addrmap top { reg { field { " + assignments + " } f; } a; };");
    expect(report.diagnostics.map((d) => d.code)).toEqual(["property.exclusive", "field.reset"]);
  },
);
test("dynamic assignments override lexical defaults and source assignments", () => {
  const report = valid(
    "default reset=1; reg word { field {reset=2;} f[8]; }; addrmap top { word first; first.f->reset=3; word second; };",
  );
  expect(report.diagnostics).toEqual([]);
  expect(known(report.map.find("top.first.f")?.properties.reset)).toEqual({
    kind: "integer",
    value: 3n,
    width: 64,
  });
  expect(known(report.map.find("top.second.f")?.properties.reset)).toEqual({
    kind: "integer",
    value: 2n,
    width: 64,
  });
  expect(isDynamicallyAssignable("regwidth", "reg")).toBe(false);
  expect(isDynamicallyAssignable("reset", "field")).toBe(true);
});
test("arrays remain compact and contribute stride to allocation", () => {
  const report = valid(
    "addrmap top { reg {field {} f;} words[1000000] += 8; reg {field {} f;} tail; };",
  );
  expect(report.map.roots[0]?.children).toHaveLength(2);
  expect(report.map.find("top.words")?.dimensions).toEqual([1000000n]);
  expect(report.map.find("top.tail")).toMatchObject({ address: 7999996n });
});
test("invalid resets layout and static dynamic assignments are errors", () => {
  const codes = errors(
    "addrmap top { reg {regwidth=24; field {reset=8'hff;} f[4];} ctrl;ctrl->regwidth=64;};",
  ).map((d) => d.code);
  for (const code of ["register.width", "field.reset", "property.dynamic"])
    expect(codes).toContain(code);
});
test("enums structs and array UDP values retain their types", () => {
  const report = valid(
    "enum mode {idle=0;active=3;}; struct metadata {string label; boolean enabled;}; property m {type=mode;component=field;}; property info {type=metadata;component=field;}; property numbers {type=longint unsigned[];component=field;}; addrmap top {reg {field {m=mode::active;info=metadata'{label:\"ready\",enabled:true};numbers='{1,2};} f;} ctrl;};",
  );
  expect(report.diagnostics).toEqual([]);
  const props = report.map.find("top.ctrl.f")?.properties;
  assert(props);
  expect(known(props.info)).toMatchObject({
    structType: "metadata",
    fields: { label: { value: "ready" }, enabled: { value: true } },
  });
  expect(known(props.m)).toMatchObject({
    kind: "enum",
    enumName: "mode",
    memberName: "active",
    value: 3n,
  });
  expect(known(props.numbers)).toMatchObject({
    kind: "array",
    elements: [
      { kind: "integer", value: 1n, width: 64 },
      { kind: "integer", value: 2n, width: 64 },
    ],
  });
});
test("absent fields leave position holes", () => {
  const report = valid(
    "addrmap top { reg {field {} first[4];field {ispresent=false;} removed[4];field {} last[4];} ctrl;};",
  );
  expect(report.diagnostics).toEqual([]);
  expect([...report.map.fields()].map((c) => [c.name, c.lsb])).toEqual([
    ["first", 0],
    ["last", 8],
  ]);
});

test("property type and element namespaces remain independent", () => {
  const report = valid(
    'property foo {component=field;type=string;};reg foo {field {foo="abc";} foo;};addrmap top {foo foo;foo.foo->foo="xyz";};',
  );
  expect(report.diagnostics).toEqual([]);
  expect(known(report.map.find("top.foo.foo")?.properties.foo)).toEqual({
    kind: "string",
    value: "xyz",
  });
});
test("signal references resolve through lexical scopes", () => {
  const report = valid(
    "addrmap top {signal {} rst;reg {field {resetsignal=rst;reset=0;} f;} ctrl;};",
  );
  expect(report.diagnostics).toEqual([]);
});
test("msb0 field order allocates from the upper register bit", () => {
  const report = valid("addrmap top {msb0;reg {field {} first[8];field {} second[4];} ctrl;};");
  expect(report.diagnostics).toEqual([]);
  expect([...report.map.fields()].map((c) => [c.lsb, c.msb])).toEqual([
    [31, 24],
    [23, 20],
  ]);
});

test("explicit first field infers address-map bit order", () => {
  const report = valid("addrmap top {reg {field {} first[12:19];field {} second[4];} ctrl;};");
  expect(report.diagnostics).toEqual([]);
  expect(known(report.map.find("top")?.properties.msb0)).toEqual({ kind: "boolean", value: true });
  expect(report.map.find("top.ctrl")?.children[1]).toMatchObject({ msb: 8, lsb: 11 });
});
test("reference index records every hierarchy segment through trivia", () => {
  const text = "addrmap top {reg {field {} data;} ctrl;ctrl /* comment */ . data -> reset = 0;};";
  const report = valid(text);
  expect(report.diagnostics).toEqual([]);
  const ctrl = report.references.filter((ref) => ref.name === "ctrl");
  expect(ctrl.some((ref) => text.slice(ref.range.start, ref.range.end) === "ctrl")).toBe(true);
  expect(
    report.references.some(
      (ref) => ref.name === "data" && text.slice(ref.range.start, ref.range.end) === "data",
    ),
  ).toBe(true);
});

test("repeated elaboration emits each physical reference once", () => {
  const text = "field F {}; reg W {F data;}; addrmap top {W first;W second;};";
  const report = valid(text);
  expect(report.diagnostics).toEqual([]);
  const occurrence = text.indexOf("F data");
  expect(
    report.references.filter((reference) => reference.range.start === occurrence),
  ).toHaveLength(1);
  expect(new Set(report.references.map((reference) => JSON.stringify(reference))).size).toBe(
    report.references.length,
  );
});
test("deduplicating references preserves different include provenance", () => {
  const text =
    'field F {}; addrmap top {reg {\n`include "fields"\n} first;reg {\n`include "fields"\n} second;};';
  const report = valid(text, {
    files: [
      { id: "main.rdl", text },
      { id: "fields", text: "F data;" },
    ],
    configurations: [
      {
        id: "test",
        roots: ["main.rdl"],
        includes: [{ from: "main.rdl", request: "fields", to: "fields" }],
      },
    ],
  });
  expect(report.diagnostics).toEqual([]);
  const references = report.references.filter(
    (reference) => reference.range.documentId === "fields" && reference.name === "F",
  );
  expect(references).toHaveLength(2);
  expect(references[0]?.provenance?.chain).not.toEqual(references[1]?.provenance?.chain);
});
test("configuration overrides have no invented source references or diagnostic positions", () => {
  const text = "enum E { A=0; }; addrmap top #(E MODE=E::A) {reg {field {} data;} ctrl;};";
  const report = valid(text, {
    configurations: [{ id: "test", roots: ["main.rdl"], parameters: { MODE: "E::A" } }],
  });
  expect(report.diagnostics).toEqual([]);
  expect(report.references.map((ref) => ref.range.start)).toContain(text.indexOf("E::A"));
  for (const reference of report.references)
    expect(text.slice(reference.range.start, reference.range.end)).toBe(reference.name);
  const numeric = "addrmap top #(longint COUNT=1) {reg {field {} data;} ctrl;};";
  for (const override of ["UNKNOWN", '"wrong type"']) {
    const invalid = analyze(numeric, {
      configurations: [{ id: "test", roots: ["main.rdl"], parameters: { COUNT: override } }],
    });
    expect(invalid.diagnostics.map((d) => d.code)).toContain(
      override === "UNKNOWN" ? "expression.name" : "property.type",
    );
    for (const diagnostic of invalid.diagnostics) {
      expect(diagnostic.range).toBeUndefined();
      expect(diagnostic.provenance).toBeUndefined();
    }
  }
});

const doubled = (body: string, declarations = "") =>
  declarations +
  `regfile T0 { reg { ${body} field {} f; } first; };` +
  Array.from({ length: 16 }, (_, i) => `regfile T${i + 1} { T${i} a; T${i} b; };`).join("") +
  "addrmap top { T16 whole; };";
const list = (count: number, item: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => item(i)).join("");
/** A source with a syntax error could reach the limit, or not, for another reason. */
function limited(text: string, repeatedInstances = 1_000) {
  const result = analyze(text, { limits: { repeatedInstances } });
  expect(result.diagnostics.filter((d) => d.phase === "syntax")).toEqual([]);
  return result;
}
test.each([
  ["types that contain a type twice", doubled("")],
  ["an enumeration in a repeated type", doubled(`enum E { ${list(1_000, (i) => `e${i};`)} };`)],
  [
    "a long expression in a repeated type",
    doubled(
      `name = "a"; count = 1${"+1".repeat(500)};`,
      "property count { type = longint unsigned; component = reg; };",
    ),
  ],
  [
    "defaults of many properties",
    doubled(
      "",
      list(
        300,
        (i) => `property p${i} { type = longint unsigned; component = all; };default p${i} = 1;`,
      ),
    ),
  ],
  [
    "numbers with many bits",
    `addrmap top { ${list(100, (i) => `reg { field {} f = {900000{1'b1}} % 7; } r${i};`)} };`,
  ],
  [
    "a long chain of structs",
    list(1_000, (i) => `struct S${i} ${i ? `: S${i - 1}` : ""} { bit m${i}; };`) +
      "addrmap top { reg { field {} f; } ctrl; };",
  ],
])("elaboration stops at one limit: %s", (_name, text) => {
  const result = limited(text);
  const resources = result.diagnostics.filter((d) => d.phase === "resource");
  expect(resources.map((d) => d.message)).toEqual([
    "Elaboration limit exceeded. Raise repeatedInstances to allow more.",
  ]);
  expect(result.diagnostics.at(-1)).toBe(resources[0]);
  expect(result.status).not.toBe("valid");
});

/** 128 instances of a regfile, or 2 ** `levels`. */
const repeated = (body: string, declarations = "", parameters = "", levels = 7) =>
  `${declarations}regfile T0 ${parameters && `#(${parameters})`} {${body} reg {field {} f;} last;};` +
  list(levels, (i) => `regfile T${i + 1} {T${i} a;T${i} b;};`) +
  `addrmap top {T${levels} whole;};`;
const sum = "1" + "+1".repeat(1_000);
const separated = (count: number, item: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => item(i)).join();
const nested = (inner: string) => "regfile {".repeat(40) + inner + list(40, (i) => `} g${i};`);
const deepest = Array.from({ length: 40 }, (_, i) => `g${39 - i}`).join(".");
test.each([
  [
    "an operand that is not read",
    repeated(`reg {regwidth=true || ${sum} ? 32 : 8;field {} f;} ctrl;`),
  ],
  [
    "a default that an argument replaces",
    repeated("Q #(.P(1)) q;", `reg Q #(bit P=${sum}) {field {} f;};`),
  ],
  ["a type without instances", repeated(`reg U {${list(1_000, (i) => `field {} f${i};`)}};`)],
  [
    "an expression that needs a value",
    repeated(`reg U #(longint P) {regwidth=P${"+1".repeat(1_000)};};`),
  ],
  [
    "the parameters of a type without instances",
    repeated(`reg U #(${separated(300, (i) => `bit P${i}=1`)}) {};`),
  ],
  ["dimensions", repeated(`reg {field {} f;} many${"[1]".repeat(1_000)};`)],
  [
    "arguments that name no parameter",
    repeated(`Q #(${separated(300, (i) => `.P${i}(1)`)}) q;`, "reg Q {field {} f;};"),
  ],
  [
    "an array that parameters pass on",
    `addrmap top #(bit A[]='{${separated(1_000, () => "1")}}) {reg Q #(bit B[]='{1}) {field {} f;};Q #(.B(A)) ${separated(200, (i) => `q${i}`)};};`,
  ],
  ["the properties of an enumerator", repeated(`enum E {a {${'name="a";'.repeat(500)}};};`)],
  ["the members of a struct", repeated(`struct S {${list(500, (i) => `bit m${i};`)}};`)],
  [
    "a list of defaults",
    repeated(
      `regfile {${list(200, (i) => `default p${i}=1;`)}} ctrl;`,
      list(200, (i) => `property p${i} {type=bit;component=reg;};`),
    ),
  ],
  ["errors", repeated(list(60, (i) => `x${i}=1;`))],
  [
    "references",
    repeated(
      nested("reg {field {} f;} ctrl;") + list(100, (i) => `${deepest}.ctrl.f->desc="${i}";`),
    ),
  ],
  [
    "a name that needs a value in deep bodies",
    repeated(
      nested(`reg U #(longint P) {regwidth='{${"a,".repeat(2_000)}P};};reg {field {} f;} ctrl;`),
      "",
      "",
      4,
    ),
  ],
])("the limit also stops repeated work without instances: %s", (_name, text) => {
  const { diagnostics } = limited(text);
  expect(diagnostics.filter((d) => d.phase === "resource")).toHaveLength(1);
});
test("the limit counts each use of a part that a value contains many times", () => {
  const count = 10;
  const text =
    "struct S0 {bit x;};" +
    list(count, (i) => `struct S${i + 1} {S${i} a;S${i} b;};`) +
    `addrmap top #(S0 P0=S0'{x:1}${list(count, (i) => `,S${i + 1} P${i + 1}=S${i + 1}'{a:P${i},b:P${i}}`)},S10 LIST[]='{${separated(10_000, () => "P10")}}) {reg {field {} f;} ctrl;};`;
  expect(limited(text).diagnostics.map((d) => d.phase)).toEqual(["resource"]);
});
test("the limit also stops a long number in many instances", () => {
  const number = "0".repeat(20_000) + "32";
  const text = repeated(`alignment=${number};`, "", "", 13);
  const short = text.replace(number, "32");
  expect(limited(short, 45_000).status).toBe("valid");
  expect(limited(text, 45_000).diagnostics.map((d) => d.phase)).toEqual(["resource"]);
});
test("the limit counts the length of the path in each reference", () => {
  const text = (depth: number) =>
    "signal {} near;regfile T0 {signal {} far;default next=far;" +
    `reg {${list(30, (i) => `field {next=near;} f${i};`)}} r0;};` +
    list(6, (i) => `regfile T${i + 1} {T${i} a;T${i} b;};`) +
    list(depth, (i) => `regfile T${i + 7} {T${i + 6} a;};`) +
    `addrmap top {T${depth + 6} whole;};`;
  // The limit grows with the source, so this gives both designs the same work.
  const within = (source: string) => limited(source, 6_600 - source.length);
  expect(within(text(1)).status).toBe("valid");
  expect(within(text(80)).diagnostics.map((d) => d.phase)).toEqual(["resource"]);
});
test("a long name takes memory once, and not for each instance below it", () => {
  const text = (name: string) =>
    "regfile T0 {reg {field {} a;field {} b;b->next=a;} q;};" +
    list(10, (i) => `regfile T${i + 1} {T${i} a;T${i} b;};`) +
    `addrmap top {T10 ${name};};`;
  const used = () => {
    Bun.gc(true);
    const { heapSize, extraMemorySize } = heapStats();
    return heapSize + extraMemorySize;
  };
  analyze(text("whole"));
  const before = used();
  const result = analyze(text("n".repeat(10_000)));
  expect(used() - before).toBeLessThan(60_000_000);
  expect(result.status).toBe("valid");
});
test("two raised limits permit 65,536 registers from a small macro", () => {
  const digits = "0123456789abcdef".split("");
  const levels = list(4, (i) => {
    const calls = digits.map((digit) => `\`R${i}(n\`\`${digit})`).join(" ");
    return `\`define R${i + 1}(n) ${calls}\n`;
  });
  const report = analyze(
    `\`define R0(n) reg {field {} f;} r\`\`n;\n${levels}addrmap top {\`R4(x)};`,
    { limits: { repeatedCharacters: 32_000_000, repeatedInstances: 600_000 } },
  );
  assert(report.status === "valid");
  expect(report.map.find("top.rxffff")).toMatchObject({ address: 0x3fffcn });
}, 60_000);
