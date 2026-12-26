import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import type { RdlValue } from "../../src/index.js";
import { builtinProperties } from "../../src/elaborate/index.js";
import { compile, type SourceOptions } from "../../src/project/index.js";
const word = "reg {field {} f;} ctrl;";
const top = (body = word) => "addrmap top {" + body + "};";
function codes(text: string, options?: SourceOptions) {
  return compile(text, options)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.code);
}
function valid(text: string) {
  const a = compile(text);
  expect(a.diagnostics).toEqual([]);
  if (a.status !== "valid") throw new Error("Expected a complete map");
  return a;
}
const cases: [string, string][] = [
  ["expression.literal-overflow", top("reg {field {reset=4'h10;} f;} ctrl;")],
  ["parameter.duplicate", "addrmap top #(longint P=1,longint P=2){" + word + "};"],
  ["parameter.collision", "addrmap top #(longint ctrl=1){" + word + "};"],
  [
    "expression.name",
    "reg Outer {regwidth=W;field{} f;};addrmap top #(longint W=32){Outer ctrl;};",
  ],
  ["parameter.reference", "signal{} pin; addrmap top #(ref P=pin){" + word + "};"],
  [
    "parameter.reference",
    "signal{} pin; struct S {ref link;}; addrmap top #(S P=S'{link:pin}){" + word + "};",
  ],
  ["property.duplicate-default", top("default sw=r;default sw=w;" + word)],
  ["property.duplicate-default", top("default posedge intr;default level intr;" + word)],
  ["property.duplicate-default", top("default nonsticky intr;default intr;" + word)],
  ["dynamic.order", top('ctrl.f->desc="x";' + word)],
  ["struct.member-type", "struct S {NoSuch x;};" + top()],
  ["struct.cycle", "struct A {A self;};" + top()],
  ["struct.cycle", "struct A {B next;};struct B {A prev;};" + top()],
  [
    "expression.name",
    'struct Base {string label;};struct Child:Base {string extra;}; addrmap top #(Base P=Child\'{extra:"x"}) { desc=P.extra;' +
      word +
      "};",
  ],
  ...["@ 4", "+= 4", "%= 4", "[2] += 4"].flatMap((part): [string, string][] => [
    ["field.placement", top(`reg {field {} f ${part};} ctrl;`)],
    ["field.placement", top(word) + `reg Unused {field {} f ${part};};`],
    ["signal.placement", top(`signal {} s ${part};${word}`)],
  ]),
  ["signal.range", top("signal {} data[3:0];" + word)],
  ["component.storage", "external reg Unused {field {} f;};" + top()],
  ["component.storage", top("reg Unused {field {} f;} internal;" + word)],
  ["component.storage", "external " + top()],
  ["array.range", top("reg {field {} f;} ctrl[3:0];")],
  ["array.range", top("external mem {mementries=4;} ram[3:0];")],
  ["root.instance", word + top()],
  ["bridge.invalid", top("bridge;" + word)],
  ["bridge.invalid", top("addrmap {bridge;" + word + "} inner;")],
  ["property.type", "enum E {VAL=0 {desc=3;};};" + top()],
  ["type.unsupported", "struct S {precedencetype p;};" + top()],
  ["type.unsupported", "addrmap top #(precedencetype P=sw){" + word + "};"],
  ["reference.property", top(word + "reg {field {} out;} other;other.out->next=ctrl->halt;")],
  ["reference.property", top(word + "reg {field {} out;} other;other.out->next=ctrl->intr;")],
  [
    "reference.property",
    "property peer {type=ref; component=reg;};" + top(word + "ctrl->peer=ctrl->desc;"),
  ],
  [
    "reference.property",
    "property peer {type=ref; component=reg;};property tag {type=bit;component=reg;};" +
      top(word + "ctrl->peer=ctrl->tag;"),
  ],
  [
    "unsupported.runtime-reference",
    top("signal {} sel;reg {field {} a,b,c;} ctrl;ctrl.c->next=sel?ctrl.a:ctrl.b;"),
  ],
  [
    "reference.property",
    top("reg {field {counter=false;} a;field {} b;b->next=a->overflow;} ctrl;"),
  ],
  ["reference.property", top("reg {field {} a;field {} b;b->next=a->we;} ctrl;")],
  [
    "reference.width",
    top("reg {field {} step[9];field {counter;} count[8];count->incrvalue=step;} ctrl;"),
  ],
  ["expression.name", top("reg {field {} a;field {next=a;} b;} ctrl;")],
  ["reference.missing", top(word + "reg {field {} f;ctrl.f->sw=r;} other;")],
  ["component.empty", top("signal {} s;regfile {ispresent=false;reg {field {} f;} c;} b;")],
  ["component.empty", top(word + "regfile {signal {} s;reg {ispresent=false;field {} f;} c;} b;")],
  ["component.empty", top(word + "reg {signal {} s;field {ispresent=false;} f;} b;")],
  ["interrupt.modifier", top("reg {field {posedge intr=false;} f;} ctrl;")],
  ["property.duplicate", top("reg {field {posedge intr;negedge intr;} f;} ctrl;")],
  ["udp.type", "property link {type=signal;component=field;};" + top()],
];
for (const [code, text] of cases)
  test(code + " in " + text, () => {
    const errors = codes(text);
    expect(errors).not.toContain("syntax.parse");
    expect(errors).toContain(code);
  });
