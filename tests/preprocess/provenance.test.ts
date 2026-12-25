import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { lookupOrigin, createProvenanceIndex, provenanceForRange } from "../../src/source/index.js";
import { preprocess } from "../../src/preprocess/index.js";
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
test("a range has the history of its start, without a read of what is inside", () => {
  const { units } = preprocess({
    files: [{ id: "main", text: "`define M a;\nreg {\n" + "`M x ".repeat(5_000) + "};" }],
    roots: ["main"],
  });
  const unit = units[0];
  assert(unit);
  let reads = 0;
  const origins = new Proxy(unit.origins, {
    get(target, key, receiver) {
      reads++;
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
  const start = unit.text.indexOf("reg");
  const whole = { start, end: unit.text.length };
  const history = provenanceForRange({ ...unit.provenance, origins }, "main", whole);
  expect(reads).toBeLessThan(100);
  expect(history).toMatchObject({ generated: true, range: { documentId: "main" } });
  expect(history.chain).toBeUndefined();
  const inside = { start: unit.text.indexOf("a;"), end: unit.text.length };
  expect(provenanceForRange(unit.provenance, "main", inside).chain).toHaveLength(2);
  expect(provenanceForRange(unit.provenance, "main", { start, end: start + 3 }).generated).toBe(
    false,
  );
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
