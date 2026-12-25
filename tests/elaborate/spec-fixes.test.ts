import { expect, test } from "bun:test";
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
  ["field.placement", top("reg {field {} f @ 4;} ctrl;")],
  ["signal.range", top("signal {} data[3:0];" + word)],
  ["root.instance", word + top()],
  ["field.accesswidth", top("reg {accesswidth=8;field {} f[9:6];} ctrl;")],
  ["bridge.invalid", top("bridge;" + word)],
  ["bridge.invalid", top("addrmap {bridge;" + word + "} inner;")],
  ["bridge.invalid", top("reg {shared;field {} f;} ctrl;")],
  ["property.type", "enum E {VAL=0 {desc=3;};};" + top()],
  ["type.unsupported", "struct S {precedencetype p;};" + top()],
  ["type.unsupported", "addrmap top #(precedencetype P=sw){" + word + "};"],
  ["reference.property", top(word + "reg {field {next=ctrl->halt;} out;} other;")],
  ["reference.property", top(word + "reg {field {next=ctrl->intr;} out;} other;")],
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
  const { map } = valid(
    "property tag {type=string;component=reg;};" +
      top("reg {field {} f;} first @ longint'(4); first second;"),
  );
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
  valid(reg + top("Word a @0; alias a Word copy @0;"));
  expect(codes(reg + top("Word a @0; Word b @4; alias a Word copy @4;"))).toContain(
    "address.overlap",
  );
});
function memory(registers: string, props = "") {
  return top("external mem {mementries=3;" + props + registers + "} ram;");
}
test("virtual register size, stride, occupied span and overlap", () => {
  expect(codes(memory(word, "memwidth=16;"))).toContain("memory.regwidth");
  expect(codes(memory("reg {field {} f;} data[2] +=2;"))).toContain("memory.stride");
  const { map } = valid(memory("reg {field {} f;} data[2] +=8;"));
  expect(map.find("top.ram.data")).toMatchObject({ occupiedSize: 12n, virtual: true });
  expect(codes(memory("reg {field {} f;} data[2] @1 +=8;"))).toContain("memory.bounds");
  expect(codes(memory("reg {field {} f;} a @0,b @2;"))).toContain("memory.overlap");
});
test("virtual fields must have identical access and no software side effects", () => {
  expect(codes(memory("reg {field {sw=r;} f;} ctrl;"))).toContain("memory.access");
  for (const effect of ["onread=rclr", "onwrite=woclr", "rclr", "rset", "woclr", "woset"])
    expect(codes(memory("reg {field {" + effect + ";} f;} ctrl;"))).toContain("memory.sideeffect");
});
test("reset selection uses declaration scope first, and uniqueness covers the whole address map", () => {
  const { map } = valid(
    "signal {field_reset;} global_rst; field F {};" +
      top("signal {field_reset;} local_rst;reg {F f;} ctrl;"),
  );
  expect(map.find("top.ctrl.f")?.properties.resetsignal).toMatchObject({
    value: { path: [{ name: "global_rst" }] },
  });
  for (const marker of ["field_reset", "cpuif_reset"])
    expect(
      codes(
        top("signal {" + marker + ";} rst;reg {signal {" + marker + ";} other;field {} f;} ctrl;"),
      ),
    ).toContain("signal.reset-duplicate");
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
  valid(top("reg {field {intr;} f;} ctrl; reg {field {next=ctrl->intr;} x;} status;"));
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
test("a parameter cannot include an instance inside an array", () => {
  expect(codes("signal {} pin;addrmap top #(ref pins[]='{pin}){" + word + "};")).toContain(
    "parameter.reference",
  );
});
test("named argument expressions use the caller's scope", () => {
  const a = valid(
    "reg Word #(longint WIDTH){regwidth=WIDTH;field{} f;};addrmap top #(longint WIDTH=64){Word #(.WIDTH(WIDTH)) ctrl;};",
  );
  expect(a.map.find("top.ctrl")).toMatchObject({ regWidth: 64n });
});