test("configuration requires a declared top parameter and an address map", () => {
  expect(codes(top(), { parameters: { MISSING: "1" } })).toEqual(["configuration.parameter"]);
  expect(codes("reg Word {field {} f;};" + top(), { top: "Word" })).toContain(
    "configuration.top-kind",
  );
});
test("longint cast, anonymous reuse, derived widths and unbound properties", () => {
  const report = compile(
    "property tag {type=string;component=reg;};" +
      top("reg {field {} f;} first @ longint'(4); first second;"),
  );
  if (report.status !== "valid") throw new Error("Expected a valid map");
  const { map } = report;
  expect(map.find("top.first")).toMatchObject({ address: 4n });
  const second = map.find("top.second");
  expect(second).toMatchObject({
    address: 8n,
    size: 4n,
    properties: {
      accesswidth: { state: "known", origin: "derived", value: { kind: "integer", value: 32n } },
    },
  });
  expect(second?.properties.tag).toBeUndefined();
  expect(Object.getPrototypeOf(second?.properties ?? {})).toBeNull();
});
test("all fields share one value for an enumeration, whatever its length", () => {
  const { map } = valid(
    `enum E {A=0;};${top("reg {field {encode=E;} f;field {encode=E;} g;} c;")}`,
  );
  const [f, g] = ["f", "g"].map((name) => map.find("top.c." + name)?.properties.encode);
  if (f?.state !== "known" || g?.state !== "known") throw new Error("Expected known values");
  expect(f.value).toBe(g.value);
});
test("struct defaults and declared member visibility", () => {
  const { map } = valid(
    "struct S {accesstype access;addressingtype mode;};addrmap top #(S P=S'{}){addressing=P.mode;" +
      word +
      "};",
  );
  expect(map.find("top")?.parameters.P).toMatchObject({
    fields: { access: { memberName: "rw" }, mode: { memberName: "regalign" } },
  });
});
test("composite regalign rounds up to the next power of two", () => {
  const { map } = valid(top(word + "regfile {reg {field {} f;} a,b,c;} block;"));
  expect(map.find("top.block")).toMatchObject({ size: 12n, address: 16n });
});
const reg = "reg Word {field {} f;};";
test("only the declared alias target can overlap", () => {
  const { status, diagnostics } = compile(reg + top("Word a @0; alias a Word copy @0;"));
  expect(status).toBe("valid");
  expect(diagnostics.map(({ code }) => code)).toEqual(["address.tool-dependent"]);
  expect(codes(reg + top("Word a @0; Word b @4; alias a Word copy @4;"))).toContain(
    "address.overlap",
  );
});
function memory(registers: string, props = "", entries = 3) {
  return top("external mem {mementries=" + entries + ";" + props + registers + "} ram;");
}
test("virtual register size, stride, occupied span and overlap", () => {
  expect(codes(memory(word, "memwidth=16;"))).toContain("memory.regwidth");
  expect(codes(memory("reg {field {} f;} data[2] +=2;"))).toContain("memory.stride");
  const { map } = valid(memory("reg {field {} f;} data[2] +=8;", "", 4));
  expect(map.find("top.ram.data")).toMatchObject({ occupiedSize: 12n, virtual: true });
  expect(codes(memory("reg {field {} f;} data[2] @1 +=8;"))).toContain("memory.bounds");
  expect(codes(memory("reg {field {} f;} a @0,b @2;"))).toContain("memory.overlap");
});
test("virtual fields must have no software side effects", () => {
  for (const effect of ["onread=rclr", "onwrite=woclr", "rclr", "rset", "woclr", "woset"])
    expect(codes(memory("reg {field {" + effect + ";} f;} ctrl;"))).toContain("memory.sideeffect");
});
test("reset selection uses declaration scope first, then the nearest signal", () => {
  const { map } = valid(
    "signal {field_reset;activehigh;} global_rst; field F {};" +
      top("signal {field_reset;activehigh;} local_rst;reg {F f;} ctrl;"),
  );
  expect(map.find("top.ctrl.f")?.properties.resetsignal).toMatchObject({
    value: { path: [{ name: "global_rst" }] },
  });
  const nested = valid(
    top(
      "signal {field_reset;activehigh;} rst;reg {signal {field_reset;activehigh;} other;field {} f;} ctrl;",
    ),
  ).map;
  expect(nested.find("top.ctrl.f")?.properties.resetsignal).toMatchObject({
    value: { path: [{ name: "top" }, { name: "ctrl" }, { name: "other" }] },
  });
  for (const marker of ["field_reset", "cpuif_reset"])
    expect(codes(top(`signal {${marker};} a;signal {${marker};} b;${word}`))).toContain(
      "signal.reset-duplicate",
    );
});
test.each([
  ["field.accesswidth", top("reg {accesswidth=8;field {} f[9:6];} ctrl;")],
  ["field.access", top("reg {field {sw=rw;hw=w;} f;} ctrl;")],
  ["field.access", top("reg {field {sw=w;hw=na;} f;} ctrl;")],
  ["property.tool-dependent", top(`signal {cpuif_reset;} s;${word}`)],
  ["property.tool-dependent", top(`signal {signalwidth=0;} s;${word}`)],
  [
    "property.tool-dependent",
    top("signal {} s;reg {default resetsignal=s;field {} f;field {} g;} ctrl;"),
  ],
  ["property.tool-dependent", top(`regfile {errextbus;${word}} block;`)],
  ["property.tool-dependent", top(`internal addrmap {${word}} block;`)],
  ["memory.access", memory("reg {field {sw=r;} f;} ctrl;")],
  ["bridge.shared", top("reg {shared;field {} f;} ctrl;")],
  [
    "bridge.shared",
    top("bridge;addrmap {reg {shared;field {} f;} a;} x;addrmap {" + word + "} y;"),
  ],
  ["property.enum", "enum E {A=0;B=1;};" + top("reg {field {reset=E::B;} f;} ctrl;")],
])("%s is a warning, because public designs depend on it", (code, text) => {
  const report = compile(text);
  expect(report.status).toBe("valid");
  expect(report.diagnostics).toMatchObject([{ code, severity: "warning" }]);
});
test.each([
  ["a signal in a field", "field {signal {} s;} f;"],
  ["an escaped name that is a reserved word", "field {} \\rw;field {sw=rw;} f;"],
  ["an output that the field does not enable", "field {} a;field {} f;f->next=a->anded;"],
  ["the overflow of a counter", "field {counter;} a;field {} f;f->next=a->overflow;"],
  ["the opposite of a write enable", "field {we;hw=w;} a;field {} f;f->next=a->wel;"],
  ["the opposite of a software write enable", "field {swwe;} a;field {} f;f->next=a->swwel;"],
  ["the opposite of a low software write enable", "field {swwel;} a;field {} f;f->next=a->swwe;"],
  ...[
    ["saturate", "incrsaturate"],
    ["incrsaturate", "saturate"],
    ["threshold", "incrthreshold"],
    ["incrthreshold", "threshold"],
  ].map(([own, other]) => [
    `a reference to ${own} by the name ${other}`,
    `field {counter;${own}=5;} a[4];field {} f;f->next=a->${other};`,
  ]),
  [
    "a property that is as wide as its field",
    "field {reset=1;} a[4];field {} f[4];f->next=a->reset;",
  ],
  [
    "a step that is narrower than the counter",
    "field {} a[2];field {counter;} f[4];f->incrvalue=a;",
  ],
  ["an edge and a persistence for one interrupt", "field {nonsticky intr;posedge intr;} f;"],
  ["a default edge and persistence", "default posedge intr;default nonsticky intr;field {} f;"],
  ["a field that turns a default interrupt off", "default posedge intr;field {intr=false;} f;"],
])("accepts %s", (_, body) => {
  valid(top(`reg {${body}} ctrl;`));
});
test("a later assignment replaces the exclusive properties of an earlier one", () => {
  const { map } = valid(
    top("default rclr;external reg {field {rset;} a;field {} b;b->onread=ruser;} ctrl;"),
  );
  const effects = ["a", "b"].map((name) => {
    const { rclr, rset, onread } = map.find("top.ctrl." + name)?.properties ?? {};
    return [rclr, rset, onread].map((p) => (p?.state === "known" ? p.origin : p?.state));
  });
  expect(effects).toEqual([
    ["builtin", "assignment", "unset"],
    ["builtin", "builtin", "dynamic"],
  ]);
});
test("bridge views can share the same register", () => {
  valid(top("bridge;reg Shared {shared; field {} f;};addrmap View {Shared ctrl;};View a,b;"));
});
test("repeated instances yield one diagnostic per distinct physical source", () => {
  expect(codes("reg Bad {field {desc=3;} f;};" + top("Bad a,b;"))).toEqual(["property.type"]);
});
test("rename references point at the alias primary, struct base, type, literal key and member read", () => {
  const text =
    "struct Base {string label;};struct Child:Base {Base inner;};" +
    reg +
    'addrmap top #(Base P=Base\'{label:"x"}){desc=P.label;Word a;alias a Word b;};';
  const { references } = valid(text);
  for (const [use, definition] of [
    [":Base", "Base {"],
    ["Base inner", "Base {"],
    ["label:", "label;"],
    [".label", "label;"],
    ["a Word", "a;"],
  ] as const) {
    const start = text.indexOf(use) + Number(use.startsWith(":") || use.startsWith("."));
    expect(references.find((r) => r.range.start === start)?.definition.start).toBe(
      text.indexOf(definition),
    );
  }
});
test("sweeps agree with pairwise overlap on unordered intervals and allow read/write overlays", () => {
  valid(top("reg {field {sw=r;} x[7:0]; field {sw=w;} y[7:0];} ctrl;"));
  expect(
    codes(top("reg {field {sw=r;} x[7:0];field {sw=w;} y[7:0];field {sw=r;} z[3:1];} ctrl;")),
  ).toContain("field.overlap");
  for (let i = 0; i < 24; i++) {
    const starts = [12, 0, 8, i, 20];
    const overlap = starts.some((a, j) => starts.slice(j + 1).some((b) => Math.abs(a - b) < 4));
    const body = starts.map((a, j) => "Word item" + j + " @" + a + ";").join("");
    expect(codes(reg + top(body)).includes("address.overlap")).toBe(overlap);
  }
});
test("UDP type references use the declared name after comments", () => {
  const text =
    "enum Mode {idle=0;};property tag {type /*Mode*/ = /*Mode*/ Mode[];component=reg;};" + top();
  const { references } = valid(text);
  expect(references.filter((r) => r.name === "Mode").map((r) => r.range.start)).toEqual([
    text.indexOf("Mode[]"),
  ]);
});
test("a register interrupt output exists only when it contains interrupt fields", () => {
  valid(top("reg {field {intr;} f;} ctrl; reg {field {} x;} status;status.x->next=ctrl->intr;"));
});
test("a bound UDP can serve as a property reference", () => {
  valid(
    "property peer {type=ref;component=reg;};property tag {type=bit;component=reg;};" +
      top("reg {tag=1;field{} f;} ctrl; ctrl->peer=ctrl->tag;"),
  );
});
test("unused components still respect parameter scope and dynamic target order", () => {
  const unused = (value: string) => `reg Unused {regwidth=${value};data->reset=0;field{} data;};`;
  const outer = "addrmap top #(longint OUTER=8){" + unused("OUTER") + word + "};";
  expect(codes(outer)).toEqual(["dynamic.order"]);
  expect(codes(unused("OUTER") + "addrmap top #(longint OUTER=8){" + word + "};")).toEqual([
    "expression.name",
    "dynamic.order",
  ]);
  const nested =
    "regfile Unused #(longint N) {enum E {a=N;};reg {regwidth=N;field {encode=E;reset=E::a;} f;} x;};";
  expect(codes(nested + top())).toEqual([]);
});
test("a component without an instance has no dynamic assignment to an instance that it lacks", () => {
  const messages = (body: string) =>
    compile(
      `reg T {field {} f;};regfile Unused {reg {field {} f;} a, b[2];T t;` +
        `regfile {T a;reg {field {} f;} b;} c;${body}};${top(word)}`,
      { top: "top" },
    ).diagnostics.map(({ code, message }) => `${code} ${message}`);
  const assigned = (...paths: string[]) => paths.map((path) => `${path}->desc="x";`).join("");
  const known = ["a", "a.f", "b[1].f", "t.f", "c.a", "c.a.f", "c.b.f"];
  expect(messages(assigned(...known))).toEqual([]);
  const missing = ["d", "d.f", "a.g", "a.f.g", "t.g", "c.d", "c.d.f", "c.b.g"];
  expect(messages(assigned(...missing))).toEqual(
    missing.map((path) => `reference.missing Unknown dynamic target '${path}'.`),
  );
});
test("a parameter cannot include an instance inside an array", () => {
  expect(codes("signal {} pin;addrmap top #(ref pins[]='{pin}){" + word + "};")).toContain(
    "parameter.reference",
  );
});
test("named argument expressions use the caller's scope", () => {
  const a = valid(
    "reg Word #(longint WIDTH){regwidth=WIDTH;field{} f;};addrmap top #(longint WIDTH=64){Word #(.WIDTH(WIDTH)) ctrl;};",
  );
  expect(a.map.find("top.ctrl")).toMatchObject({ regWidth: 64 });
});
test("11.3.1 a memory without memwidth is as wide as its widest register", () => {
  const next = (body: string) => {
    const { map } = valid(top(`external mem {mementries=4;${body}} ram;reg {field {} f;} next;`));
    return [...map.registers()].at(-1)?.address;
  };
  const register = (width: number) => `reg {regwidth=${width};field {} f;} r${width};`;
  expect(next(register(16))).toBe(8n);
  expect(next(register(8) + register(32))).toBe(16n);
  expect(next("memwidth=64;" + register(16))).toBe(32n);
  expect(codes(top("external mem {mementries=4;} ram;"))).toEqual(["memory.size"]);
});
test("a parameter without a value is an error only where the source reads it", () => {
  const { map } = valid(`reg T #(longint unsigned W, boolean B) {field {} f;};${top("T ctrl;")}`);
  expect(map.find("top.ctrl")?.parameters).toEqual({});
  expect(codes(`reg T #(longint unsigned W) {field {} f[W];};${top("T ctrl;")}`)).toEqual([
    "parameter.value",
  ]);
  expect(codes(`reg T #(longint W, longint V=W+1) {field {} f;};${top("T ctrl;")}`)).toEqual([
    "parameter.value",
  ]);
});
const originsOf = (body: string, names: readonly string[]) => {
  const { map } = valid(top(body));
  const { properties = {} } = map.find("top.r0.f") ?? {};
  return names.filter((name) => {
    const p = properties[name];
    return p?.state === "known" && p.origin !== "builtin" && p.origin !== "derived";
  });
};
test.each([
  ["an inner default", "default rclr;reg {default rset;field {} f;} r0;", ["rset"]],
  ["an outer dynamic assignment", "reg {field {} f;f->rclr;} r0;r0.f->rset;", ["rset"]],
  ["a dynamic assignment", "reg {default rclr;field {} f;f->rset;} r0;", ["rset"]],
  [
    "a default of a property with another name",
    "default woclr;reg {default onwrite=wzs;field {} f;} r0;",
    ["onwrite"],
  ],
])("%s replaces an exclusive property", (_, body, expected) => {
  expect(originsOf(body, ["rclr", "rset", "onread", "woclr", "woset", "onwrite"])).toEqual(
    expected,
  );
});
test.each([
  "reg {default rset;default rclr;field {} f;} r0;",
  "reg {field {} f;f->rclr;f->rset;} r0;",
  "reg {field {rclr;rset;} f;} r0;",
  "external reg {field {rclr;rset;} f;f->onread=ruser;} r0;",
  "reg {field {rclr;rset=false;} f;} r0;",
  "reg {field {rclr;rset;ispresent=false;} f;field {} g;} r0;",
  "reg {field {nonsticky intr;sticky;} f;} r0;",
  "reg {field {counter;nonsticky intr;} f;} r0;",
  "reg {field {nonsticky intr;counter;} f;} r0;",
  "reg {field {counter;saturate=5;incrsaturate=5;} f[4];} r0;",
  "reg {field {counter;threshold;} f[4];f->threshold;f->incrthreshold;} r0;",
  "default rclr;default rset=false;reg {field {} f;} r0;",
  "default we;default wel=false;reg {field {we;} f;} r0;",
  "default rclr;default rset;regfile {default rclr;reg {field {rclr;} f;} r0;} g;",
  `field unused {counter;nonsticky intr;};${word}`,
  `regfile unused {default rclr;default rset;reg {field {rclr;} f;} r0;};${word}`,
  `field unused {rclr;rset=false;};${word}`,
  `reg unused {field {} f;f->rclr;f->rset;};${word}`,
])("two exclusive properties in one body are an error: %s", (body) => {
  expect(codes(top(body))).toEqual(["property.exclusive"]);
});
const nestedDefaults = (outer: string, middle: string, inner: string, own = "") =>
  top(
    `default ${outer};regfile {default ${middle};reg {default ${inner};field {${own}} f[4];field {} g;} r0;} g[2];`,
  );
