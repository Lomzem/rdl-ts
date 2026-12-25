import assert from "node:assert/strict";
import { createMap } from "../../src/map/index.js";
import { expect, test } from "bun:test";
import { compile } from "../../src/project/index.js";
import { toJson, toCHeader, toMarkdown } from "../../src/export/index.js";
import type { Result } from "../../src/source/index.js";
function unwrap<T>(r: Result<T, unknown>) {
  if (!r.ok) throw new Error("Expected success");
  return r.value;
}
function mapOf(text: string) {
  const a = compile(text);
  if (a.status === "failed") throw new Error("Expected a map");
  return a.map;
}
const source =
  'enum State {idle=0;busy=1;};addrmap top #(longint N=2){reg Word {field {desc="Go | stop";encode=State;sw=r;} mode[7:4]=1;};Word ctrl[N] @0x100 +=8;Word CTRL @0x110;alias CTRL Word mirror @0x110;};';
test("JSON is stable, sorted and safe to stringify with decimal and hexadecimal integers", () => {
  const map = mapOf(source);
  const ir = toJson(map);
  expect(ir.schemaVersion).toBe(1);
  expect(ir.complete).toBe(true);
  const root = ir.roots[0];
  expect(root?.parameters.N).toMatchObject({ kind: "integer", value: "2" });
  expect(root?.children.map((n) => n.name)).toEqual(["CTRL", "ctrl", "mirror"]);
  expect(root?.children[1]).toMatchObject({
    address: "256",
    size: "4",
    dimensions: ["2"],
    stride: "8",
    occupiedSize: "12",
    external: false,
    virtual: false,
  });
  expect(root?.children[1]?.children[0]).toMatchObject({
    msb: 7,
    lsb: 4,
    width: 4,
    reset: "1",
    enums: {
      State: {
        members: [
          { name: "idle", value: "0" },
          { name: "busy", value: "1" },
        ],
      },
    },
  });
  expect(root?.children[2]?.aliasTarget).toBe("top.CTRL");
  expect(JSON.stringify(ir)).toBe(JSON.stringify(toJson(mapOf(source))));
  expect(toJson(map, { radix: 16 }).roots[0]?.children[1]?.address).toBe("0x100");
});
test("JSON gives the value and the width of a number", () => {
  const source = "addrmap top {reg {regwidth=64;field {reset=64'h1;} f[64];} ctrl;};";
  const field = toJson(mapOf(source)).roots[0]?.children[0]?.children[0];
  expect(field?.properties.reset).toMatchObject({
    value: { kind: "integer", value: "1", width: 64 },
  });
  expect(JSON.stringify(field)).not.toContain("sized");
});
test("incomplete maps only allow JSON export", () => {
  const map = mapOf("addrmap top {reg {field {desc=1;} f;} ctrl;};");
  expect(toJson(map).complete).toBe(false);
  for (const result of [toCHeader(map), toMarkdown(map)])
    expect(result).toMatchObject({ ok: false, error: { code: "export.incomplete-map" } });
});
test("C identifiers stay unique for case collisions, alias views and hostile prefixes", () => {
  const map = mapOf(source);
  const header = unwrap(toCHeader(map, { prefix: "42-ctrl" }));
  expect(header).toContain("_COUNT 0x2ULL");
  expect(header).toContain("_STRIDE 0x8ULL");
  expect(header).toContain("_SHIFT 0x4ULL");
  expect(header).toContain("_WIDTH 0x4ULL");
  expect(header).toContain("_MASK 0xf0ULL");
  const names = header
    .split("\n")
    .filter((line) => line.startsWith("#define "))
    .map((line) => line.split(" ")[1] ?? "");
  expect(names.filter((n) => n.endsWith("_OFFSET"))).toHaveLength(3);
  expect(new Set(names).size).toBe(names.length);
  for (const key of names) expect(key).toMatch(/^[A-Z][A-Z0-9_]{0,62}$/u);
  expect(unwrap(toCHeader(map, { prefix: "42-ctrl" }))).toBe(header);
});
test("wide fields use portable 64-bit words", () => {
  const map = mapOf("addrmap top {reg {regwidth=128;field {} bits[95:32];} ctrl;};");
  const header = unwrap(toCHeader(map));
  expect(header).toContain("_MASK_WORD_0 0xffffffff00000000ULL");
  expect(header).toContain("_MASK_WORD_1 0xffffffffULL");
});
test("Markdown escapes descriptions and renders bit positions, access, resets and enum values", () => {
  const doc = unwrap(toMarkdown(mapOf(source)));
  expect(doc).toContain("| 0x100 | top.ctrl[2] |");
  expect(doc).toContain("| 7:4 | mode | r | rw | 0x1 | Go \\| stop |");
  expect(doc).toContain("## Enum State");
  expect(doc).toContain("| busy | 0x1 |");
});
test("msb0 maps convert single-bit and multi-bit positions to C shifts", () => {
  const map = mapOf("addrmap top {msb0;reg {field {} first;field {} nextbits[4];} ctrl;};");
  const header = unwrap(toCHeader(map));
  expect(header).toContain("_FIRST_SHIFT 0x0ULL");
  expect(header).toContain("_NEXTBITS_SHIFT 0x1ULL");
});
test("a register with its own bit order keeps it in C shifts", () => {
  const map = mapOf("addrmap top {reg {field {} a[7:4];} low;reg {field {} b[0:3];} high;};");
  const header = unwrap(toCHeader(map));
  expect(header).toContain("LOW_A_SHIFT 0x4ULL");
  expect(header).toContain("HIGH_B_SHIFT 0x1cULL");
});
test("a top-level enum remains in JSON even without a field encoding", () => {
  const map = mapOf("enum E {item=1;};addrmap top #(E P=E::item){reg {field{} f;} ctrl;};");
  expect(toJson(map).roots[0]?.enums.E).toMatchObject({
    name: "E",
    members: [{ name: "item", value: "1" }],
  });
});

