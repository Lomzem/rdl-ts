import { describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { preprocess } from "../../src/preprocess/index.js";
import { DEFAULT_LIMITS, type Configuration, type ProjectInput } from "../../src/index.js";
const config: Configuration = { id: "default", roots: ["main"] };
function run(text: string, extra: Partial<ProjectInput> = {}, configuration = config) {
  return preprocess({ files: [{ id: "main", text }], ...configuration, ...extra });
}
describe("captured source preprocessing", () => {
  test("preserves untouched text and ignores macros in comments and strings", () => {
    const text = 'reg foo { desc="`UNKNOWN"; // `OTHER\n /* `OTHER */ };';
    const result = run(text);
    expect(result.complete).toBe(true);
    expect(unit(result).text).toBe(text);
    for (const span of unit(result).origins) {
      expect(span.generated).toBe(false);
      expect(text.slice(span.source.start, span.source.end)).toBe(text.slice(span.start, span.end));
    }
  });
  test("expands nested object/function macros with physical provenance", () => {
    const result = run(
      "`define WIDTH 8\n`define FIELD(n,w) field { fieldwidth=w; } n;\nreg R { `FIELD(data, (`WIDTH + 1)) };",
    );
    expect(result.complete).toBe(true);
    expect(unit(result).text).toContain("field { fieldwidth=(8 + 1); } data;");
    expect(
      unit(result).origins.some((span) => span.generated && (span.chain?.length ?? 0) >= 2),
    ).toBe(true);
  });
  test("supports defaults, concatenation and stringification", () => {
    const result = run(
      '`define MAKE(n,w=8) field { fieldwidth=w; desc=`"n`"; name="n"; } n``_f;\nreg R { `MAKE(data,) };',
    );
    expect(result.complete).toBe(true);
    expect(unit(result).text).toContain('fieldwidth=8; desc="data"; name="n"; } data_f;');
  });
  test("guards permit repeated and recursive inclusion", () => {
    const configuration: Configuration = {
      ...config,
      includes: [
        { from: "main", request: "a", to: "a" },
        { from: "a", request: "a", to: "a" },
      ],
    };
    const result = run(
      "",
      {
        files: [
          { id: "main", text: '`include "a"\n`include "a"\naddrmap top {};' },
          { id: "a", text: '`ifndef A\n`define A\n`include "a"\nreg R {};\n`endif\n' },
        ],
      },
      configuration,
    );
    expect(result.complete).toBe(true);
    expect(unit(result).text.match(/reg R/g)).toHaveLength(1);
    expect(
      unit(result).origins.some(
        (span) => span.source.documentId === "a" && span.chain?.[0]?.documentId === "main",
      ),
    ).toBe(true);
  });
  test("resets macros between roots", () => {
    const configuration = { ...config, roots: ["main", "second"] };
    const result = run(
      "",
      {
        files: [
          { id: "main", text: "`define A 1\n`A" },
          { id: "second", text: "`A" },
        ],
      },
      configuration,
    );
    expect(unit(result).text.trim()).toBe("1");
    expect(result.diagnostics.map((d) => d.code)).toContain("undefined-macro");
  });
  test("selects elsif without expanding inactive macros", () => {
    const result = run(
      "`define A\n`ifdef MISSING\n`UNKNOWN\n`elsif A\nreg R {};\n`else\nBAD\n`endif\n",
    );
    expect(result.complete).toBe(true);
    expect(unit(result).text).toContain("reg R");
    expect(unit(result).text).not.toContain("BAD");
  });
  test("logical line directives do not replace physical origins", () => {
    const text = '`line 100 "logical.rdl" 0\nreg R {};';
    const result = run(text);
    expect(result.complete).toBe(true);
    const range = unit(result).origins.find(
      (span) => !span.generated && text.slice(span.source.start, span.source.end).includes("reg R"),
    );
    assert(range);
    expect(range.source.documentId).toBe("main");
    expect(range.source.start).toBeGreaterThan(0);
    expect(range.logical).toEqual({ file: "logical.rdl", line: 100 });
  });
  test.each([
    ["`define A `A\n`A", "macro-recursion"],
    ["`define A(x,y) x+y\n`A(1)", "macro-arity"],
    ["`ifdef A\n", "unterminated-conditional"],
    ["`else\n", "conditional-order"],
    ["`ifdef A\n`else\n`else\n`endif\n", "conditional-order"],
    ['`include "missing"', "missing-include"],
    ['<% print "foo"; %>', "unsupported-perl"],
    ["`if X\nfoo\n`endif", "unsupported-if"],
  ])("reports incomplete processing: %s", (text, code) => {
    const result = run(text);
    expect(result.complete).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toContain(code);
  });
  test("limits what a small input can multiply into, but not the size of a supplied file", () => {
    const line = "// " + "x".repeat(5_000) + "\n";
    const steps = Array.from({ length: 12 }, (_, i) => i);
    const macros = steps.map((i) => "`define M" + (i + 1) + " `M" + i + " `M" + i + "\n").join("");
    const files = steps.map((i) => ({
      id: "f" + (i + 1),
      text: '`include "f' + i + '"\n`include "f' + i + '"\n',
    }));
    const includes = files.map(({ id }, i) => ({ from: id, request: "f" + i, to: "f" + i }));
    for (const limits of [undefined, { ...DEFAULT_LIMITS }]) {
      const large = run(line.repeat(500), { limits });
      expect(large.complete).toBe(true);
      expect(unit(large).text.length).toBe(line.length * 500);
      const bombs = [
        run("`define M0 " + "x".repeat(5_000) + "\n" + macros + "`M12", { limits }),
        preprocess({
          files: [{ id: "f0", text: line }, ...files],
          includes,
          roots: ["f12"],
          limits,
        }),
      ];
      for (const result of bombs) {
        expect(result.gaps.map((gap) => gap.code)).toEqual(["expansion-limit"]);
        expect(unit(result).text.length).toBeLessThanOrEqual(1_000_000 + line.length);
      }
    }
  });
  test("limits what a small input can make it read, but not what nested macros and guards need", () => {
    const levels = Array.from(
      { length: 30 },
      (_, i) => `\n\`define M${i + 1} \`D(\`M${i})\`D(\`M${i})`,
    );
    const double = (text: string) => "`define D(x)\n`define M0 " + text + levels.join("");
    for (const text of ["", "<%%>".repeat(75)]) {
      const result = run(double(text) + "\n`M30", { limits: { repeatedCharacters: 100_000 } });
      expect(result.gaps.at(-1)).toMatchObject({ code: "expansion-limit" });
      expect(result.diagnostics.length).toBeLessThan(10_000);
    }
    const field = "field { sw = rw; hw = r; } f; ";
    const call = `\`M3(${field.repeat(10)})\n`;
    const nested =
      "`define M0(x) x\n`define M1(x) `M0(x)\n`define M2(x) `M1(x)\n`define M3(x) `M2(x)\n";
    expect(run(nested + call.repeat(3_000)).complete).toBe(true);
  });
  test("a guarded header can be large and included by many files", () => {
    const line = 'reg c_t { name = "Common"; field { sw = rw; } value[31:0]; }; // text\n';
    for (const [size, users] of [
      [20_000, 1_000],
      [200_000, 100],
    ] as const) {
      const header = "`ifndef H\n`define H\n" + line.repeat(size / line.length) + "`endif\n";
      const ids = Array.from({ length: users }, (_, i) => "f" + i);
      const result = preprocess({
        files: [
          { id: "h", text: header },
          ...ids.map((id) => ({ id, text: '`include "h"\n' })),
          { id: "main", text: ids.map((id) => '`include "' + id + '"\n').join("") },
        ],
        includes: ids.flatMap((id) => [
          { from: id, request: "h", to: "h" },
          { from: "main", request: id, to: id },
        ]),
        roots: ["main"],
      });
      expect(result.gaps).toEqual([]);
    }
  });
  // In the next three tests, quadratic work exceeds the time limit of a test.
  test("reads a long macro definition once", () => {
    const count = 150_000;
    const result = run("`define F(a) " + "a##b \\\n".repeat(count) + "\n`F(x)");
    expect(result.gaps).toEqual([]);
    expect(unit(result).text.match(/xb/g)?.length).toBe(count);
  });
  test("reads a long macro parameter list once", () => {
    const names = Array.from({ length: 100_000 }, (_, i) => "p" + i);
    const result = run(`\`define F(${names.join()}) p0 p99999\n\`F(a${",b".repeat(99_999)})`);
    expect(result.gaps).toEqual([]);
    expect(unit(result).text.trim()).toBe("a b");
  });
  test.each([
    [
      "spaces that pastes remove",
      `\`define P(x) ${"x##".repeat(4_000)}a\n\`P(<%%>${" ".repeat(100_000)}<%%>)`,
    ],
    [
      "errors in a macro body that macros build",
      "`define MK(x) `define F(a,b) x\n" +
        [1, 2, 3].map((i) => `\`define R${i}(x) ${"x ".repeat(i < 3 ? 80 : 10)}\n`).join("") +
        "`MK(`R3(`R2(`R1(a##b))))\n`F(<,%%>)",
    ],
    ["calls that never end", "`define M(x) x\n" + "`M(".repeat(20_000)],
  ])("stops at one limit: %s", (_name, text) => {
    const result = run(text, { limits: { repeatedCharacters: 200_000 } });
    const codes = result.diagnostics.map((d) => d.code);
    expect(codes.indexOf("expansion-limit")).toBe(codes.length - 1);
    expect(codes.length).toBeLessThan(20_000);
  });
  test("a limit message names the limit to raise", () => {
    const text = "`define A 1234567890\n`define B\n`define C `B`B`B\n`A" + "`C".repeat(30);
    for (const [limits, name] of [
      [{ expandedCharacters: 8 }, "expandedCharacters"],
      [{ repeatedCharacters: 8 }, "repeatedCharacters"],
      [{ repeatedCharacters: 11 }, "repeatedCharacters"],
    ] as const) {
      const messages = run(text, { limits }).gaps.map((gap) => gap.message);
      expect(messages.length).toBe(1);
      expect(messages[0]).toContain("Raise " + name);
    }
  });
  test("caps include recursion and expanded output", () => {
    const configuration = { ...config, includes: [{ from: "main", request: "self", to: "main" }] };
    expect(
      run('`include "self"', { limits: { includeDepth: 16 } }, configuration).diagnostics.map(
        (d) => d.code,
      ),
    ).toContain("include-depth");
    expect(
      run("`define A 1234567890\n`A `A", { limits: { expandedCharacters: 8 } }).diagnostics.map(
        (d) => d.code,
      ),
    ).toContain("expansion-limit");
  });
});

test("nested calls to the same function macro expand arguments before substitution", () => {
  const result = run("`define ID(x) x\nreg R { field {} `ID(`ID(data)); };");
  expect(result.complete).toBe(true);
  expect(unit(result).text).toContain("field {} data;");
});
test("ordinary code can follow a conditional directive on its line", () => {
  const result = run("`define A\n`ifdef A reg R {}; `else BAD `endif\n");
  expect(result.complete).toBe(true);
  expect(unit(result).text).toContain("reg R {};");
  expect(unit(result).text).not.toContain("BAD");
});
test("macro strings retain URL slash sequences", () => {
  const result = run('`define URL "https://example.test/register"\nreg R { desc=`URL; };');
  expect(result.complete).toBe(true);
  expect(unit(result).text).toContain('"https://example.test/register"');
});
test("embedded Perl in comments still prevents complete preprocessing", () => {
  const result = run('// <% print "generated"; %>\naddrmap top {};');
  expect(result.complete).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("unsupported-perl");
});
test("function macros may generate include names", () => {
  const configuration = { ...config, includes: [{ from: "main", request: "a.rdl", to: "a" }] };
  const result = run(
    "",
    {
      files: [
        { id: "main", text: '`define FILE(x) `"x.rdl`"\n`include `FILE(a)\n' },
        { id: "a", text: "addrmap top {};" },
      ],
    },
    configuration,
  );
  expect(result.complete).toBe(true);
  expect(unit(result).text).toContain("addrmap top {};");
});
test("macro redefinition uses the later definition with a warning", () => {
  const result = run("`define A 1\n`define A 2\n`A");
  expect(result.complete).toBe(true);
  expect(unit(result).text.trim()).toBe("2");
  expect(result.diagnostics[0]?.severity).toBe("warning");
});
test("excessive nested argument calls return diagnostics rather than exhausting the call stack", () => {
  const result = run("`define ID(x) x\n" + "`ID(".repeat(200) + "a" + ")".repeat(200));
  expect(result.complete).toBe(false);
  expect(result.diagnostics.map((d) => d.code)).toContain("expansion-limit");
});

function unit(result: ReturnType<typeof preprocess>) {
  const u = result.units[0];
  assert(u);
  return u;
}
test("Perl delimiters precede SystemRDL strings and inactive conditional branches", () => {
  for (const text of [
    'addrmap top { desc="<% Perl code %>"; };',
    "`ifdef NEVER\n<% Perl code %>\n`endif\naddrmap top {};",
  ]) {
    const configuration = { id: "main", roots: ["main"] };
    const result = preprocess({ files: [{ id: "main", text }], ...configuration });
    expect(result.complete).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "unsupported-perl")).toBe(true);
  }
});