test("alternating defaults give one warning for the default that decides", () => {
  const text = nestedDefaults("rclr", "rset", "rclr");
  const { status, diagnostics } = compile(text);
  expect(status).toBe("valid");
  expect(diagnostics.map(({ code, message }) => [code, message])).toEqual([
    [
      "property.tool-dependent",
      "The nearest default of 'f' sets 'rclr', but systemrdl-compiler uses the default of 'rset'. " +
        "1 later instance differs with it.",
    ],
  ]);
  const { start, end } = diagnostics[0]?.range ?? {};
  expect(text.slice(start, end)).toBe("default rclr;");
  expect(start).toBe(text.lastIndexOf("default rclr;"));
});
test.each([
  ["we", "wel", "we", 1],
  ["sticky", "nonsticky intr", "sticky", 1],
  ["rclr", "rset", "rset", 0],
  ["rclr", "onread=rclr", "rclr", 0],
  ["rset=false", "rclr=false", "rset=false", 0],
  ["onread=rclr", "rclr=(1==0)", "onread=rclr", 1],
  ["rclr", "onread=((1==0)?rset:rclr)", "rclr", 0],
  ["stickybit", "sticky", "nonsticky intr", 1],
  ["sticky=false", "stickybit=false", "sticky=false", 0],
  ["saturate", "incrsaturate=false", "saturate", 1],
  ["saturate", "incrsaturate", "saturate", 0],
  ["saturate=1'd1", "incrsaturate=1", "saturate=1'd1", 0],
])("defaults of %s, then %s, then %s give %d warnings", (outer, middle, inner, expected) => {
  const found = compile(nestedDefaults(outer, middle, inner, "hw=w;")).diagnostics;
  const rivals = found.filter(({ message }) => message.startsWith("The nearest default "));
  expect(rivals).toHaveLength(expected);
});
test("only an instance that is present differs between alternating defaults", () => {
  const { diagnostics } = compile(nestedDefaults("rclr", "rset", "rclr", "ispresent=false;"));
  expect(diagnostics.map(({ message }) => message)).toEqual([
    "The nearest default of 'g' sets 'rclr', but systemrdl-compiler uses the default of 'rset'.",
  ]);
});
test.each([
  ["sticky;we;", 1],
  ["stickybit;wel;", 1],
  ["sticky;posedge intr;", 1],
  ["stickybit;posedge intr;", 0],
  ["sticky;intr;", 0],
  ["intr;we;", 0],
  ["nonsticky intr;we;", 0],
  ["counter;saturate;overflow;", 1],
  ["counter;incrsaturate=1;overflow=false;", 1],
  ["counter;decrsaturate;underflow;", 1],
  ["counter;saturate=false;overflow;", 0],
  ["counter;decrsaturate;overflow;", 0],
  ["overflow;underflow=false;", 1],
  ["f->enable=other;", 1],
  ["hw=r;f->next=other;", 1],
  ["hw=r;sticky;", 1],
  ["hw=r;intr;", 0],
  ["sw=r;singlepulse;reset=0;", 1],
  ["singlepulse;reset=0;woclr;", 1],
  ["singlepulse;reset=0;onwrite=wclr;", 1],
  ["singlepulse;reset=0;onwrite=woset;", 0],
  ["sw=na;hw=r;", 1],
])("a field with %s gives %d warnings, because the specification allows it", (own, expected) => {
  const [, body, after] = /^(.*?)(f->.*)?$/u.exec(own) ?? [];
  const { status, diagnostics } = compile(
    top(`reg {field {} other;field {${body}} f;${after ?? ""}} r0;`),
  );
  expect(status).toBe("valid");
  const codes = Array.from({ length: expected }, () => "property.tool-dependent");
  expect(diagnostics.map(({ code }) => code)).toEqual(codes);
});
test.each([
  "reg {field {counter;saturate;} a;field {} f;f->next=a->overflow;} r0;",
  "reg {field {} a;default next=a;field {hw=r;} f;} r0;",
])("what only systemrdl-compiler refuses gives a warning: %s", (body) => {
  const { status, diagnostics } = compile(top(body));
  expect(status).toBe("valid");
  expect(diagnostics.map(({ code }) => code)).toEqual(["property.tool-dependent"]);
});
test.each([
  ["default next=gone->anded;", "gone"],
  ["default next=ctrl.f;default resetsignal=gone[1].s;", "gone"],
  ["default encode=gone;", "gone"],
  ["default encode=ctrl;", "ctrl"],
  ["default reset=gone::one;", "gone"],
  ["default next=(false?ctrl.f:gone.f);", "gone"],
])("a default needs the declaration of each name, also if nothing takes it: %s", (body, name) => {
  const fields = "reg {field {} a;field {reset=0;} b;} user;";
  const names = "signal {activehigh;} s;enum e {one=1;};";
  for (const [text, uses] of [
    [`${word}${body}`, 0],
    [`${word}${names}${body}${fields}`, 1],
    [`regfile {${word}${body}} group;`, 0],
    [`regfile {${word}${body}} group[2];`, 0],
  ] as const) {
    const report = compile(top(text));
    const found = report.diagnostics.filter(({ code }) => code === "expression.name");
    expect(found.map(({ message }) => message)).toEqual([`Unknown identifier '${name}'.`]);
    expect(uses || report.diagnostics.length).toBe(1);
  }
});
const known = "enum e {one=1;};reg T {field {} f;};";
test.each([
  ["default reset=e::missing;", "expression.name", "e::missing"],
  ["default reset=(true?e::one:e::missing);", "expression.name", "e::missing"],
  ["default next=own->missing;", "property.unknown", "missing"],
  ["default next=own->desc;", "reference.property", "desc"],
  ["default encode=T;", "expression.name", "T"],
  ["default reset=T::one;", "expression.name", "T"],
  ["default next=later;", "name.before-declaration", "later"],
])("a default that nothing takes has an error in %s", (body, code, place) => {
  const inside = `field {} own;${body}field {} later;`;
  for (const text of [
    `${known}reg R {${inside}};${top()}`,
    `${known}reg R #(longint P) {${inside}};${top()}`,
    `${known}regfile F {reg {${inside}} a;};${top()}`,
  ]) {
    const { diagnostics } = compile(text);
    expect(diagnostics.map(({ code }) => code)).toEqual([code]);
    const { start = 0, end } = diagnostics[0]?.range ?? {};
    expect(text.slice(start, end)).toBe(place);
  }
});
test.each([
  "default reset=1'(e::one);",
  "default reset=P;",
  "default encode=e;",
  "default encode=own;",
  "default next=own->intr;",
  "default next=own->count;",
  "default resetsignal=s;",
  "default onread=rclr;",
  "default udp=t'{m:P==1};",
])("a type without an instance can have %s", (body) => {
  const declared = `${known}struct t {boolean m;};property udp {type=t;component=all;};property count {type=longint;component=field;};signal {activehigh;} s;`;
  const type = `reg R #(longint P) {enum own {two=2;};field {} own;${body}field {} f;};`;
  valid(`${declared}${type}${top()}`);
});
test("a parameter of a type without an instance hides an outer signal of its name", () => {
  valid(`field F #(longint s=1) {reset=s;};signal {activehigh;} s;${top()}`);
});
/** Fields that together have each property that a reference can name, and a register with interrupts. */
const targets = `signal {activehigh;} s;reg {
    field {} m;
    field {we;swwe;hwset;hwclr;reset=0;} a;a->next=m;a->hwenable=m;a->resetsignal=s;
    field {} b;b->hwmask=m;
    field {counter;incrvalue=1;decrvalue=1;incrthreshold;decrthreshold;} c;
    field {intr;} i;i->enable=m;i->haltenable=m;
    field {intr;} j;j->mask=m;j->haltmask=m;
  } x;reg {field {} f;} user;`;
