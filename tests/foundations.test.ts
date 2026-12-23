import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import {
  createLineIndex,
  locateOffset,
  locateRange,
  offsetFromPosition,
  createProvenanceIndex,
  lookupOrigin,
  provenanceForRange,
  nullRecord,
} from "../src/source/index.js";
import { preprocess } from "../src/preprocess/index.js";
import { parseDocument, walkSyntax, documentOfNode, parseExpression } from "../src/syntax/index.js";
import {
  evaluateExpression,
  coerceValue,
  integerValue,
  collectExpressionReferences,
  type ExpressionContext,
} from "../src/values/index.js";
import {
  createMap,
  mapOfInstance,
  type Instance,
  type RegInstance,
  type FieldInstance,
} from "../src/map/index.js";

test("UTF-16 offsets round-trip through CR, LF and both halves of CRLF", () => {
  const text = "😀\r\nx\ry\n";
  const index = createLineIndex(text);
  for (let offset = 0; offset <= text.length; offset++) {
    const position = locateOffset(index, offset);
    assert(position);
    expect(offsetFromPosition(index, position)).toBe(offset);
  }
  expect(locateRange(index, "main", { start: 3, end: 8 })).toEqual({
    documentId: "main",
    start: { line: 0, column: 3 },
    end: { line: 3, column: 0 },
  });
  expect(offsetFromPosition(index, { line: 0, column: 4 })).toBeUndefined();
  expect(locateRange(index, "main", { start: 1, end: 9 })).toBeUndefined();
});
test("virtual includes map physical and logical offsets and retain macro provenance", () => {
  const text = '`line 20 "orig" 0\n`define MAKE(x,v=2) x ## _reg #x v\nstart\n`MAKE(ctrl,)\n';
  const output = preprocess({
    files: [
      { id: "main", text: '`include "lib"' },
      { id: "lib", text },
    ],
    roots: ["main"],
    includes: [{ from: "main", request: "lib", to: "lib" }],
  });
  expect(output.diagnostics).toEqual([]);
  const unit = output.units[0];
  assert(unit);
  expect(unit.text).toContain('ctrl_reg "ctrl" 2');
  for (let i = 0; i < unit.text.length; i++)
    expect(lookupOrigin(unit.provenance, i)).toEqual(
      unit.origins.find((o) => o.start <= i && i < o.end),
    );
  const start = unit.text.indexOf("start");
  const p = provenanceForRange(unit.provenance, "main", { start, end: start + 5 });
  expect(p.logical).toEqual({ file: "orig", line: 21 });
  expect(p.range).toEqual({
    documentId: "lib",
    start: text.indexOf("start"),
    end: text.indexOf("start") + 5,
  });
  const generated = lookupOrigin(unit.provenance, unit.text.indexOf("ctrl_reg"));
  assert(generated);
  expect(generated.generated).toBe(true);
  expect(generated.chain?.[0]?.documentId).toBe("main");
  expect(createProvenanceIndex([generated, generated])).toBeUndefined();
});
test("document expressions retain their physical ranges and can be evaluated directly", () => {
  const text =
    "addrmap top { external reg { field { posedge intr; } data[7:0]; } bank[2] @ longint'(1 + 2); };";
  const doc = parseDocument(text, "a");
  expect(doc.diagnostics).toEqual([]);
  const nodes = [...walkSyntax(doc)];
  for (const node of nodes) expect(documentOfNode(node)).toBe(doc);
  const bank = nodes.find((n) => n.kind === "instance" && n.name === "bank");
  assert(bank?.kind === "instance" && bank.address?.ast);
  expect(documentOfNode({ ...bank })).toBeUndefined();
  expect(bank.storage).toBe("external");
  expect(bank.address.ast.range).toEqual(bank.address.range);
  expect(evaluateExpression(bank.address.ast)).toEqual({ ok: true, value: integerValue(3n) });
  const intr = nodes.find((n) => n.kind === "assignment");
  expect(intr?.modifier).toBe("posedge");
  expect(parseExpression("1; reset=2")).toMatchObject({ ok: false });
});
function ast(text: string) {
  const parsed = parseExpression(text);
  assert(parsed.ok, text);
  return parsed.value;
}
function evaluate(text: string, ctx?: ExpressionContext) {
  return evaluateExpression(ast(text), ctx);
}
test("overflow is distinct from intentional truncation and casts preserve unsigned widths", () => {
  for (const text of ["4'h1f", "3'b1000", "2'd4", "true ? 4'h1f : 0"]) {
    expect(evaluate(text)).toMatchObject({
      ok: false,
      error: { code: "expression.literal-overflow" },
    });
  }
  for (const type of ["longint", "longint unsigned"])
    expect(evaluate(type + "'(8'hff)")).toEqual({ ok: true, value: integerValue(255n) });
  expect(evaluate("4'(8'hff)")).toEqual({ ok: true, value: integerValue(15n, 4) });
  expect(evaluate("boolean'(0)")).toEqual({ ok: true, value: { kind: "boolean", value: false } });
  expect(evaluate("bit'(true)")).toEqual({ ok: true, value: integerValue(1n, 1) });
  expect(evaluate("1 << 64'hffffffffffffffff")).toEqual({ ok: true, value: integerValue(0n) });
  for (const text of ["1000001'(1)", "{1000001{1'b1}}", "1000000'(3) ** ~1000000'(0)"]) {
    expect(evaluate(text)).toMatchObject({ ok: false, error: { code: "expression.resource" } });
  }
});
test("a base parameter keeps the derived value but hides derived members", () => {
  const v = evaluate("Derived'{constructor:1,toString:2,__proto__:3}");
  assert(v.ok && v.value.kind === "struct");
  expect(Object.getPrototypeOf(v.value.fields)).toBeNull();
  const base = coerceValue("Base", v.value, {
    isSubtype: (d, b) => d === "Derived" && b === "Base",
  });
  assert(base.ok && base.value.kind === "struct");
  expect(base.value.fields).toBe(v.value.fields);
  const ctx: ExpressionContext = {
    resolve: () => base.value,
    hasMember: (type, name) => type === "Base" && name === "constructor",
  };
  expect(evaluate("p.constructor", ctx)).toEqual({ ok: true, value: integerValue(1n) });
  expect(evaluate("p.__proto__", ctx)).toMatchObject({
    ok: false,
    error: { code: "expression.name" },
  });
  const text = "S'{data:a.b[IDX]->reset, mode:E::M}";
  expect(
    collectExpressionReferences(ast(text)).map((r) => text.slice(r.range.start, r.range.end)),
  ).toEqual(["S", "data", "a", "b", "IDX", "reset", "mode", "E", "M"]);
});
test("address hits select array elements and all aliases without enumerating array dimensions", () => {
  const common = {
    external: false,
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
    regWidth: 32n,
    accessWidth: 32n,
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
  expect(mapOfInstance(data)).toBe(map);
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
  const second = other.find("top.bank.ctrl");
  assert(second);
  expect(mapOfInstance(ctrl)).toBe(map);
  expect(mapOfInstance(second)).toBe(other);
  expect(other.parentOf(ctrl)).toBeUndefined();
});

test("nested unary chains reach the evaluation depth limit without exhausting the parser stack", () => {
  const text = ("!".repeat(64) + "(").repeat(20) + "1" + ")".repeat(20);
  expect(evaluate(text)).toMatchObject({ ok: false, error: { code: "expression.resource" } });
  expect(parseExpression("1+1").ok).toBe(true);
});

test("nested macro arguments retain one copy of each definition in the expansion chain", () => {
  const definitions = Array.from(
    { length: 14 },
    (_, i) => "`define M" + i + "(x) " + (i === 13 ? "x" : "`M" + (i + 1) + "(x)"),
  );
  const text = definitions.join("\n") + "\n`M0(a)";
  const output = preprocess({ files: [{ id: "main", text }], roots: ["main"] });
  const origin = output.units[0]?.origins.at(-1);
  assert(origin?.chain);
  const sources = origin.chain
    .map((r) => text.slice(r.start, r.end))
    .filter((line) => line.startsWith("`define"));
  expect(sources).toEqual(definitions);
});
