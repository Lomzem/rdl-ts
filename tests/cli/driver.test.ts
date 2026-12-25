import { afterAll, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeFolders, Repository, temporaryFolder, type Runtime } from "./repository.js";

afterAll(removeFolders);
const text = (reset: number) =>
  `addrmap top {\n  reg {\n    field { reset=${reset}; } f[7:0];\n  } a;\n};\n`;
const temporary = temporaryFolder();
function changed(runtime?: Runtime) {
  const repository = new Repository(runtime, { TMPDIR: temporary });
  repository.write("a.rdl", text(0));
  repository.commit();
  repository.write("a.rdl", text(1));
  repository.tool("setup");
  return repository;
}
const repository = changed();
const plain = repository.git("diff", "--no-ext-diff");
const report =
  "registers in a.rdl\n  ~ top.a  f: reset 0x0 → 0x1\n1 component changed; 1 behaviour\n\n";

test.each(["bun", "node"] as const)(
  "%s shows the text diff if a comparison takes too long",
  (runtime) => {
    const { status, out, errors } = changed(runtime).shell("git diff", {
      RDL_DIFF_TIMEOUT: "0.001",
    });
    const reason = "registers in a.rdl: not compared, stopped after 0.001 s\n";
    expect({ status, out, errors }).toEqual({ status: 0, out: reason + plain, errors: "" });
  },
);
test.each(["exit 1", "kill -9 $$", 'exec missing_program "$@"'])(
  "shows the text diff if the program ends with %s",
  (end) => {
    const broken = changed();
    writeFileSync(join(broken.bin, "rdl-diff"), `#!/bin/sh\n${end}\n`);
    const { status, out } = broken.shell("git diff");
    expect(status).toBe(0);
    expect(out).toContain("-    field { reset=0; } f[7:0];\n+    field { reset=1; } f[7:0];\n");
  },
);
test("does not compare a file that is too large", () => {
  const large = changed();
  large.write("a.rdl", text(1) + "/" + "/".repeat(33_000_000));
  const { out } = large.run("rdl-diff", ["--registers", "/dev/null", "a.rdl"]);
  expect(out).toBe("registers in /dev/null → a.rdl: not compared, a file has more than 32 MB\n");
});
test.each(["bun", "node"] as const)("%s gives no message if a pager closes early", (runtime) => {
  const long = changed(runtime);
  long.write("a.rdl", text(1) + "// line\n".repeat(50_000));
  long.git("config", "diff.rdl.command", "rdl-diff");
  for (const reader of ["true", "head -n 1", "head -n 12"])
    expect(long.shell(`git diff | ${reader}`).errors).toBe("");
});
test("git can apply the output", () => {
  expect(repository.shell("git diff | git apply -R --check")).toMatchObject({ status: 0 });
});
test("git add -p works as before", () => {
  const answers = "printf 'y\\n' | git add -p";
  const { status, out } = repository.shell(answers);
  expect(status).toBe(0);
  expect(out).not.toContain("registers");
  expect(repository.git("diff", "--cached")).toBe(report + plain);
  repository.git("reset", "-q");
});
test("shows a conflict as git does", () => {
  const conflict = changed();
  conflict.commit();
  conflict.git("checkout", "-q", "-b", "other", "HEAD~1");
  conflict.write("a.rdl", text(2));
  conflict.commit();
  expect(conflict.run("git", ["merge", "main"]).status).toBe(1);
  const expectSame = () => {
    for (const args of [["diff"], ["diff", "--cached"]])
      expect(conflict.git(...args)).toBe(conflict.git(...args, "--no-ext-diff"));
  };
  expectSame();
  rmSync(join(conflict.bin, "rdl-diff"));
  expectSame();
});
test("leaves no file in the repository or the temporary folder", () => {
  const fresh = changed();
  const files = () =>
    new Set(readdirSync(join(fresh.root, ".git"), { recursive: true, encoding: "utf8" }));
  const index = () => readFileSync(join(fresh.root, ".git/index"));
  const before = [files(), index()];
  expect(fresh.git("diff")).toBe(report + plain);
  expect([files(), index()]).toEqual(before);
  expect(readdirSync(temporary).filter((name) => name.startsWith("rdl-diff-"))).toEqual([]);
});
test("works in a bare repository", () => {
  repository.git("stash", "-q");
  repository.git("clone", "-q", "--bare", ".", "../bare");
  const bare =
    "cd ../bare && rdl-diff setup >&2 && git diff 4b825dc642cb6eb9a060e54bf8d69288fbee4904 HEAD";
  expect(repository.shell(bare).out).toStartWith(
    "registers in a.rdl\n  + top  at 0x0, 1 register\n",
  );
  repository.git("stash", "pop", "-q");
});

const sgr = "\u001b[";
const isLinux = process.platform === "linux";
/** The program `script` gives git a terminal, so that git starts its pager. */
const inTerminal = (command: string, env: Record<string, string> = {}) =>
  repository.shell(`script -qec '${command}' /dev/null </dev/null`, env).out;
test.skipIf(!isLinux).each([
  ["diff", {}, true],
  ["diff", { NO_COLOR: "1" }, false],
  ["-c color.pager=false diff", {}, false],
  ["-c color.ui=never diff", {}, false],
])("in a pager, git %s with %j has colour: %p", (command, env, hasColor) => {
  const out = inTerminal(`git -c core.pager="cat -" ${command}`, env);
  expect(out).toContain("registers in a.rdl");
  expect(out.includes(sgr)).toBe(hasColor);
});
test.skipIf(!isLinux)("starts no pager if git has none", () => {
  const out = inTerminal('git -c core.pager="sed s/^/paged/" diff --exit-code');
  expect(out).toContain("registers in a.rdl");
  expect(out).not.toContain("paged");
});
test("without a terminal there is no colour unless git has it always", () => {
  expect(repository.git("diff")).toBe(report + plain);
  expect(repository.git("-c", "color.ui=always", "diff")).toStartWith(`${sgr}1mregisters in a.rdl`);
});
