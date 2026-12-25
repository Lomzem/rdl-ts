import { beforeAll, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { chmodSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Repository, type Runtime } from "./repository.js";

/** Each of these tests starts the driver many times. */
const slow = 30_000;
const design = (reset: number, more = "") =>
  `addrmap top {\n  reg {\n    field { sw=rw; hw=r; reset=${reset}; } mode[7:0];\n  } ctrl;\n${more}};\n`;
const count = "  reg { field {} value[8]; } count;\n";

const bold = String.raw`(?:\x1b\[1m)?`;
const sectionStart = new RegExp(`^(?=${bold}diff --git)`, "mu");
/**
 * Takes the text diff of plain git out of the output, byte for byte and in the same order, and gives
 * what the driver added.
 */
function added(out: string, plain: string) {
  let rest = "";
  let from = 0;
  for (const section of plain.split(sectionStart)) {
    const at = out.indexOf(section, from);
    assert(at >= 0, `Not in the output:\n${section}\nOutput:\n${out}`);
    rest += out.slice(from, at);
    from = at + section.length;
  }
  return rest + out.slice(from);
}
/** A first commit on `main`, a second one on `next`, one staged change and changes in the files. */
function filled(runtime?: Runtime) {
  const repository = new Repository(runtime);
  const { root } = repository;
  repository.write("a.rdl", design(0));
  repository.write("sub folder/é ü.rdl", design(0));
  repository.write("crlf.rdl", design(0).replaceAll("\n", "\r\n"));
  repository.write("gone.rdl", design(0));
  repository.write("ends.rdl", design(0));
  repository.write("mode.rdl", design(0));
  repository.write("old name.rdl", design(0, count));
  repository.write("broken.rdl", design(0, "  missing_t x;\n"));
  repository.write("include.rdl", '`include "parts/types.rdl"\n' + design(0));
  repository.write("other.txt", "text\n");
  repository.commit("first");
  repository.git("checkout", "-q", "-b", "next");
  repository.write("a.rdl", design(1, count));
  repository.write("sub folder/é ü.rdl", design(1));
  repository.write("crlf.rdl", design(1).replaceAll("\n", "\r\n"));
  rmSync(join(root, "gone.rdl"));
  repository.write("new.rdl", "addrmap fresh {\n  reg {\n    field {} f;\n  } only;\n};\n");
  chmodSync(join(root, "mode.rdl"), 0o755);
  renameSync(join(root, "old name.rdl"), join(root, "new name.rdl"));
  repository.write("new name.rdl", design(1, count));
  repository.write("broken.rdl", design(1, "  missing_t x;\n"));
  repository.write("include.rdl", '`include "parts/types.rdl"\n' + design(1));
  repository.write("other.txt", "other\n");
  repository.commit("second");
  repository.write("a.rdl", design(2, count));
  repository.git("add", "a.rdl");
  repository.write("a.rdl", design(2) + "// end\n");
  repository.write("sub folder/é ü.rdl", design(1) + "// end\n");
  repository.write("crlf.rdl", `${design(1)}// end\n`.replaceAll("\n", "\r\n"));
  repository.write("ends.rdl", design(1).replaceAll("\n", "\r\n"));
  assert.equal(repository.tool("setup").status, 0);
  return repository;
}

/** What the driver adds to the output of plain git. */
function compare(
  repository: Repository,
  [command = "", ...rest]: readonly string[],
  settings = "a.b=c",
) {
  const flags = settings.split(" ").flatMap((setting) => ["-c", setting]);
  const plain = repository.git(...flags, command, "--no-ext-diff", ...rest);
  return added(repository.git(...flags, command, "--ext-diff", ...rest), plain);
}
test.each(["bun", "node"] as const)(
  "%s shows the registers before the text diff",
  (runtime) => {
    const repository = filled(runtime);
    expect(compare(repository, ["diff", "main", "next"])).toBe(
      [
        "registers in a.rdl",
        "  ~ top.ctrl   mode: reset 0x0 → 0x1",
        "  + top.count  at 0x4",
        "2 components changed; 1 behaviour; 1 additive\n",
        "registers in broken.rdl: not compared, old file, line 5: Unknown component 'missing_t'",
        "registers in crlf.rdl",
        "  ~ top.ctrl  mode: reset 0x0 → 0x1",
        "1 component changed; 1 behaviour\n",
        "registers in gone.rdl",
        "! - top  at 0x0, 1 register",
        "2 components changed; 2 breaking\n",
        "registers in include.rdl: not compared, old file, line 1: cannot read parts/types.rdl",
        "registers in old name.rdl → new name.rdl",
        "  ~ top.ctrl  mode: reset 0x0 → 0x1",
        "1 component changed; 1 behaviour\n",
        "registers in new.rdl",
        "  + fresh  at 0x0, 1 register",
        "2 components changed; 2 additive\n",
        "registers in sub folder/é ü.rdl",
        "  ~ top.ctrl  mode: reset 0x0 → 0x1",
        "1 component changed; 1 behaviour\n\n",
      ].join("\n"),
    );
  },
  slow,
);

let history: Repository;
beforeAll(() => {
  history = filled();
});
/** No line of a report can be a line of a patch. */
const reportsOnly =
  /^(?:registers in .+\n(?:[! ] [-+~] .+\n| {4}.+\n)*(?:\d+ components? changed.+\n\n|no register changes\n\n)?)+$/u;
test.each([
  "diff",
  "diff HEAD",
  "diff --cached",
  "diff -R --src-prefix=b/ --dst-prefix=a/ HEAD",
  "diff main...next",
  "diff --no-renames main next",
  "diff --find-copies-harder -C50% main next",
  "log -p --all",
  "show",
])(
  "the text diff of git %s is the same as without the driver",
  (command) => {
    expect(stripVTControlCharacters(compare(history, command.split(" ")))).toMatch(reportsOnly);
  },
  slow,
);
test.each([
  "color.diff=always",
  "color.diff.meta=blue",
  "diff.noprefix=true",
  "diff.context=1",
  "diff.algorithm=histogram",
  "diff.suppressBlankEmpty=true",
  "core.quotePath=false",
  "core.abbrev=12",
  "core.autocrlf=true",
  "core.autocrlf=input core.safecrlf=true",
])(
  "the text diff with %s is the same as without the driver",
  (setting) => {
    const files = ["a.rdl", "crlf.rdl", "ends.rdl", "sub folder", "new.rdl"];
    const report = compare(history, ["diff", "main", "--", ...files], setting);
    expect(stripVTControlCharacters(report)).toMatch(reportsOnly);
  },
  slow,
);
test("the text diff of a copy is the same as without the driver", () => {
  const repository = new Repository();
  repository.tool("setup");
  repository.write("a.rdl", design(0));
  repository.commit();
  repository.write("b.rdl", design(1));
  repository.commit();
  const report = compare(repository, ["diff", "-C40%", "--find-copies-harder", "HEAD~1", "HEAD"]);
  expect(report).toStartWith("registers in a.rdl → b.rdl\n  ~ top.ctrl  mode: reset 0x0 → 0x1\n");
});

test("finds a rename with a low similarity, as git does", () => {
  const repository = new Repository();
  repository.tool("setup");
  repository.write("a.rdl", design(0));
  repository.commit();
  repository.git("mv", "a.rdl", "b.rdl");
  repository.write("b.rdl", design(0) + "// a new line of text\n".repeat(12));
  repository.commit();
  const args = ["diff", "-M10%", "HEAD~1", "HEAD"];
  expect(repository.git(...args, "--no-ext-diff")).toMatch(/^similarity index [1-4]\d%$/mu);
  expect(compare(repository, args)).toStartWith("registers in a.rdl → b.rdl");
});
