import { expect, test } from "bun:test";
import { compile } from "../../src/index.js";
import assert from "node:assert/strict";
import { nullRecord } from "../../src/source/index.js";
import {
  createMap,
  mapOfInstance,
  type Instance,
  type RegInstance,
  type FieldInstance,
} from "../../src/map/index.js";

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