test("long names share one unique stem across each register and field's macros", () => {
  const map = mapOf(
    "addrmap top {reg {regwidth=128;field {} lo[7:0];field {} hi[127:8];} ctrl[2];};",
  );
  const header = unwrap(toCHeader(map, { prefix: "long".repeat(20) }));
  const names = Array.from(header.matchAll(/^#define (\w+) 0x/gmu), (m) => m[1] ?? "");
  for (const name of names) expect(name.length).toBeLessThanOrEqual(63);
  expect(new Set(names).size).toBe(names.length);
  for (const group of [
    ["OFFSET", "COUNT", "STRIDE"],
    ["SHIFT", "WIDTH", "MASK"],
    ["SHIFT", "WIDTH", "MASK_WORD_0", "MASK_WORD_1"],
  ]) {
    const suffix = "_" + group.at(-1);
    const name = names.find((n) => n.endsWith(suffix));
    assert(name);
    const stem = name.slice(0, -suffix.length);
    for (const key of group) expect(names).toContain(stem + "_" + key);
  }
  expect(header).toContain("_MASK_WORD_0 0xffffffffffffff00ULL");
  expect(header).toContain("_MASK_WORD_1 0xffffffffffffffffULL");
});

test("direct maps with invalid field dimensions return export.range", () => {
  const map = mapOf("addrmap top {reg {field {} data;} ctrl;};");
  const [reg] = map.registers();
  const [field] = map.fields();
  assert(reg && field);
  for (const key of ["lsb", "width"]) {
    for (const value of [NaN, Infinity, -1, 1.5]) {
      const root = { ...reg, children: [{ ...field, [key]: value }] };
      const result = toCHeader(createMap({ complete: true, roots: [root] }));
      expect(result).toMatchObject({ ok: false, error: { code: "export.range" } });
    }
  }
});
