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
/** The `%=` and the `@` of each instance, as `16 @`. */
function placesOf(roots: readonly Instance[]) {
  const map = createMap({ roots, complete: true });
  return Object.fromEntries(
    [...map.walk()].flatMap((node) => {
      if (!("address" in node)) return [];
      const at = node.explicitAddress ? "@" : "";
      return [[node.path.slice("top.".length), `${node.alignment ?? ""} ${at}`.trim()]];
    }),
  );
}
test("an instance tells its own alignment and whether the source gives its address", () => {
  const text = `\`define AT @0x400
    \`define ALIGN(n) %= n
    reg R {field {} f;};
    regfile G #(longint unsigned A = 8, longint unsigned P = 64) {
      alignment = 4; R plain; R aligned %= A; R at @P; R list[2] += 8 %= (A * 2);
    };
    addrmap top {
      R none; R sized %= 8'd64; R grouped %= (64); R macro \`ALIGN(32); R fixed \`AT;
      R zero[2] @0x500 += 8, after; G g; G #(.A(32), .P(0x100)) h %= 0x200;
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
    zero: "@",
    after: "",
    m: "@",
    "m.v": "@",
    "m.next_v": "",
    g: "",
    "g.plain": "",
    "g.aligned": "8",
    "g.at": "@",
    "g.list": "16",
    h: "512",
    "h.plain": "",
    "h.aligned": "32",
    "h.at": "@",
    "h.list": "64",
  };
  expect(placesOf(roots)).toEqual(expected);
  expect(placesOf(structuredClone(roots))).toEqual(expected);
  expect(report.map.find("top.h.list[1]")).toMatchObject({
    alignment: 64n,
    explicitAddress: false,
  });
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