test.each([...Object.keys(builtinProperties), "halt", "missing"])(
  "a reference to '%s' needs the same name in used and in unused types",
  (name) => {
    const isValid = (wrap: (body: string) => string) => (target: string) =>
      codes(wrap(`${targets}user.f->next=${target}->${name};`)).length === 0;
    const all = ["x", "x.a", "x.b", "x.c", "x.i", "x.j"];
    const used = all.filter(isValid(top)),
      unused = all.filter(isValid((body) => `regfile Unused {${body}};${top()}`)),
      asDefault = isValid((body) => top(body.replace("user.f->next", "default next")))("x");
    expect(unused).toEqual(used.length ? all : []);
    expect(asDefault).toBe(used.length > 0);
  },
);
test.each(["intr", "halt"])("a field has no output '%s', but its register has one", (name) => {
  const body = (target: string) => top(`${targets}user.f->next=${target}->${name};`);
  valid(body("x"));
  for (const field of ["x.i", "x.j"]) expect(codes(body(field))).toEqual(["reference.property"]);
});
test("a register has the outputs of its interrupts, also in a type without an instance", () => {
  const body = `${targets}default next=x->halt;reg {field {} g;} other;user.f->next=x->intr;`;
  for (const text of [top(body), `regfile Unused {${body}};${top()}`]) valid(text);
});
const steps = "incr decr incrvalue decrvalue incrsaturate decrsaturate saturate";
test.each([
  ["counter;", "incr decr incrvalue incrsaturate decrsaturate saturate"],
  ["counter;incrvalue=4'd3;", "incr decr incrvalue incrsaturate decrsaturate saturate"],
  ["counter;incrwidth=2;", "incr decr incrsaturate decrsaturate saturate"],
  ["counter;decrvalue=4'd3;", "incr decr decrvalue incrsaturate decrsaturate saturate"],
  ["counter;decrsaturate;overflow;", steps],
  ["", ""],
])("a reference to a field with '%s' can name '%s'", (body, expected) => {
  const known = steps.split(" ").filter((name) => {
    const width = name.endsWith("value") ? 4 : 1;
    const fields = `field {${body}} c[4];field {} f[${width}];`;
    return !codes(top(`reg {${fields}f->next=c->${name};} r0;`)).length;
  });
  expect(known.join(" ")).toBe(expected);
});
test.each([
  ["longint unsigned", "e::one", 1n],
  ["longint unsigned[]", "'{e::one,e::two}", [1n, 2n]],
  ["one", "one'{m:e::two}", 2n],
  ["many", "many'{m:'{e::one}}", [1n]],
])("an enumerator is a number where a value of type %s needs one", (type, value, expected) => {
  const declared = `enum e {one=1;two=2;};struct one {longint unsigned m;};struct many {bit m[];};`;
  const property = (initial: string) => `property udp {type=${type};component=field;${initial}};`;
  const plain = (v: RdlValue | undefined): unknown => {
    if (v?.kind === "struct") return plain(v.fields.m);
    if (v?.kind === "array") return v.elements.map(plain);
    return v?.kind === "integer" ? v.value : v;
  };
  for (const text of [
    `${declared}${property("")}${top(`reg {field {udp=${value};} f;} r0;`)}`,
    `${declared}${property(`default=${value};`)}${top("reg {field {udp;} f;} r0;")}`,
  ]) {
    const report = compile(text);
    assert(report.status === "valid");
    const udp = report.map.find("top.r0.f")?.properties.udp;
    expect(udp?.state === "known" && plain(udp.value)).toEqual(expected);
    const warned = report.diagnostics.map(({ range }) => text.slice(range?.start, range?.end));
    expect(new Set(warned).size).toBe(1);
  }
});
test.each(["1,e::one", "e::one,1", "e::one,other::one"])(
  "an array of numbers cannot have elements of several types: '{%s}",
  (elements) => {
    const declared = "enum e {one=1;};enum other {one=1;};struct many {longint unsigned m[];};";
    for (const [type, value] of [
      ["longint unsigned[]", `'{${elements}}`],
      ["many", `many'{m:'{${elements}}}`],
    ]) {
      const property = `property udp {type=${type};component=field;};`;
      const text = `${declared}${property}${top(`reg {field {udp=${value};} f;} r0;`)}`;
      expect(codes(text)).toEqual(["property.type"]);
    }
  },
);
test("the references cover all of a type without an instance", () => {
  const inside = `field {reset=1'(e::one);} f[e::one]=1'(e::one);f->reset=P+e::one;default reset=e::one+P;`;
  const text = `${known}reg V #(longint N=1) {field {} f[e::one:0];};
    regfile U #(longint P, longint Q=e::one) {
      reg {${inside}} a[e::one] @e::one += e::one;T b %=e::one;V #(.N(e::one)) c;
    };${top()}`;
  const report = compile(text);
  assert(report.status === "valid");
  const uses = [...text.matchAll(/e::(?=one)/gu)].map(({ index }) => index + 3);
  const found = report.references.filter(({ name }) => name === "one");
  expect(found.map(({ range }) => range.start)).toEqual(uses);
});
test("a name in a type without an instance is not a later root signal", () => {
  valid(`reg R {field {} s;default next=s;field {} f;};signal {activehigh;} s;${top()}`);
});
test("a repeated component takes the defaults before it", () => {
  const twice = 'reg {field {} f;} a;default desc="late";reg {field {} f;} a;';
  const report = compile(top(`regfile {${twice}} group;`));
  assert(report.status === "partial");
  const own = report.map
    .find("top.group")
    ?.children.map(({ properties }) => properties.desc?.state);
  expect(own).toEqual(["unset", "known"]);
});
test("a default after the top needs the declaration of each name", () => {
  expect(codes(top() + "default next=gone;")).toEqual(["expression.name"]);
});
test("a default that nothing takes needs no value of the right type", () => {
  valid(
    top(`${word}enum e {one=1;};default next=ctrl.f->intr;default encode=e;default reset="a";`),
  );
  expect(codes(top(`${word}default next=later;signal {} later;`))).toEqual([
    "name.before-declaration",
  ]);
});
test.each([
  ["saturate=5", "incrsaturate=5", []],
  ["threshold", "incrthreshold", []],
  ["saturate=5", "incrsaturate=6", ["alias.property"]],
  ["incrthreshold", "threshold=false", ["alias.property"]],
])("an alias with %s of a register with %s gives %j", (own, primary, expected) => {
  const types = `reg A {field {counter;${primary};} f[4];};reg B {field {counter;${own};} f[4];};`;
  expect(codes(top(`${types}A a0;alias a0 B b0;`))).toEqual(expected);
});
test.each(["rclr", "rset"])("an own %s decides after alternating defaults", (own) => {
  valid(top(`default rclr;regfile {default rset;reg {default rclr;field {${own};} f;} r0;} g;`));
});
test("a default does not compete with a property of the body that contains it", () => {
  valid(top("default msb0;lsb0;" + word));
});
const names = "counter intr sticky stickybit we wel saturate incrsaturate".split(" ");
test.each([
  ["default stickybit;", "intr;", "intr stickybit"],
  ["default nonsticky intr;", "sticky;", "intr sticky"],
  ["default stickybit;", "nonsticky intr;", "intr"],
  ["default stickybit;", "sticky;", "sticky"],
  ["default counter;", "nonsticky intr;", "intr"],
  ["default nonsticky intr;", "counter;", "counter"],
  ["default nonsticky intr;", "counter=false;", ""],
  ["default incrsaturate;", "counter;saturate;", "counter saturate"],
])("%s and then %s make a field with: %s", (initial, own, expected) => {
  const { map } = valid(top(`${initial}reg {field {${own}} f;} r0;`));
  const { properties } = map.find("top.r0.f") ?? {};
  const set = names.filter((name) => {
    const property = properties?.[name];
    return property?.state === "known" && property.value.kind === "boolean" && property.value.value;
  });
  expect(set.join(" ")).toBe(expected);
});
test("a component that a later one replaces has no more errors in its parts", () => {
  const twice = "regfile {reg {field {hw=w1;} f;} r0;} g;regfile {reg {field {} f;} r0;} g;";
  expect(new Set(codes(top(twice)))).toEqual(new Set(["name.duplicate"]));
});
test.each([
  ["sync=false", "async"],
  ["bigendian=false", "littleendian"],
  ["lsb0=false", "msb0"],
])("%s means %s", (assignment, name) => {
  const isSignal = name === "async";
  const signal = isSignal ? `signal {${assignment};} s;` : `${assignment};`;
  const { map } = valid(top(signal + word));
  const { properties } = map.find(isSignal ? "top.s" : "top") ?? {};
  expect(properties?.[name]).toMatchObject({ value: { value: true } });
});
test.each([
  ["an address overlap", "reg {field {} f;} a @0;reg {ispresent=false;field {} f;} b @0;"],
  ["a field overlap", "reg {field {ispresent=false;} f[3:0];field {} g[3:0];} a;"],
  ["field bounds", "reg {field {} g;field {ispresent=false;} f[40:40];} a;"],
  ["an empty register", "reg {ispresent=false;} a;reg {field {} f;} b;"],
  [
    "a wide virtual register",
    "external mem {memwidth=8;mementries=4;reg {ispresent=false;field {} f;} a[9];reg {regwidth=8;field {} f;} b @0;} m;",
  ],
  [
    "a component in an absent one",
    "regfile {ispresent=false;reg {field {} f[40:40];} a @0;reg {field {} f;} b @0;} g;reg {field {} f;} c;",
  ],
  [
    "an offset that tools read differently",
    "reg {field {} f;} a[2]+=16;reg {ispresent=false;field {} f;} b;",
  ],
  ["a bit order", "reg {field {} f[0:3];} a;reg {ispresent=false;field {} f;} b;"],
  [
    "two reset signals",
    "regfile {ispresent=false;signal {field_reset;} s;signal {field_reset;} t;reg {field {} f;} a;} g;reg {field {} f;} b;",
  ],
  [
    "a memory without present registers",
    "external mem {memwidth=8;mementries=4;reg {ispresent=false;regwidth=8;field {} f;} a;} m;",
  ],
  ["an alignment", "reg {ispresent=false;field {} f;} a %=3;reg {field {} f;} b;"],
  ["a wide access", "reg {ispresent=false;accesswidth=64;field {} f;} a;reg {field {} f;} b;"],
])("an absent component causes no diagnostic for %s", (_, body) => {
  valid(top(body));
});
test("an absent register still takes its address", () => {
  const { map } = valid(top("reg {ispresent=false;field {} f;} a[4];reg {field {} f;} b;"));
  expect(map.find("top.b")).toMatchObject({ address: 16n });
});
test.each([
  ["an address", "reg {field {} f;} c @E::B;"],
  ["a sum in an address", "reg {field {} f;} c @(E::B+4);"],
  ["a dimension", "reg {field {} f;} c[E::B];"],
  ["a stride", "reg {field {} f;} c[2]+=E::B;"],
  ["an alignment", "reg {field {} f;} c %=E::B;"],
  ["a bit range", "reg {field {} f[E::B:0];} c;"],
  ["a parameter", "reg T #(longint unsigned N=E::B) {field {} f[N];};T c;"],
  ["an argument", "reg T #(longint unsigned N=1) {field {} f[N];};T #(.N(E::B)) c;"],
  ["an enumerator", "enum G {C=E::B;};reg {field {encode=G;} f[4];} c;"],
  ["a condition", "reg {field {} f[E::B ? 2 : 1];} c;"],
  ["a repetition", "reg {field {reset={E::B{1'b0}};} f[8];} c;"],
  ["an operand of &&", "reg {field {} f[(E::A && true) ? 2 : 1];} c;"],
  [
    "an array index",
    "reg T #(longint unsigned N[]='{1,1,1,1,1,1,1,1,2}) {field {} f[N[E::B]];};T c;",
  ],
])("an enumerator as %s is a number, with a warning", (_, body) => {
  const report = compile("enum E {A=0;B=8;};" + top(body));
  expect(report.status).toBe("valid");
  expect(report.diagnostics).toMatchObject([{ code: "property.enum", severity: "warning" }]);
});
test("a cast keeps the width of an enumerator", () => {
  const { map } = valid(
    "enum E {A=4'h3;};" + top("reg {field {reset={4'h1,bit'(E::A)};} f[8];} c;"),
  );
  expect(map.find("top.c.f")).toMatchObject({ reset: 0x13n });
});
test("an escaped reserved word in an expression is a reference to its field", () => {
  const text = top("reg {field {} \\rw;field {sw=rw;} f;f->next=\\rw;} c;");
  const { references } = valid(text);
  const range = { start: text.lastIndexOf("\\rw") };
  expect(references).toMatchObject([{ name: "f" }, { name: "rw", range }]);
});
test("10.1 a read-only field can overlap a field that software writes once", () => {
  valid(top("reg {field {sw=r;hw=w;} a[3:0];field {sw=w1;hw=r;} b[3:0];} ctrl;"));
  expect(codes(top("reg {field {sw=w;hw=r;} a[3:0];field {sw=w1;hw=r;} b[3:0];} ctrl;"))).toContain(
    "field.overlap",
  );
});
test.each([
  ["field.hw-access", "hw=r;we;"],
  ["field.hw-access", "hw=na;wel;"],
  ["field.write-access", "sw=r;swwe;"],
  ["field.write-access", "sw=r;swwel;"],
])("%s: %s enables a write that cannot occur", (code, properties) => {
  expect(codes(top(`reg {field {${properties}} f;} ctrl;`))).toEqual([code]);
});
test("12.2 the storage of the outermost regfile applies to every register in it", () => {
  const { map } = valid(
    top(
      "external regfile {internal reg {field {} f;} a;internal regfile {" +
        word +
        "} in;} ext;internal regfile {external reg {field {} f;} a;} own;" +
        "regfile {external reg {field {} f;} a;" +
        word +
        "} free;",
    ),
  );
  const external = [...map.registers()].filter((r) => r.external).map((r) => r.path);
  expect(external).toEqual(["top.ext.a", "top.ext.in.ctrl", "top.free.a"]);
});
test("only an escaped name can refer to a field that is named like a reserved word", () => {
  const { map } = valid(top("reg {field {} \\rw;field {sw=true ? rw : r;} f;f->next=\\rw;} ctrl;"));
  const { sw, next } = map.find("top.ctrl.f")?.properties ?? {};
  expect(sw).toMatchObject({ value: { kind: "enum", memberName: "rw" } });
  expect(next).toMatchObject({ value: { kind: "reference", path: [{}, {}, { name: "rw" }] } });
});
test("an enumerator keeps its width in a cast and as a number", () => {
  const report = compile(
    "enum E {B=4'h3;};property tag {type=bit;component=reg;};" +
      top("reg {tag=E::B;field {reset={bit'(E::B),4'h0};} f[8];} ctrl;"),
  );
  if (report.status !== "valid") throw new Error("Expected a complete map");
  const { map } = report;
  expect(map.find("top.ctrl")?.properties.tag).toMatchObject({ value: { value: 3n, width: 4 } });
  expect(map.find("top.ctrl.f")).toMatchObject({ reset: 0x30n });
});
test("a field without an interrupt has no interrupt type", () => {
  const { map } = valid(top("reg {field {posedge intr;} a,b;b->intr=false;} ctrl;"));
  expect(map.find("top.ctrl.a")).toMatchObject({ interruptType: "posedge" });
  expect(map.find("top.ctrl.b")).toMatchObject({ interruptType: undefined });
});

