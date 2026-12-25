import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { compile, type RegisterMap } from "../../src/index.js";

const spec = fc.record({
  size: fc.constantFrom(1, 2, 4, 8),
  count: fc.integer({ min: 1, max: 4 }),
  padding: fc.nat(6),
  alignment: fc.constantFrom(1, 2, 4, 8, 16),
  offset: fc.option(fc.nat(48)),
  sw: fc.constantFrom("rw", "r", "w", "w1"),
  alias: fc.constantFrom("none", "same", "other", "missing"),
});
type Spec = typeof spec extends fc.Arbitrary<infer T> ? T : never;
interface Region {
  name: string;
  start: number;
  end: number;
  primary?: string;
  sw: string;
}
function design(items: Spec[], valid: boolean) {
  const regions: Region[] = [];
  const elements: { path: string; start: number; end: number }[] = [];
  let declarations = "",
    body = "",
    previous = 0,
    end = 0;
  for (const [i, item] of items.entries()) {
    const { size, count, padding, alignment, alias, sw } = item;
    const stride = size + padding,
      name = "ctrl" + i,
      type = "Word" + i;
    declarations += `reg ${type} {regwidth=${size * 8};field {sw=${sw};} data;};\n`;
    const array = count === 1 ? "" : `[${count}]`;
    const aligned = item.offset === null;
    const boundary = Math.max(size, alignment);
    const start = aligned
      ? Math.ceil(previous / boundary) * boundary
      : (item.offset ?? 0) + (valid ? end : 0);
    const step = count === 1 ? "" : " += " + stride;
    const placement = aligned ? step + " %= " + alignment : "@ " + start + step;
    body += `${type} ${name}${array} ${placement};\n`;
    const last = start + stride * (count - 1) + size;
    regions.push({ name, sw, start, end: last });
    previous = last;
    end = Math.max(end, last);
    for (let j = 0; j < count; j++) {
      const address = start + j * stride;
      elements.push({
        path: "top." + name + (count === 1 ? "" : `[${j}]`),
        start: address,
        end: address + size,
      });
    }
    if (alias === "none" || count !== 1) continue;
    const primary = alias === "missing" && !valid ? "missing" : name;
    const other = valid ? end : padding;
    const address = alias === "other" ? other : start;
    const mirror = "mirror" + i;
    body += `alias ${primary} ${type} ${mirror} @${address};\n`;
    regions.push({ name: mirror, sw, primary, start: address, end: address + size });
    elements.push({ path: "top." + mirror, start: address, end: address + size });
    previous = address + size;
    end = Math.max(end, previous);
  }
  return { text: declarations + "addrmap top {" + body + "};", regions, elements, end };
}
function conflicts(regions: Region[]) {
  const pairs: string[] = [];
  for (const [i, a] of regions.entries()) {
    for (const b of regions.slice(i + 1)) {
      if (a.primary === b.name || b.primary === a.name) continue;
      const access = [a.sw, b.sw];
      if (access.includes("r") && (access.includes("w") || access.includes("w1"))) continue;
      if (a.start < b.end && b.start < a.end) pairs.push([a.name, b.name].sort().join(","));
    }
  }
  return pairs.sort();
}
const items = fc.array(spec, { minLength: 1, maxLength: 7 });
test("address diagnostics identify every illegal pair, excluding aliases and complementary access", () => {
  return fc.assert(
    fc.property(items, fc.boolean(), (inputs, valid) => {
      const { text, regions } = design(inputs, valid);
      const report = compile(text);
      if (valid) assert(report.status === "valid", text);
      const known = new Set(["address.overlap", "alias.target", "address.tool-dependent"]);
      assert(
        report.diagnostics.every((d) => known.has(d.code)),
        text,
      );
      const actual: string[] = [];
      for (const d of report.diagnostics) {
        if (d.code === "address.overlap")
          actual.push((d.message.match(/(?:ctrl|mirror)\d+/gu) ?? []).sort().join(","));
      }
      assert.equal(
        report.diagnostics.some((d) => d.code === "alias.target"),
        regions.some((r) => r.primary === "missing"),
      );
      assert.deepEqual(actual.sort(), conflicts(regions), text);
    }),
    { seed: 5301, numRuns: 200 },
  );
});

function scan(map: RegisterMap, { elements, end }: ReturnType<typeof design>) {
  assert.equal(map.find("top")?.path, "top");
  for (const { path, start } of elements) {
    const reg = map.find(path);
    assert(reg?.kind === "reg" && reg.path === path && reg.address === BigInt(start));
    assert.equal(map.find(path + ".data")?.path, path + ".data");
  }
  for (let address = 0; address <= end; address++) {
    const paths = elements.filter((e) => e.start <= address && address < e.end).map((e) => e.path);
    if (address < end) paths.push("top");
    assert.deepEqual(
      map.at(BigInt(address)).map((hit) => hit.instance.path),
      paths.sort(),
    );
  }
}
test("lookup matches a byte scan of all registers, array elements, holes and aliases", () => {
  return fc.assert(
    fc.property(items, (inputs) => {
      const model = design(inputs, true);
      const report = compile(model.text);
      assert(report.status === "valid", JSON.stringify(report.diagnostics));
      scan(report.map, model);
    }),
    { seed: 5302 },
  );
});

test("dense collisions report at most 10,000 overlaps and a gap", () => {
  const body = Array.from({ length: 142 }, (_, i) => "Word ctrl" + i + " @0;").join("");
  const report = compile("reg Word {field {} data;};addrmap top {" + body + "};");
  assert(report.status === "partial");
  assert.equal(report.diagnostics.filter((d) => d.code === "address.overlap").length, 10_000);
  assert.deepEqual(
    report.gaps.map((gap) => gap.code),
    ["resource.overlaps"],
  );
});
