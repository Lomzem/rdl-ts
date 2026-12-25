import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { addressDesigns } from "./address-designs.js";
import { parameterDesigns } from "./parameter-designs.js";
import { apply, compile, literal, openSource, prepare, type Instance } from "../src/index.js";
function listFrom(value: unknown): unknown[] {
  assert(Array.isArray(value));
  return value;
}
function recordsFrom(value: unknown) {
  return listFrom(value).map((row) => {
    assert(row && typeof row === "object" && "path" in row && typeof row.path === "string");
    const record: Record<string, string> = { path: row.path };
    const entries: [string, unknown][] = Object.entries(row);
    for (const [key, value] of entries) {
      assert(typeof value === "string");
      record[key] = value;
    }
    return record;
  });
}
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
      property: { name: "owner", type: "string[]", components: ["reg"], origin: "editor" },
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
  yield design("alias", "Word primary;alias primary Word mirror @0x20;");
  for (const order of ["msb0", "lsb0"])
    yield design(
      order,
      `${order};
      reg {regwidth=64;field {sw=rw;hw=r;} flag; field {sw=rw;hw=r;} payload[37];} packed;`,
    );
}
const python = process.env.RDL_REFERENCE_PYTHON ?? "python3";
const all = [...designs(), ...parameterDesigns(300), ...addressDesigns(300)];
const reference = spawnSync(python, ["scripts/reference.py"], {
  encoding: "utf8",
  input: JSON.stringify(all.map(({ text }) => text)),
  maxBuffer: 64 * 1024 * 1024,
});
if (reference.error) throw new Error(`Reference compiler failed: ${reference.error.message}`);
if (reference.status !== 0) throw new Error(`Reference compiler failed: ${reference.stderr}`);
const results = listFrom(JSON.parse(reference.stdout));
assert.equal(results.length, all.length);
for (const [i, { name, text }] of all.entries()) {
  const report = compile(text, { top: "top" });
  const expected = recordsFrom(results[i]);
  assert(report.status === "valid", JSON.stringify(report.diagnostics));
  const records: Record<string, string>[] = [];
  for (const node of report.map.walk()) records.push(describe(node));
  const byPath = (a: Record<string, string>, b: Record<string, string>) =>
    (a.path ?? "").localeCompare(b.path ?? "");
  records.sort(byPath);
  expected.sort(byPath);
  // Only an array with gaps or a bridge can have another size, which is not a fault.
  const sizes = !/\+=|bridge/.test(text);
  assert.deepEqual(
    records.map((record) => withoutPlace(record, sizes)),
    expected.map((record) => withoutPlace(record, sizes)),
    name,
  );
  const warned = report.diagnostics.flatMap(({ code, message }) => {
    const [, what, child, later = "0"] =
      /^The (\w+) of '(\w+)' .*?gives \S+\.(?: (\d+) later .*)?$/.exec(message) ?? [];
    return code.endsWith(".tool-dependent") ? `${what} of ${child}, then ${later}` : [];
  });
  assert.deepEqual(
    new Set(warned),
    new Set(causesOf(report.map.roots, expected)),
    `${name}: each cause of another place needs one warning\n${text}`,
  );
  console.log(`Compiler comparison passed: ${name}`);
}

function withoutPlace(record: Record<string, string>, size: boolean) {
  const kept = { ...record };
  for (const key of ["address", "stride", "lsb", "msb", ...(size ? [] : ["size"])])
    delete kept[key];
  return kept;
}
interface Cause {
  readonly place: string;
  later: number;
}
/**
 * The causes of the places that differ. In one body, components at the same distance from the
 * reference share a cause. All fields of an address map share one, which is its bit order.
 */
function causesOf(roots: readonly Instance[], expected: readonly Record<string, string>[]) {
  const other = new Map(expected.map((record) => [record.path, record]));
  const causes: Cause[] = [];
  const add = (place: string) => {
    const cause = { place, later: 0 };
    causes.push(cause);
    return cause;
  };
  function visit(children: readonly Instance[], outer: bigint, map: { cause?: Cause }) {
    let shift = { distance: 0n, cause: add("") };
    for (const node of children) {
      const there = other.get(node.path);
      assert(there);
      if (node.kind === "field" && `${node.lsb} ${node.msb}` !== `${there.lsb} ${there.msb}`) {
        if (map.cause) map.cause.later++;
        else map.cause = add(`position of ${node.name}`);
      }
      if (!("address" in node)) continue;
      const moved = BigInt(there.address ?? 0) - node.address,
        distance = moved - outer;
      if (distance === shift.distance) shift.cause.later++;
      else shift = { distance, cause: add(distance ? `offset of ${node.name}` : "") };
      if (node.dimensions.length && String(node.stride) !== there.stride)
        add(`stride of ${node.name}`);
      visit(node.children, moved, node.kind === "addrmap" ? {} : map);
    }
  }
  visit(roots, 0n, {});
  return causes.flatMap(({ place, later }) => (place ? `${place}, then ${later}` : []));
}
function describe(node: Instance) {
  const record: Record<string, string> = { path: node.path };
  if ("address" in node) {
    record.address = String(node.address);
    record.size = String(node.size);
    if (node.dimensions.length) {
      record.dimensions = node.dimensions.join(",");
      record.stride = String(node.stride);
    }
  }
  if (node.kind === "reg") {
    record.virtual = String(node.virtual);
    if (node.aliasTarget) record.aliasTarget = node.aliasTarget;
  }
  if (node.kind === "field") {
    const encoding = node.properties.encode;
    if (encoding?.state === "known" && encoding.value.kind === "enumType")
      record.encode = encoding.value.members.map((m) => m.name + "=" + m.value).join(",");
    record.lsb = String(node.lsb);
    record.msb = String(node.msb);
  }
  if (node.properties.flag_p?.state === "unset") record.flag_p = "unset";
  const udp = node.properties.p;
  if (udp?.state === "known" && udp.value.kind === "enum") record.p = udp.value.memberName;
  for (const prop of ["reset", "owner", "count", "desc"]) {
    const p = node.properties[prop];
    if (p?.state === "known" && (p.value.kind === "integer" || p.value.kind === "string"))
      record[prop] = String(p.value.value);
    if (p?.state === "known" && p.value.kind === "array")
      record[prop] = JSON.stringify(p.value.elements.map((e) => e.kind === "string" && e.value));
  }
  return record;
}
