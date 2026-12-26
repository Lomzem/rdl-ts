import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { addressDesigns, edgeDesigns, gapDesigns } from "./address-designs.js";
import { NameDesign } from "./name-designs.js";
import { parameterDesigns } from "./parameter-designs.js";
import { propertyDesigns } from "./property-designs.js";
import { rivalDesigns } from "./rival-designs.js";
import {
  gapFault,
  mapDifference,
  nameFault,
  refusalFault,
  rivalFault,
  runReference,
} from "./comparison.js";
import { apply, compile, literal, openSource, prepare } from "../src/index.js";
function edited(text: string) {
  const opened = openSource(text);
  assert(opened.ok);
  const analysis = opened.value.analyze("default");
  assert(analysis.ok && analysis.value.status === "valid");
  const { map } = analysis.value;
  const ctrl = map.find("top.ctrl"),
    status = map.find("top.status");
  assert(ctrl && status && opened.value.documents[0]);
  const candidate = prepare(opened.value, [
    {
      kind: "declareProperty",
      documentId: opened.value.documents[0].id,
      property: { name: "owner", type: "string[]", components: ["reg"] },
    },
    {
      kind: "setInstanceProperty",
      target: ctrl,
      property: "owner",
      expression: literal(["SDI", 'a "b" \\ c\n\td\\']),
    },
    { kind: "removeInstanceProperty", target: status, property: "desc" },
  ]);
  assert(candidate.ok);
  const saved = apply(opened.value, candidate.value);
  assert(saved.ok && saved.value.documents[0]);
  return saved.value.documents[0].text;
}
/** The reference gives larger addresses without an error. */
function expectTooLarge(text: string) {
  const { status, diagnostics } = compile(text, { top: "top" });
  const codes = new Set(diagnostics.map(({ code }) => code));
  assert(status === "partial" && codes.size === 1 && codes.has("address.range"), text);
}
function* designs() {
  for (const name of ["basic", "udp", "parameters", "arrays"])
    yield { name, text: readFileSync(`tests/fixtures/${name}.rdl`, "utf8") };

  const word = "reg Word {field {sw=rw;hw=r;} data[31:0];};";
  function design(name: string, body: string) {
    return { name, text: `${word}\naddrmap top {\n${body}\n};` };
  }
  yield design(
    "nested",
    "regfile { regfile { Word ctrl @4; Word flags; } block @0x10; } bank @0x100;",
  );
  for (const mode of ["compact", "regalign", "fullalign"])
    yield design(
      mode,
      `addressing=${mode}; Word prefix;
      reg {regwidth=64; accesswidth=32;field {sw=rw;hw=r;} data[31:0];} wide;
      Word channels[5];`,
    );
  for (const stride of [4, 16])
    yield design(`matrix-${stride}`, `Word matrix[2][3] @0x20 += ${stride}; Word tail @0x100;`);
  for (const width of [8, 16])
    yield design(
      `parameters-${width}`,
      `
      reg Param #(longint unsigned W=4, longint unsigned V=0) {
        field {sw=rw;hw=r;} data[W-1:0]=V;
      };
      Param #(.W(${width}),.V(${2 ** width - 1})) ctrl;`,
    );
  yield design("outer-parameter", `reg Param #(longint V=1) {field {reset=V;} data;}; Param ctrl;`);
  yield design(
    "enum",
    `enum State {idle=0;active=3;};
    reg {field {sw=rw;hw=r;encode=State;reset=3;} state[1:0];} status;`,
  );
  yield design(
    "virtual",
    `external mem {mementries=32;memwidth=32;sw=rw;Word entry[8];} ram @0x80;`,
  );
  yield design(
    "complementary-access",
    "reg {field {sw=r;hw=w;} data;} rd @0;reg {field {sw=w;hw=r;} data;} writer @0;",
  );
  yield {
    name: "bare-boolean",
    text: "property flag_p {type=boolean;component=field;};addrmap top {reg {field {flag_p;} data;} ctrl;};",
  };
  yield {
    name: "default-widths",
    text: `enum W {small=8;};reg Early {field {} f;};regfile Plain {Early r0;};default regwidth=16;
      regfile Half {default regwidth=W::small;reg {field {} f;} r0;regfile {reg {field {} f;} r0;} inner;};
      regfile Sized #(longint unsigned N=32) {default regwidth=N*2;regfile {reg {field {} f;} r0;} inner;};
      addrmap top {Plain plain @0;Half half @0x40;Sized sized @0x80;Sized #(.N(16)) other @0x100;
        regfile {reg {field {} f;} r0;default regwidth=64;} late @0x140;
        external mem {mementries=4;memwidth=64;default regwidth=64;} ram @0x200;};`,
  };
  yield {
    name: "visible-enums",
    text: `enum A {x=1;};enum Hidden {x=2;};reg Outer {field {enum Own {x=3;};} f[4];field {} g[4];enum After {x=4;};};
      enum Late {x=5;};addrmap top {enum A {x=6;};Outer first;struct Hidden {longint m;};enum B {x=A::x;};
        reg {field {encode=A;} f[4];} second[2] += 8;enum C {x=7;};};`,
  };
  yield design(
    "enum-instance",
    "enum state {idle=0;busy=1;}; reg {field {encode=state;reset=2'(state::busy);} state[1:0];} state;",
  );
  yield {
    name: "enum-udp-shadowing",
    text: `enum state {idle=0;busy=1;};
      property p {type=state;component=field;};
      addrmap top { reg { field { p = state::busy; } data; } state; };`,
  };
  yield {
    name: "edited",
    text: edited(design("", 'Word ctrl; Word status; status->desc = "old";').text),
  };
  yield design(
    "backward",
    "Word a @0x20;Word b[2] @0;Word c;regfile {Word d @0x40;Word e @0;Word f;} g;Word h;",
  );
  yield design(
    "public-designs",
    `enum mode {off=0;on=1;};signal {field_reset;activehigh;} near;
    reg {signal {field_reset;activelow;} own;field {} \\rw;field {counter;hw=na;} count[4]=mode::on;
      field {sw=r;hw=w;} full;full->next=count->overflow;field {} step[2];count->incrvalue=step;} a;
    reg {accesswidth=8;default sw=rw;default hw=r;field {} wide[16];field {sw=r;hw=w;} last;last->next=wide->anded;} b;
    reg {shared;field {signal {} s;hw=w;} f;} c;`,
  );
  yield design("alias", "Word primary;alias primary Word mirror @0x20;");
  for (const order of ["msb0", "lsb0"])
    yield design(
      order,
      `${order};
      reg {regwidth=64;field {sw=rw;hw=r;} flag; field {sw=rw;hw=r;} payload[37];} packed;`,
    );
}
const edges = [...edgeDesigns(100)];
for (const { text } of edges.filter(({ fits }) => !fits)) expectTooLarge(text);
const rivals = [...rivalDesigns()];
const all = [
  ...designs(),
  ...parameterDesigns(300),
  ...addressDesigns(300),
  ...edges.filter(({ fits }) => fits),
];
const results = runReference([...all, ...rivals].map(({ text }) => text));
for (const [i, { name, text }] of all.entries()) {
  const report = compile(text, { top: "top" }),
    expected = results[i];
  assert(report.status === "valid", Bun.inspect(report.diagnostics));
  assert(expected?.accepted, JSON.stringify(expected));
  assert.equal(mapDifference(report, expected.records, text), undefined, `${name}\n${text}`);
  console.log(`Compiler comparison passed: ${name}`);
}
const gaps = [...gapDesigns()];
for (const [i, reference] of runReference(gaps).entries()) {
  const text = gaps[i] ?? "";
  assert.equal(gapFault(compile(text, { top: "top" }), reference, text), undefined, text);
}
console.log(`Compiler comparison passed: ${gaps.length} designs with an address in a gap`);
const unusual = [...new Set(propertyDesigns())];
for (const [i, reference] of runReference(unusual).entries()) {
  const text = unusual[i] ?? "";
  assert.equal(refusalFault(compile(text, { top: "top" }), reference), undefined, text);
}
console.log(`Compiler comparison passed: ${unusual.length} designs with unusual properties`);
const repeated = Array.from({ length: 1500 }, (_, seed) => new NameDesign(seed).text);
const named = runReference(repeated);
for (const [i, reference] of named.entries()) {
  const text = repeated[i] ?? "";
  assert.equal(nameFault(compile(text, { top: "top" }), reference, text), undefined, text);
}
const accepted = named.filter((reference) => reference.accepted).length;
assert(accepted > 300, `The reference accepts only ${accepted} designs with repeated names.`);
console.log(`Compiler comparison passed: ${accepted} designs with repeated names`);
let crashes = 0;
for (const [i, { text, exclusive }] of rivals.entries()) {
  const expected = results[all.length + i];
  assert(expected);
  if ("crashed" in expected) crashes++;
  else
    assert.equal(rivalFault(compile(text, { top: "top" }), expected, exclusive), undefined, text);
}
console.log(`Compiler comparison passed: ${rivals.length} designs with rivals`);
console.log(`Left out, because the reference crashed: ${crashes}`);
