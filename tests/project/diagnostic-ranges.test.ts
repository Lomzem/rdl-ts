import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as fc from "fast-check";
import { compile, parseDocument, parseExpression, type Diagnostic } from "../../src/index.js";

const FIXTURES = new URL("../fixtures/", import.meta.url);
const LIBRARY = "reg word { field { reset = 1; } value[8]; };\n";
const valid = [
  ...readdirSync(FIXTURES).map((name) => readFileSync(new URL(name, FIXTURES), "utf8")),
  '`include "lib"\n`define WIDTH(n) [n - 1:0]\n`ifdef NONE\nbroken {\n`endif\naddrmap top {\n  word first @ 0x0;\n  reg { field {} f`WIDTH(8); } second; // last\n};\n',
  'enum state { idle = 0 { name = "Idle"; }; busy = 1; };\nstruct pair { bit left; string right; };\nproperty mark { type = pair; component = reg | field; };\nreg word #(longint W = 1) { field { reset = 1; encode = state; } f[W]; mark = pair\'{left: 1, right: "x"}; };\naddrmap top #(longint N = 2) { word #(.W(2)) ctl[N] @ 0x10 += 8; };\n',
];

/** Finds every range in a result, including the ranges inside provenance and expressions. */
function checkRanges(value: unknown, files: Readonly<Record<string, string>>) {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object") continue;
    if ("documentId" in item && "start" in item && "end" in item) {
      const { documentId, start, end } = item;
      assert(
        typeof documentId === "string" && typeof start === "number" && typeof end === "number",
      );
      const length = files[documentId]?.length ?? -1;
      assert(0 <= start && start <= end && end <= length, JSON.stringify({ range: item, length }));
    }
    for (const child of Object.values(item)) pending.push(child);
  }
}
function check(text: string) {
  checkRanges(parseDocument(text, "main.rdl"), { "main.rdl": text });
  const { diagnostics, ...analysis } = compile(text, { includes: { lib: LIBRARY } });
  const gaps = "gaps" in analysis ? analysis.gaps : [];
  checkRanges([diagnostics, gaps], { "main.rdl": text, lib: LIBRARY });
  const expression = parseExpression(text);
  if (!expression.ok) checkRanges(expression.error, { expression: text });
}
function positions(diagnostics: readonly Diagnostic[], code: string) {
  return diagnostics.filter((d) => d.code === code).map((d) => [d.range?.start, d.range?.end]);
}

test.each([
  ["an open component", "addrmap top {"],
  ["an open field list and trailing trivia", "addrmap top { reg { field {} f; } ctl; // end\n  "],
  ["a missing expression", "addrmap top { name = "],
  ["an empty enumeration", "enum state {"],
  ["an open parameter list", "reg #("],
  ["an open macro expansion", "`define OPEN addrmap top_with_a_long_name {\n`OPEN"],
  ["an unselected branch", "addrmap top {\n`ifdef NONE\n};\n`endif"],
])("truncated input reports %s at the end of the file", (_, text) => {
  const end = [text.length, text.length];
  expect(positions(compile(text).diagnostics, "syntax.parse")).toContainEqual(end);
});
test("a truncated include reports the end of the including file", () => {
  const text = 'addrmap top {\n`include "lib"\n';
  const { diagnostics } = compile(text, {
    includes: { lib: "reg { field {} f; } ctl;\n// long\n" },
  });
  expect(diagnostics.find((d) => d.code === "syntax.parse")?.range).toEqual({
    documentId: "main.rdl",
    start: text.length,
    end: text.length,
  });
});
test.each([
  ["property", "addrmap top { reg { field { reset = ^; } f; } ctl; };"],
  ["bit range", "addrmap top { reg { field {} f[^]; } ctl; };"],
  ["address", "reg word { field {} f; }; addrmap top { word ctl @ ^; };"],
])("a missing %s expression reports the gap it leaves", (_, marked) => {
  const gap = marked.indexOf("^");
  const { diagnostics } = parseDocument(marked.replace("^", ""));
  expect(positions(diagnostics, "syntax.expression")).toContainEqual([gap, gap]);
});
test("every truncation of a valid source reports ranges inside its files", () => {
  for (const text of valid) {
    assert.equal(compile(text, { includes: { lib: LIBRARY } }).status, "valid");
    for (let end = 0; end <= text.length; end++) check(text.slice(0, end));
  }
});
test("corrupted sources report ranges inside their files", () => {
  const junk = fc.constantFrom(
    "",
    "{",
    "}",
    "(",
    ")",
    "[",
    "]",
    ";",
    "=",
    "@",
    ",",
    '"',
    "'",
    "`",
    "/*",
    "::",
    "->",
    "<%",
    "`endif",
    "\0",
    "\ud800",
  );
  const change = fc.record({ at: fc.nat(), remove: fc.nat(12), insert: junk });
  return fc.assert(
    fc.property(
      fc.constantFrom(...valid),
      fc.array(change, { minLength: 1, maxLength: 4 }),
      (source, changes) => {
        let text = source;
        for (const { at, remove, insert } of changes) {
          const start = at % (text.length + 1);
          text = text.slice(0, start) + insert + text.slice(start + remove);
        }
        check(text);
      },
    ),
    { seed: 5202, numRuns: 500 },
  );
});
