import { afterAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { removeFolders, Repository, temporaryFolder } from "./repository.js";

afterAll(removeFolders);
const folder = new Repository();
const lines = (...rows: readonly string[]) => `${rows.join("\n")}\n`;
const reg = (name: string, body = "field {} f;") => `reg { ${body} } ${name};\n`;
const top = (body: string, name = "top") => `addrmap ${name} {\n${body}};\n`;
function registers(before: string, after: string, width = 100, ...flags: readonly string[]) {
  folder.write("old.rdl", before);
  folder.write("new.rdl", after);
  const args = ["--registers", ...flags, "old.rdl", "new.rdl"];
  return folder.run("rdl-diff", args, { env: { COLUMNS: String(width) } });
}
const title = "registers in old.rdl → new.rdl";

test("shows one row for each component, the breaking ones first, and the totals", () => {
  const run = Array.from({ length: 1200 }, (_, i) => reg(`r${i}`));
  const before = [
    'reg { name="Mode"; desc="Old"; field {sw=rw; reset=1;} mode[3:0]; field {} old[9:8]; } ctrl;\n',
    reg("alarm", "field {} a[7:0]; field {sw=r;} b[15:8];"),
    reg("plain", "field {hw=r;} only;"),
    `regfile { ${reg("x")}${reg("y")} } gone @ 0x100;\n`,
    `regfile { ${reg("z")} } last @ 0x10000;\n`,
  ].join("");
  const after = [
    'reg { name="Modes"; desc="New"; field {sw=rw; reset=2;} mode[3:0]; field {} old[9:8]; field {} fresh[20:16]; } ctrl;\n',
    reg("alarm", "field {sw=r;} a[7:0]; field {sw=r; reset=3;} b[15:8];"),
    reg("other", "field {hw=r;} only;"),
    `regfile { ${reg("z")} } last @ 0x10000;\n`,
    `regfile { ${reg("p")}${reg("q")}${reg("s")} } more[2] @ 0x20000;\n`,
  ].join("");
  const { out, status } = registers(
    top(before + `regfile { ${run.join("")} } bank @ 0x1000;\n`),
    top(after + `regfile { ${reg("extra")}${run.join("")} } bank @ 0x1000;\n`),
  );
  expect(out).toBe(
    lines(
      title,
      "! ~ top.alarm            a: sw rw → r; b: reset none → 0x3",
      "! - top.gone             at 0x100, 2 registers",
      "! ~ top.bank.r0 … r1199  1,200 registers moved by +0x4",
      '  ~ top.ctrl             title "Mode" → "Modes", desc "Old" → "New"; mode: reset 0x1 → 0x2;',
      "                         +fresh[20:16]",
      "  ~ top.other ≈          name plain → other",
      "  + top.more[2]          at 0x20000, 3 registers",
      "  + top.bank.extra       at 0x1000",
      "1,211 components changed; 1,204 breaking; 1 behaviour; 1 renamed; 5 additive",
    ),
  );
  expect(status).toBe(0);
});

test("an added or removed address map stays visible next to another one", () => {
  const [one, two] = [top(reg("a"), "one"), top(reg("b"), "two")];
  const { out } = registers(one + two, top(reg("a", "field {} g[3:0];"), "one") + two);
  expect(out).toBe(lines(title, "! ~ one.a  +g[3:0]; -f[0]", "1 component changed; 1 breaking"));
  expect(registers(two, one + two).out).toBe(
    lines(title, "  + one  at 0x0, 1 register", "2 components changed; 2 additive"),
  );
});
test("text from a source cannot control the terminal", () => {
  const { out } = registers(
    top('desc="a";' + reg("x")),
    top('desc="\u001b[31m\u009b\u202e\n";' + reg("x")),
  );
  expect(out).toBe(
    lines(
      title,
      '  ~ top  desc "a" → "\\u001b[31m\\u{9b}\\u{202e}\\n"',
      "1 component changed; 1 documentation",
    ),
  );
  expect(registers('`include "\u001b[31m"\n', "").out).toBe(
    `${title}: not compared, old file, line 1: cannot read \\u{1b}[31m\n`,
  );
});
test("a long report in front of a text diff ends with the number of hidden rows", () => {
  const many = (body: string) =>
    top(Array.from({ length: 45 }, (_, i) => reg(`x${i}`, body)).join(""));
  folder.write("old.rdl", many("field {sw=rw;} f;"));
  folder.write("new.rdl", many("field {sw=r;} f;"));
  const report = folder.tool("old.rdl", "new.rdl").out.split("\n\n")[0]?.split("\n") ?? [];
  expect(report).toHaveLength(1 + 40 + 2);
  expect(report.slice(-2)).toEqual([
    "    … 5 more rows, 5 breaking",
    "45 components changed; 45 breaking",
  ]);
  expect(folder.tool("--registers", "old.rdl", "new.rdl").out.split("\n")).toHaveLength(1 + 45 + 2);
});
test("a comment has no effect on the registers, and equal files give no output", () => {
  const text = top(reg("a"));
  expect(registers(text, text + "// end\n").out).toBe(lines(title, "no register changes"));
  expect(registers(text, text).out).toBe("");
});
test("reads the includes next to each file", () => {
  const cycle = '`ifdef NEVER\n`include "reg.rdl"\n`endif\n';
  folder.write("a/top.rdl", '`include "parts/reg.rdl"\n' + top("q_t q;\n"));
  folder.write("b/top.rdl", '`include "parts/reg.rdl"\n' + top("q_t q;\n"));
  folder.write("a/parts/reg.rdl", '`include "width.rdl"\nreg q_t { field { sw=r; } f[`W]; };\n');
  folder.write("b/parts/reg.rdl", '`include "width.rdl"\nreg q_t { field { sw=r; } f[`W]; };\n');
  folder.write("a/parts/width.rdl", "`define W 8\n" + cycle);
  folder.write("b/parts/width.rdl", "`define W 4\n" + cycle);
  expect(folder.tool("--registers", "a/top.rdl", "b/top.rdl").out).toBe(
    lines(
      "registers in a/top.rdl → b/top.rdl",
      "! ~ top.q  f: bits [7:0] → [3:0]",
      "1 component changed; 1 breaking",
    ),
  );
});
const base = top(reg("a"));
test.each([
  ["a breaking change", base, top(reg("b", "field {} g;")), 3],
  ["another change", base, base.replace("};", reg("b") + "};"), 0],
  ["no change", base, base, 0],
  ["a file that does not compile", base, "addrmap {", 2],
  ["no address map", "", base, 2],
])("--exit-code for %s", (_, before, after, status) => {
  expect(registers(before, after, 80, "--exit-code").status).toBe(status);
});
test("compares pipes, a file with nothing, and a missing file", () => {
  folder.write("old.rdl", base);
  folder.write("new.rdl", base.replace(" a;", " b;"));
  const piped = "cat old.rdl | rdl-diff --exit-code /dev/stdin new.rdl";
  const temporary = temporaryFolder();
  const { status, out } = folder.shell(piped, { TMPDIR: temporary });
  expect(readdirSync(temporary).filter((name) => name.startsWith("rdl-diff-"))).toEqual([]);
  expect(status).toBe(0);
  expect(out).toContain("name a → b");
  expect(out).toMatch(/^-reg .* a;$[^]*^\+reg .* b;$/mu);
  expect(folder.tool("--registers", "/dev/null", "new.rdl").out).toContain(
    "+ top  at 0x0, 1 register",
  );
  const noFolder = folder.shell(piped, { TMPDIR: "/none" });
  expect(noFolder).toMatchObject({ status: 2, out: "" });
  expect(noFolder.errors).toMatch(/^rdl-diff: [^\n]*\n$/u);
  const missing = folder.tool("--exit-code", "none.rdl", "new.rdl");
  expect(missing).toEqual({ status: 2, out: "", errors: "rdl-diff: none.rdl does not exist\n" });
});

test("shows a breaking change in full, and each change with --registers", () => {
  const name = (end: string) => `signal_with_a_name_longer_than_forty_characters_${end}`;
  const wired = (end: string, text: string) =>
    top(
      `signal {} ${name("before")};\nsignal {} ${name("after")};\n` +
        `reg { desc="${text}"; field { swwe=${name(end)}; } f; } a;\n`,
    );
  const [before, after] = ["old ".repeat(40), "new ".repeat(40)];
  const { out } = registers(wired("before", before), wired("after", after), 2000);
  const wiring = `f: swwe top.${name("before")} → top.${name("after")}`;
  expect(out).toContain(`desc "${before}" → "${after}"`);
  expect(out).toContain(wiring);
  const short = folder.run("rdl-diff", ["old.rdl", "new.rdl"], { env: { COLUMNS: "2000" } }).out;
  expect(short).toContain(`desc changed; ${wiring}\n`);
});
test("a row in front of a text diff ends with the number of hidden field changes", () => {
  const fields = (reset: number, access: string) => {
    const others = Array.from({ length: 9 }, (_, i) => `field {sw=${access};} f${i};`);
    return top(reg("a", `field {reset=${reset};} first; ${others.join(" ")}`));
  };
  const { out } = registers(fields(0, "rw"), fields(1, "r"));
  expect(out).toContain("f8: sw rw → r");
  expect(out).not.toContain("more");
  const short = folder.tool("old.rdl", "new.rdl").out;
  expect(short.slice(0, short.indexOf("\n\n")).replaceAll(/\s+/gu, " ")).toEndWith(
    "f7: sw rw → r; … 2 more field changes, 1 breaking 1 component changed; 1 breaking",
  );
});
test("takes file names after --, and shows a name in an error without its control characters", () => {
  folder.write("--old.rdl", base);
  folder.write("new.rdl", base);
  expect(folder.tool("--registers", "--", "--old.rdl", "new.rdl")).toMatchObject({ status: 0 });
  expect(folder.tool("--old.rdl", "new.rdl").errors).toStartWith(
    "rdl-diff: Unknown option --old.rdl\n",
  );
  expect(folder.tool("evil\u001b[2J.rdl", "new.rdl").errors).toBe(
    "rdl-diff: evil\\u{1b}[2J.rdl does not exist\n",
  );
});
