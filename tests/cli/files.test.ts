import { beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { Repository, temporaryFolder } from "./repository.js";

let folder: Repository;
beforeAll(() => {
  folder = new Repository();
});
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
      '  ~ top.ctrl             mode: reset 0x1 → 0x2; +fresh[20:16]; title "Mode" → "Modes",',
      '                         desc "Old" → "New"',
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
test("a map inside another one is in the report only one time", () => {
  const maps = (reset: number) =>
    top(reg("a", `field { reset=${reset}; } f;`), "inner") +
    top("inner i;\n", "outer") +
    top(reg("b"));
  expect(registers(maps(0), maps(1)).out).toBe(
    lines(title, "  ~ outer.i.a  f: reset 0x0 → 0x1", "1 component changed; 1 behaviour"),
  );
});
test("tells an access width from a width, and entries from their width", () => {
  const design = (access: number, entries: number, width: number) =>
    top(
      `reg { regwidth=32; accesswidth=${access}; field {} f; } a;\n` +
        `external mem { mementries=${entries}; memwidth=${width}; } m @ 0x100;\n`,
    );
  const { out } = registers(design(32, 16, 32), design(16, 32, 64), 200);
  expect(out).toContain(" access width 32 → 16");
  expect(out).toContain(" entries 16 → 32");
  expect(out).toContain(" entry width 32 → 64");
});
test("a file for an include says what it needs", () => {
  const needs = "it has no address map, so it needs the file that includes it";
  for (const text of [reg("a"), "reg r { field {} f; };\n", "field {} f; sw = r;\n"])
    expect(registers("", text).out).toBe(`${title}: not compared, old file, ${needs}\n`);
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
  folder.write("x\u001b[2J.rdl", top(reg("y")));
  expect(folder.tool("--registers", "old.rdl", "x\u001b[2J.rdl").out).toStartWith(
    "registers in old.rdl → x\\u{1b}[2J.rdl\n",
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
  const run = (env: Record<string, string>) =>
    folder.run("rdl-diff", ["old.rdl", "new.rdl"], { env }).out;
  const report = run({}).split("\n\n")[0]?.split("\n") ?? [];
  expect(report).toHaveLength(1 + 40 + 2);
  expect(report.slice(-2)).toEqual([
    "    … 5 more rows, 5 breaking",
    "45 components changed; 45 breaking",
  ]);
  folder.git("config", "color.diff", "always");
  const colored = run({});
  folder.git("config", "--unset", "color.diff");
  expect(colored).toContain("\n    … 5 more rows, \u001b[1;31m5 breaking\u001b[m\n");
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
test("--exit-code has the same status if a pager closes early", () => {
  // The report must be larger than a pipe, so that the program cannot write all of it before that.
  const many = (access: string) =>
    top(Array.from({ length: 3000 }, (_, i) => reg(`x${i}`, `field {sw=${access};} f;`)).join(""));
  folder.write("old.rdl", many("rw"));
  folder.write("new.rdl", many("r"));
  const compare = "rdl-diff --registers --exit-code old.rdl new.rdl";
  expect(folder.shell(`{ ${compare}; echo $? >&2; } | true`)).toEqual({
    status: 0,
    out: "",
    errors: "3\n",
  });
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
  expect(short).toContain(`${wiring}; desc changed\n`);
});
test("a row in front of a text diff ends with the number of hidden changes", () => {
  const fields = (reset: number, access: string) => {
    const others = Array.from({ length: 9 }, (_, i) => `field {sw=${access};} f${i};`);
    return top(reg("a", `field {reset=${reset};} first; ${others.join(" ")}`));
  };
  const { out } = registers(fields(0, "rw"), fields(1, "r"));
  expect(out).toContain("f8: sw rw → r");
  expect(out).not.toContain("more");
  const short = folder.tool("old.rdl", "new.rdl").out;
  expect(short.slice(0, short.indexOf("\n\n")).replaceAll(/\s+/gu, " ")).toEndWith(
    "f7: sw rw → r; … 2 more changes, 1 breaking 1 component changed; 1 breaking",
  );
});
test("orders rows, changes and fields by severity", () => {
  const version = (isNew: boolean) => {
    const pick = (before: string, after: string) => (isNew ? after : before);
    const text = pick("Old", "New");
    const mode = `field { desc="${text}"; reset=${pick("0", "1")}; sw=${pick("rw", "r")}; } mode;`;
    return top(
      [
        reg("text", `desc="${text}"; field {} f;`),
        reg("both", `desc="${text}"; field { desc="${text}"; } first; ${mode}`),
        reg("reset", `desc="${text}"; field { reset=${pick("0", "1")}; } f;`),
        pick("", reg("fresh")),
        reg("access", `field { sw=${pick("rw", "r")}; } f;`),
      ]
        .map((each, i) => each.replace(/;\n$/u, ` @ ${i * 4};\n`))
        .join(""),
    );
  };
  expect(registers(version(false), version(true), 200).out).toBe(
    lines(
      title,
      '! ~ top.both    mode: sw rw → r, reset 0x0 → 0x1, desc "Old" → "New"; desc "Old" → "New"; first: desc "Old" → "New"',
      "! ~ top.access  f: sw rw → r",
      '  ~ top.reset   f: reset 0x0 → 0x1; desc "Old" → "New"',
      "  + top.fresh   at 0xc",
      '  ~ top.text    desc "Old" → "New"',
      "5 components changed; 2 breaking; 1 behaviour; 1 additive; 1 documentation",
    ),
  );
});
test("counts one hidden row and one hidden change", () => {
  const many = (count: number, access: string, text: string) => {
    const fields = Array.from({ length: 8 }, (_, i) => `field {sw=${access};} f${i};`).join(" ");
    const row = (i: number) => reg(`x${i}`, `desc="${text}"; ${fields}`);
    return top(Array.from({ length: count }, (_, i) => row(i)).join(""));
  };
  folder.write("old.rdl", many(41, "rw", "a"));
  folder.write("new.rdl", many(41, "r", "b"));
  const { out } = folder.tool("old.rdl", "new.rdl");
  expect(out).toContain("    … 1 more row, 1 breaking\n");
  expect(out).toContain("… 1 more change\n");
});
test("seven file names outside git are not a call of git", () => {
  for (const length of [7, 9]) {
    const names = Array.from({ length }, (_, i) => `f${i}.rdl`);
    for (const name of names) folder.write(name, base);
    const { status, out, errors } = folder.tool(...names);
    expect({ status, out }).toEqual({ status: 2, out: "" });
    expect(errors).toStartWith("rdl-diff: Expected an old and a new file\nUsage: ");
  }
});
test.each(["-20", "0", "80.5", "wide", "1e3", ""])("COLUMNS=%s gives the usual width", (width) => {
  const [before, after] = [
    reg("a", "field {} f[8];"),
    reg("a", "field {sw=r; hw=r; reset=1;} f[8];"),
  ];
  const usual = registers(top(before), top(after), 80).out;
  const env = { COLUMNS: width };
  const given = folder.run("rdl-diff", ["--registers", "old.rdl", "new.rdl"], { env });
  expect(given).toEqual({ status: 0, out: usual, errors: "" });
});
test("NO_COLOR is above the colour setting of git", () => {
  registers(base, base.replace(" a;", " b;"));
  folder.git("config", "color.diff", "always");
  const show = (env: Record<string, string>) =>
    folder.run("rdl-diff", ["old.rdl", "new.rdl"], { env }).out;
  const [colored, plain] = [show({}), show({ NO_COLOR: "1" })];
  folder.git("config", "--unset", "color.diff");
  expect(colored).toContain("\u001b[");
  expect(plain).not.toContain("\u001b");
  expect(plain).toBe(show({}));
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