test.each([
  ["regwidth", "reg { regwidth = W; field {} f; } a;"],
  ["accesswidth", "reg { regwidth = W; accesswidth = W; field {} f; } a;"],
  ["memwidth", "external mem { mementries = 1; memwidth = W; } a;"],
  ["signalwidth", "signal { signalwidth = W; } s; reg { field {} f; } a;"],
  ["a bit position", "reg { regwidth = W; field {} f[W - 1:W - 1]; } a;"],
])("a width is exact, or the map is incomplete: %s", (_, body) => {
  const compiled = (width: string) => compile(`addrmap top { ${body.replaceAll("W", width)} };`);
  const [exact, tooWide] = [compiled("2 ** 52"), compiled("2 ** 60")];
  expect(exact.status).toBe("valid");
  expect(tooWide.status).toBe("partial");
  expect(tooWide.diagnostics.map(({ code }) => code)).toContain("component.bits");
});
test.each([
  ["reg T {reg {field {} f;} a;field {} g;};", "component.nesting"],
  ["reg R {field {} f;};reg T {R a;field {} g;};", "component.nesting"],
  ["reg T {reg R {field {} f;};field {} g;};", "component.nesting"],
  ["mem T {mementries=1;memwidth=32;signal {} s;};", "component.nesting"],
  ["reg T {T a;};", "instance.cycle"],
  ["regfile T {regfile {T a;} b;};", "instance.cycle"],
  ["regfile T {field F {};reg {F f;} a;signal {} s;};", undefined],
  ["mem T {field F {};reg R {F f;};mementries=1;memwidth=32;R a;};", undefined],
])("what a component can contain does not depend on an instance of it: %s", (type, code) => {
  const { diagnostics } = compile(type + top("reg {field {} f;} ctrl;"));
  expect(diagnostics.map((d) => d.code)).toEqual(code ? [code] : []);
});
