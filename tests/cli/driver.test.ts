import { beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { Repository, temporaryFolder, type Runtime } from "./repository.js";

const text = (reset: number) =>
  `addrmap top {\n  reg {\n    field { reset=${reset}; } f[7:0];\n  } a;\n};\n`;
let temporary: string;
function changed(runtime?: Runtime, folder = temporary) {
  const repository = new Repository(runtime, { TMPDIR: folder });
  repository.write("a.rdl", text(0));
  repository.commit();
  repository.write("a.rdl", text(1));
  repository.tool("setup");
  return repository;
}
let repository: Repository;
let plain: string;
beforeAll(() => {
  temporary = temporaryFolder();
  repository = changed();
  plain = repository.git("diff", "--no-ext-diff");
});
const report =
  "registers in a.rdl\n  ~ top.a  f: reset 0x0 → 0x1\n1 component changed; 1 behaviour\n\n";

test.each(["bun", "node"] as const)(
  "%s shows the text diff if a comparison takes too long",
  (runtime) => {
    const { status, out, errors } = changed(runtime).shell("git diff", {
      RDL_DIFF_TIMEOUT: "0.001",
    });
    const reason =
      "registers in a.rdl: not compared, stopped after 0.001 s, and RDL_DIFF_TIMEOUT sets another limit\n";
    expect({ status, out, errors }).toEqual({ status: 0, out: reason + plain, errors: "" });
  },
);
test.each(["Infinity", "1e9", "-1", "soon", "0"])("compares with RDL_DIFF_TIMEOUT=%s", (limit) => {
  expect(repository.shell("git diff", { RDL_DIFF_TIMEOUT: limit }).out).toBe(report + plain);
});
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
test.each(["INT", "TERM", "HUP"])("shows nothing more if SIG%s ends the program", (signal) => {
  const stopped = changed();
  writeFileSync(join(stopped.bin, "rdl-diff"), `#!/bin/sh\nkill -${signal} $$\n`);
  const { status, out } = stopped.shell("git diff");
  expect(status).not.toBe(0);
  expect(out).toBe("");
});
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

/** Enough registers that a comparison is still busy when the signal comes. */
const slowDesign = (reset: number) => {
  const reg = (i: number) => `reg { field { reset=${reset}; } f[7:0]; } r${i};\n`;
  return `addrmap top {\n${Array.from({ length: 20_000 }, (_, i) => reg(i)).join("")}};\n`;
};
test.each([
  ["git diff", "SIGINT"],
  ["git diff", "SIGTERM"],
  ["cat a.rdl | rdl-diff --registers /dev/stdin a.rdl", "SIGTERM"],
] as const)("%s leaves no temporary file after %s", async (command, signal) => {
  const own = temporaryFolder();
  const busy = new Repository("bun", { TMPDIR: own });
  busy.write("a.rdl", slowDesign(0));
  busy.commit();
  busy.write("a.rdl", slowDesign(1));
  busy.tool("setup");
  const ours = () => readdirSync(own).filter((name) => name.startsWith("rdl-diff-"));
  const child = busy.start(`{ ${command}; } > ../out`);
  const ended = once(child, "close");
  const isReady = () => ours().some((name) => readdirSync(join(own, name)).length);
  while (!isReady() && child.exitCode === null) await setTimeout(5);
  expect(ours()).toHaveLength(1);
  process.kill(-(child.pid ?? 0), signal);
  await ended;
  for (let i = 0; i < 200 && ours().length; i++) await setTimeout(10);
  expect(ours()).toEqual([]);
  expect(readFileSync(join(busy.root, "../out"), "utf8")).toBe("");
});
test.each([
  ["creates", "mktemp", (path: string) => `made=$(${path} "$@")\nkill -TERM 0\necho "$made"`],
  ["removes", "rm", (path: string) => `kill -TERM 0\n${path} "$@"`],
])("leaves no temporary file if a signal comes while it %s them", async (_, name, script) => {
  const own = temporaryFolder();
  const busy = changed("bun", own);
  const program = `#!/bin/sh\n${script(Bun.which(name) ?? "")}\n`;
  writeFileSync(join(busy.bin, name), program, { mode: 0o755 });
  const child = busy.start("git diff > ../out");
  await once(child, "close");
  expect(child.signalCode).toBe("SIGTERM");
  for (let i = 0; i < 200 && readdirSync(own).length; i++) await setTimeout(10);
  expect(readdirSync(own)).toEqual([]);
});
test("fails if git cannot show the text diff", () => {
  const missing = "0123456789012345678901234567890123456789";
  const other = missing.replaceAll("0", "a");
  const args = ["a.rdl", "a.rdl", missing, "100644", "a.rdl", other, "100644"];
  const env = { GIT_DIFF_PATH_COUNTER: "1" };
  const { status, errors } = repository.run("rdl-diff", args, { env });
  expect(status).toBe(2);
  expect(errors).toEndWith("rdl-diff: git shows no text diff\n");
});

describe("another program for the diff", () => {
  let tool: Repository;
  beforeAll(() => {
    tool = changed();
    tool.git("config", "difftool.mine.cmd", 'echo "tool $MERGED"');
  });
  test("git difftool starts the tool of the user", () => {
    expect(tool.git("difftool", "-y", "-t", "mine")).toBe("tool a.rdl\n");
  });
  test("GIT_EXTERNAL_DIFF has priority, and diff.external does not", () => {
    const env = { GIT_EXTERNAL_DIFF: 'printf "%s|" mine "$#"; echo' };
    const { status, out } = tool.shell("git diff", env);
    expect(status).toBe(0);
    expect(out).toMatch(/^mine\|7\|a\.rdl \S+ [\da-f]{40} 100644 a\.rdl 0{40} 100644\n$/u);
    expect(tool.git("-c", "diff.external=false", "diff")).toBe(report + plain);
  });
});
test("a new file for the index does not stay in the repository", () => {
  const split = changed();
  split.git("config", "core.splitIndex", "true");
  split.git("update-index", "--split-index");
  const files = () => readdirSync(join(split.root, ".git")).sort();
  const before = files();
  split.git("diff");
  expect(files()).toEqual(before);
});
test.each([
  [
    "a name that is not UTF-8",
    String.raw`bad\377`,
    /^rdl-diff: [^\n]* is not compared, [^\n]*\n$/u,
  ],
  ["a line break in its name", String.raw`a\nb`, /^$/u],
])("the text diff of a file with %s is the same as without the driver", (_, name, message) => {
  const odd = new Repository();
  const make = (reset: number) => {
    odd.write("next", text(reset));
    expect(odd.shell(`mv next "$(printf '${name}.rdl')"`).status).toBe(0);
  };
  make(0);
  odd.commit();
  make(1);
  odd.commit();
  make(2);
  odd.tool("setup");
  for (const range of ["", "HEAD~1 HEAD"]) {
    const shown = odd.shell(`git diff ${range}`);
    const native = odd.git("diff", "--no-ext-diff", ...range.split(" ").filter(Boolean));
    expect(native).toStartWith("diff --git ");
    expect(shown.out).toEndWith(native);
    expect(shown.errors).toMatch(message);
  }
});
/** Bun 1.4.2 cannot read a folder with a backslash in its path. */
test.each([
  ["bun", "a\nb"],
  ["node", "a\nb \\n"],
] as const)("%s works in a repository with the path %j", (runtime, path) => {
  const odd = new Repository(runtime, {}, path);
  odd.write("a.rdl", text(0));
  odd.commit();
  odd.write("a.rdl", text(1));
  expect(odd.tool("setup").status).toBe(0);
  expect(odd.git("diff")).toBe(report + plain);
});
