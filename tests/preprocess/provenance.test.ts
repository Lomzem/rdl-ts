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
