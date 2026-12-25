import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as fc from "fast-check";
import { compile, parseDocument, type Diagnostic } from "../../src/index.js";
import { parseExpression } from "../../src/syntax/index.js";

const FIXTURES = new URL("../fixtures/", import.meta.url);
const LIBRARY =
  "// The library is longer than each file that includes it in the truncation cases.\nreg word { field { reset = 1; } value[8]; };\n";
const valid = [
  ...readdirSync(FIXTURES).map((name) => readFileSync(new URL(name, FIXTURES), "utf8")),
  '`include "lib"\n`define WIDTH(n) [n - 1:0]\n`ifdef NONE\nbroken {\n`endif\naddrmap top {\n  word first @ 0x0;\n  reg { field {} f`WIDTH(8); } second; // last\n};\n',
  'enum state { idle = 0 { name = "Idle"; }; busy = 1; };\nstruct pair { bit left; string right; };\nproperty mark { type = pair; component = reg | field; };\nreg word #(longint W = 1) { field { reset = 1; encode = state; } f[W]; mark = pair\'{left: 1, right: "x"}; };\naddrmap top #(longint N = 2) { word #(.W(2)) ctl[N] @ 0x10 += 8; };\n',
];

function checkRanges(value: unknown, files: Readonly<Record<string, string>>) {
  const pending = [value],
    seen = new Set<unknown>();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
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
function compileWithLibrary(text: string) {
  return compile(text, { includes: { lib: LIBRARY } });
}
function check(text: string) {
  checkRanges(parseDocument(text, "main.rdl"), { "main.rdl": text });
  const analysis = compileWithLibrary(text);
  const roots = analysis.status === "failed" ? [] : analysis.map.roots;
  checkRanges([analysis, roots], { "main.rdl": text, lib: LIBRARY });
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
  ["an include", 'addrmap top {\n`include "lib"\n'],
  ["an unselected branch", "addrmap top {\n`ifdef NONE\n};\n`endif"],
])("input truncated after %s reports the end of the file", (_, text) => {
  const end = [text.length, text.length];
  expect(positions(compileWithLibrary(text).diagnostics, "syntax.parse")).toContainEqual(end);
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
test.each(['addrmap top { name = ^"abc', "addrmap top { reg { field {} f[^"])(
  "a value cut off by the end of the file is one syntax error where it is absent: %s",
  (marked) => {
    const gap = marked.indexOf("^");
    const { diagnostics } = parseDocument(marked.replace("^", ""));
    expect(positions(diagnostics, "syntax.parse")).toEqual([[gap, gap]]);
  },
);
test.each(valid)("each truncated source finishes with every range inside its file: %#", (text) => {
  assert.equal(compileWithLibrary(text).status, "valid");
  for (let end = 0; end <= text.length; end++) check(text.slice(0, end));
});
test("corrupted sources finish with every range inside their files", async () => {
  const junk = fc.constantFrom(
    ..."{ } ( ) [ ] ; = @ , \" ' ` /* :: -> <% `endif \0 \ud800".split(" "),
    "",
  );
  const change = fc.record({ at: fc.nat(), remove: fc.nat(12), insert: junk });
  const changes = fc.array(change, { minLength: 1, maxLength: 4 });
  await fc.assert(
    fc.property(fc.constantFrom(...valid), changes, (source, edits) => {
      let text = source;
      for (const { at, remove, insert } of edits) {
        const start = at % (text.length + 1);
        text = text.slice(0, start) + insert + text.slice(start + remove);
      }
      check(text);
    }),
    { seed: 5202, numRuns: 500 },
  );
});
test("a missing symbol is data and not only a part of the message", () => {
  const text = "addrmap top { reg { field {} f } ctl; ";
  const { diagnostics } = parseDocument(text);
  expect(diagnostics.map((d) => [d.expected, d.range?.start])).toEqual([
    [";", text.indexOf("} ctl")],
    ["}", text.length],
  ]);
  expect(parseDocument("addrmap top { name = ; };").diagnostics[0]?.expected).toBeUndefined();
});
test.each([
  ["in the same statement", "reg { field { foo ^} f; } a;", "property.unknown"],
  ["for a name that it declares", "reg = word ^{ field {} f; }; word a;", "instance.type"],
  ["for the component around it", "regfile { reg #^; } a;", "component.empty"],
])("a syntax error is the cause of an error %s", (_, marked, code) => {
  const map = (body: string) => `addrmap top { ${body} reg { bar; field {} f; } last; };`;
  const text = map(marked.replace("^", ""));
  const { diagnostics } = compile(text);
  const reason = diagnostics.find((d) => d.range?.start === map(marked).indexOf("^"));
  assert(reason);
  expect(reason.phase).toBe("syntax");
  const caused = diagnostics.filter((d) => d.code === code && !d.message.includes("bar"));
  expect(caused.map((d) => d.cause)).toContainEqual(reason.range);
  expect(diagnostics.find((d) => d.message.includes("bar"))?.cause).toBeUndefined();
});
test("a syntax error is the cause only for names that its statement declares", () => {
  const { diagnostics } = compile(
    "addrmap top { reg { field {} f } a; reg { field { f; } g; } b; a.f->sw=r; };",
  );
  expect(diagnostics.map(({ code, cause }) => [code, cause !== undefined])).toEqual([
    ["syntax.parse", false],
    ["property.unknown", false],
  ]);
});
test("a string without an end is the cause for all that it hides", () => {
  const text = 'addrmap top { a.f->sw=r; desc="abc; reg { field {} f; } a; };';
  const { diagnostics } = compile(text);
  const reason = text.indexOf('"');
  const causes = diagnostics.flatMap(({ code, cause }) => (cause ? [[code, cause.start]] : []));
  expect(causes).toEqual([
    ["component.empty", reason],
    ["reference.missing", reason],
  ]);
});
test("a source without a statement is empty, and one without an address map has no top", () => {
  const codes = (text: string) => compile(text).diagnostics.map((d) => d.code);
  for (const text of ["", " // comment\n", "`define A 1\n"])
    expect(codes(text)).toEqual(["source.empty"]);
  expect(codes("reg word { field {} f; };")).toEqual(["top.missing"]);
});
