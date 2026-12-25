import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { program, Repository, temporaryFolder } from "./repository.js";

const attributes = ".git/info/attributes";
const config = ".git/config";
const read = ({ root }: Repository, path: string) =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined;
const state = (repository: Repository) => [read(repository, config), read(repository, attributes)];
const refused = { status: 2, out: "" };

test("writes two files in .git, says so, and changes nothing the second time", () => {
  const repository = new Repository();
  const first = repository.tool("setup");
  expect(first).toMatchObject({ status: 0, errors: "" });
  expect(first.out).toContain(".git/config: diff.rdl.command, ");
  expect(first.out).toContain(`${attributes}: *.rdl diff=rdl\n`);
  const written = state(repository);
  expect(repository.tool("setup").out).toBe("Already set up. Nothing changed.\n");
  expect(repository.tool("setup", "--force").out).toBe("Already set up. Nothing changed.\n");
  expect(state(repository)).toEqual(written);
  expect(repository.git("status", "--porcelain")).toBe("");
});
test("ends the last line of the attributes before it adds one", () => {
  const repository = new Repository();
  repository.write(attributes, "*.c diff=cpp");
  repository.tool("setup");
  expect(repository.git("check-attr", "diff", "a.c", "a.rdl")).toBe(
    "a.c: diff: cpp\na.rdl: diff: rdl\n",
  );
});
test.each([
  ["a local driver", ["config", "diff.rdl.command", "mine --x"]],
  ["a global driver", ["config", "--global", "diff.rdl.command", "mine --x"]],
])("replaces %s only with --force, and --undo restores it", (_, args) => {
  const repository = new Repository();
  repository.git(...args);
  const before = state(repository);
  expect(repository.tool("setup")).toMatchObject(refused);
  expect(state(repository)).toEqual(before);
  expect(repository.tool("setup", "--force").status).toBe(0);
  expect(repository.git("config", "diff.rdl.command")).toContain("rdl-diff");
  repository.tool("setup", "--undo");
  expect(repository.git("config", "diff.rdl.command")).toBe("mine --x\n");
  expect(state(repository)).toEqual(before);
});
test.each(["*.rdl diff=verilog\n", "*.rdl -diff\n"])("keeps the committed attribute %j", (text) => {
  const repository = new Repository();
  repository.write("deep/.gitattributes", text);
  repository.write("deep/a.rdl", "");
  repository.commit();
  const before = state(repository);
  expect(repository.tool("setup")).toMatchObject(refused);
  expect(state(repository)).toEqual(before);
  expect(repository.tool("setup", "--force").status).toBe(0);
  expect(repository.git("check-attr", "diff", "deep/a.rdl")).toBe("deep/a.rdl: diff: rdl\n");
  expect(repository.tool("setup").out).toBe("Already set up. Nothing changed.\n");
});
test("works from a folder and from a second work tree", () => {
  const repository = new Repository();
  repository.write("deep/a.rdl", "addrmap top { reg { field {} f; } a; };\n");
  repository.commit();
  repository.git("worktree", "add", "-q", "../second");
  expect(repository.shell("cd ../second/deep && rdl-diff setup").status).toBe(0);
  repository.write("deep/a.rdl", "addrmap top { reg { field {} f; } b; };\n");
  expect(repository.git("diff")).toContain("name a → b");
  expect(repository.shell("cd deep && rdl-diff setup").out).toBe(
    "Already set up. Nothing changed.\n",
  );
});
test("explains that a folder is not a repository", () => {
  const repository = new Repository();
  expect(repository.shell("cd .. && rdl-diff setup")).toEqual({
    ...refused,
    errors: "rdl-diff: Run this in a git repository\n",
  });
});

/** Setup or undo must refuse with one line, and must leave both files and no other file behind. */
function expectRefusal(repository: Repository, ...flags: readonly string[]) {
  const files = () => repository.shell("find .git | sort").out;
  const before = [state(repository), files()];
  const { status, out, errors } = repository.tool("setup", ...flags);
  expect({ status, out }).toEqual(refused);
  expect(errors).toMatch(/^rdl-diff: [^\n]*\n$/u);
  expect([state(repository), files()]).toEqual(before);
  return errors;
}
const custom = "*.rdl diff=custom\n";
test.each<[string, (repository: Repository) => void, string]>([
  [
    "a file that git does not track",
    (repository) => {
      repository.write("sub/.gitattributes", custom);
      repository.write("sub/new.rdl", "");
    },
    `the rule "*.rdl diff=custom" in sub/.gitattributes`,
  ],
  [
    "an ignored file",
    (repository) => {
      repository.write(".gitignore", "sub\n");
      repository.write("sub/.gitattributes", "made.rdl diff\n");
      repository.write("sub/made.rdl", "");
    },
    `the rule "made.rdl diff" in sub/.gitattributes`,
  ],
  [
    "files that do not exist yet",
    (repository) => {
      repository.write("sub/.gitattributes", '# none\n"new *.rdl" -diff\n');
    },
    `the rule ""new *.rdl" -diff" in sub/.gitattributes`,
  ],
  [
    "a folder in .git/info/attributes",
    (repository) => {
      repository.write(attributes, "/sub/** diff=custom\n");
    },
    `the rule "/sub/** diff=custom" in `,
  ],
  [
    "all repositories of the user",
    (repository) => {
      repository.write("../attributes", custom);
      repository.git("config", "--global", "core.attributesFile", "../attributes");
    },
    `the rule "*.rdl diff=custom" in ../attributes`,
  ],
  [
    "a file whose attributes are only in the index",
    (repository) => {
      repository.write("sub/.gitattributes", custom);
      repository.write("sub/new.rdl", "");
      repository.git("add", "-A");
      rmSync(join(repository.root, "sub/.gitattributes"));
    },
    "sub/new.rdl already has the attribute diff=custom",
  ],
])("setup refuses if there is another driver for %s", (_, write, reason) => {
  const repository = new Repository();
  write(repository);
  expect(expectRefusal(repository)).toContain(reason);
  expect(repository.tool("setup", "--force").status).toBe(0);
  expect(repository.git("check-attr", "diff", "sub/new.rdl")).toBe("sub/new.rdl: diff: rdl\n");
});
test.each([
  ["foo*.rd[!x] diff=custom", true],
  ["foo*.r?l diff=custom", true],
  ["foo*.r*l diff=custom", true],
  ["foo*.rd[k-m] -diff", true],
  ["*.rd[[:alpha:]] diff", true],
  ["*.[xl]d[l] diff=custom", false],
  ["*.[hr]d[l] diff=custom", true],
  ['"foo.\\162dl" diff=custom', true],
  ["* binary", true],
  ["* text=auto", false],
  ["*.[ch] diff=cpp", false],
  ["*.png binary", false],
  ["*.rdl !diff", false],
  ["*.rdl diff=rdl", false],
  ["*.RDL diff=custom", false],
  ["*.rdlx diff=custom", false],
  ["core.rdl/ diff=custom", false],
])("a rule %j in a folder without such a file stops setup: %p", (rule, stops) => {
  const repository = new Repository();
  repository.write("sub/.gitattributes", `# note\n${rule}\n`);
  if (stops) expect(expectRefusal(repository)).toContain(`"${rule}" in sub/.gitattributes`);
  else expect(repository.tool("setup")).toMatchObject({ status: 0, errors: "" });
});
test("setup refuses if a rule of the user comes after its own", () => {
  const repository = new Repository();
  repository.tool("setup");
  repository.write(attributes, `${read(repository, attributes)}later*.rdl diff=custom\n`);
  expect(expectRefusal(repository)).toContain('"later*.rdl diff=custom"');
});
test("setup reads the attributes of the system", () => {
  const repository = new Repository();
  repository.write("../system", "later*.rdl diff=custom\n");
  const git = Bun.which("git") ?? "";
  const script = `[ "$2" != GIT_ATTR_SYSTEM ] || { echo ../system; exit; }\nexec ${git} "$@"`;
  writeFileSync(join(repository.bin, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  expect(expectRefusal(repository)).toContain('"later*.rdl diff=custom" in ../system');
});
test("setup knows macros, and files that ignore the case", () => {
  const macro = new Repository();
  macro.write(".gitattributes", "\uFEFF[attr]outer inner\n[attr]inner diff=custom\n*.r* outer\n");
  expect(expectRefusal(macro)).toContain('"*.r* outer"');
  const upper = new Repository();
  upper.git("config", "core.ignoreCase", "true");
  upper.write(".gitattributes", "*.RDL diff=custom\n");
  expect(expectRefusal(upper)).toContain('"*.RDL diff=custom"');
});
const wildcards = ["?", "*", "[!x]", "[^x]", "[a-t]", "[.-z]", "[]dlr.]", "[[dlr.]", "[[:graph:]]"];
const itemFor = (character: string) => fc.constantFrom(character, `[x${character}]`, ...wildcards);
const patterns = fc
  .tuple(
    fc.constantFrom("", "*", "x", "**/", "/sub/", "[", "x]", "\\[", "-"),
    ...Array.from(".rdl", itemFor),
    fc.constantFrom("", "", "", "*", "?", "/"),
  )
  .map((items) => items.join(""));
test("setup finds each generated rule that git applies to an .rdl file", async () => {
  const repository = new Repository();
  const stems = ["", "r", "x", "d.r", "rdl", "[", "x]", "\\", "-"];
  const paths = stems.flatMap((stem) => [`${stem}.rdl`, `sub/${stem}.rdl`]);
  const rules = [...new Set(await fc.sample(patterns, { seed: 9203, numRuns: 400 }))];
  repository.write(".gitattributes", rules.map((rule, i) => `${rule} p${i}=yes\n`).join(""));
  const found = repository.git("check-attr", "-a", "--", ...paths).matchAll(/: p(\d+): yes/gu);
  const matching = [...new Set(Array.from(found, ([, i]) => rules[Number(i)] ?? ""))];
  expect(matching.length).toBeGreaterThan(60);
  for (const rule of matching.slice(0, 60)) {
    repository.write(".gitattributes", `${rule} diff=custom\n`);
    expect([rule, repository.tool("setup").status]).toEqual([rule, 2]);
  }
}, 30_000);
test("--undo does not remove lines that the user changed, and says what to do", () => {
  const repository = new Repository();
  repository.tool("setup");
  repository.git("config", "diff.rdl.command", "rdl-diff --registers");
  expect(expectRefusal(repository, "--undo")).toContain(
    ".git/config: the lines of setup have a change, so nothing was removed; delete them and their comment 'Written by \"rdl-diff setup\"'",
  );
  const kept = (read(repository, config) ?? "").replace(/^# Written by [^]*$/mu, "");
  repository.write(config, kept);
  expect(repository.tool("setup", "--undo")).toMatchObject({ status: 0, errors: "" });
  expect(state(repository)).toEqual([kept, undefined]);
});
test.each([
  [config, "with CRLF", (text: string) => text.replaceAll("\n", "\r\n")],
  [attributes, "with CRLF", (text: string) => text.replaceAll("\n", "\r\n")],
  [attributes, "with another rule", (text: string) => text.replace(/diff=rdl$/mu, "$& -text")],
])("--undo does not remove lines of setup in %s that are now %s", (path, _, edit) => {
  const repository = new Repository();
  repository.write(attributes, "*.c diff=cpp\n");
  repository.tool("setup");
  const written = read(repository, path) ?? "";
  repository.write(path, edit(written));
  expect(read(repository, path)).not.toBe(written);
  expect(expectRefusal(repository, "--undo")).toContain(
    `${path}: the lines of setup have a change`,
  );
});
test("--undo removes its lines if the user deleted all lines before them", () => {
  const repository = new Repository();
  repository.write(config, `${read(repository, config)}[a]\n\tb = c`);
  repository.write(attributes, "*.c diff=cpp");
  repository.tool("setup");
  for (const path of [config, attributes])
    repository.write(path, (read(repository, path) ?? "").replace(/^[^]*?(?=# Written by )/u, ""));
  expect(repository.tool("setup", "--undo")).toMatchObject({ status: 0, errors: "" });
  expect(state(repository)).toEqual(["", ""]);
  expect(repository.tool("setup", "--undo").out).toBe(
    "Setup wrote nothing here. Nothing changed.\n",
  );
});
describe("lines of another version", () => {
  /** Setup of a version that writes another command. */
  function setupOfOther(repository: Repository) {
    const folder = temporaryFolder();
    const text = readFileSync(program, "utf8");
    const other = text.replaceAll("is not on PATH", "is not installed");
    expect(other).not.toBe(text);
    writeFileSync(join(folder, "rdl-diff.mjs"), other);
    expect(repository.run("bun", [join(folder, "rdl-diff.mjs"), "setup"]).status).toBe(0);
    expect(repository.git("config", "diff.rdl.command")).toContain("is not installed");
  }
  test("setup replaces them without --force", () => {
    const [repository, fresh] = [new Repository(), new Repository()];
    fresh.tool("setup");
    setupOfOther(repository);
    expect(repository.tool("setup")).toMatchObject({ status: 0, errors: "" });
    expect(state(repository)).toEqual(state(fresh));
  });
  test("--undo removes them", () => {
    const repository = new Repository();
    const before = state(repository);
    setupOfOther(repository);
    expect(repository.tool("setup", "--undo")).toMatchObject({ status: 0, errors: "" });
    expect(state(repository)).toEqual(before);
  });
});
test.each([config, attributes, ".git/info"])("does not write if %s is a link", (path) => {
  const repository = new Repository();
  const [link, target] = [join(repository.root, path), join(repository.root, "../target")];
  mkdirSync(join(repository.root, ".git/info"), { recursive: true });
  repository.write(attributes, "# shared\n");
  renameSync(link, target);
  symlinkSync(target, link);
  const shared = () => repository.shell("cat ../target ../target/attributes 2>&1").out;
  const before = shared();
  for (const flags of [[], ["--force"]]) {
    expect(expectRefusal(repository, ...flags)).toContain("is a link");
    expect(shared()).toBe(before);
  }
});
const failures: Readonly<Record<string, (repository: Repository) => void>> = {
  "the attributes are read-only": ({ root }) => {
    chmodSync(join(root, attributes), 0o444);
  },
  "the config is read-only": ({ root }) => {
    chmodSync(join(root, config), 0o444);
  },
  "the folder is read-only": ({ root }) => {
    chmodSync(join(root, ".git/info"), 0o555);
  },
  "git has the config open": (repository) => {
    repository.write(`${config}.lock`, "");
  },
  "the attributes are a folder": ({ root }) => {
    rmSync(join(root, attributes));
    mkdirSync(join(root, attributes));
  },
};
test.each(
  Object.keys(failures).flatMap((name): [string, string, ...string[]][] => [
    ["setup", name],
    ["undo", name, "--undo"],
  ]),
)("%s changes nothing if %s", (_, name, ...flags) => {
  const repository = new Repository();
  repository.write(attributes, "# mine\n");
  if (flags.length) repository.tool("setup");
  failures[name]?.(repository);
  const files = () =>
    repository.shell("find .git | sort; cat .git/config; cat .git/info/attributes 2>&1").out;
  const before = files();
  const { status, out, errors } = repository.tool("setup", ...flags);
  expect({ status, out }).toEqual(refused);
  expect(errors).toMatch(/^rdl-diff: [^\n]*\n$/u);
  expect(files()).toBe(before);
  chmodSync(join(repository.root, ".git/info"), 0o755);
});
/** One block has 512 or 1,024 bytes. The number of blocks decides which file is the first too large one. */
test.each([
  ["setup", "the config", 0],
  ["setup", "the attributes", 16],
  ["undo", "the config", 0],
  ["undo", "the copy of the config", 4],
  ["undo", "the attributes", 16],
])("%s leaves no file if there is no space for %s", (action, _, blocks) => {
  const repository = new Repository();
  repository.write(attributes, "# mine\n".repeat(5000));
  if (action === "undo") repository.tool("setup");
  const files = () => repository.shell("find .git | sort").out;
  const before = [state(repository), files()];
  const flag = action === "undo" ? "--undo" : "";
  const { status, out, errors } = repository.shell(
    `ulimit -f ${blocks}; trap "" XFSZ; rdl-diff setup ${flag}`,
  );
  expect({ status, out }).toEqual(refused);
  expect(errors).toMatch(/^rdl-diff: Cannot write [^\n]*\n$/u);
  expect([state(repository), files()]).toEqual(before);
});
/** Runs a statement in the program as soon as it has moved a file for the given time. */
function afterMove(repository: Repository, time: number, statement: string) {
  const hook = join(repository.bin, "hook.mjs");
  const code = `import fs from "node:fs";
import promises from "node:fs/promises";
import module from "node:module";
const { rename } = promises;
let moves = 0;
promises.rename = async (...paths) => {
  await rename(...paths);
  moves += 1;
  if (moves !== ${time}) return;
  ${statement};
  await new Promise((done) => setTimeout(done, 50));
};
module.syncBuiltinESMExports();`;
  writeFileSync(hook, code);
  return { NODE_OPTIONS: `--import=${hook}` };
}
const oneLine = /^rdl-diff: [^\n]*\n$/u;
test.each([
  ["the other folder becomes read-only", 1, 'fs.chmodSync(".git/info", 0o555)'],
  [
    "the other file becomes a folder",
    1,
    'fs.rmSync(".git/info/attributes"); fs.mkdirSync(".git/info/attributes")',
  ],
  ["a signal comes after the first change", 1, 'process.kill(process.pid, "SIGTERM")'],
  ["a signal comes after the last change", 2, 'process.kill(process.pid, "SIGINT")'],
])("setup puts the config back if %s", (_, time, statement) => {
  const repository = new Repository("node");
  repository.write(attributes, "# mine\n");
  const files = () => repository.shell("ls .git; cat .git/config").out;
  const before = files();
  const env = afterMove(repository, time, statement);
  const { status, out, errors } = repository.run("rdl-diff", ["setup"], { env });
  chmodSync(join(repository.root, ".git/info"), 0o755);
  expect({ status, out }).toEqual(refused);
  expect(errors).toMatch(oneLine);
  expect(files()).toBe(before);
  expect(repository.shell("ls .git/info").out).not.toContain("lock");
});
const blocked = 'fs.chmodSync(".git/info", 0o555);';
const readOnly = `${blocked} fs.chmodSync(".git", 0o555)`;
const replaced = `${blocked} fs.rmSync(".git/config"); fs.mkdirSync(".git/config")`;
test.each([
  ["setup", "read-only", readOnly, []],
  ["undo", "read-only", readOnly, ["--undo"]],
  ["setup", "a folder", replaced, []],
])("%s says where the old content is if the config becomes %s", (_, name, statement, flags) => {
  const repository = new Repository("node");
  repository.write(attributes, "# mine\n");
  if (flags.length) repository.tool("setup");
  const [before = ""] = state(repository);
  const env = afterMove(repository, 1, statement);
  const { status, out, errors } = repository.run("rdl-diff", ["setup", ...flags], { env });
  for (const folder of [".git", ".git/info"]) chmodSync(join(repository.root, folder), 0o755);
  expect({ status, out }).toEqual(refused);
  expect(errors).toMatch(oneLine);
  const backup = /config is not restored, its old content is in ([^;\n]+)/u.exec(errors)?.[1] ?? "";
  expect(readFileSync(backup, "utf8")).toBe(before);
  const left = repository.shell("ls -d .git/*.lock").out;
  expect(left).toBe(name === "read-only" ? ".git/attributes.lock\n" : "");
  expect(/; delete [^;]*\/\.git\/attributes\.lock/u.test(errors)).toBe(left !== "");
});
test("says that .git/info is a link, also to a missing folder", () => {
  const repository = new Repository();
  rmSync(join(repository.root, ".git/info"), { recursive: true, force: true });
  symlinkSync("/missing/folder", join(repository.root, ".git/info"));
  for (const flags of [[], ["--undo"]])
    expect(expectRefusal(repository, ...flags)).toContain(".git/info is a link");
});
test("a copy that a killed run left does not stop setup", () => {
  const repository = new Repository();
  repository.write(`${config}.before-rdl-diff`, "old\n");
  expect(repository.tool("setup")).toMatchObject({ status: 0, errors: "" });
  expect(existsSync(join(repository.root, `${config}.before-rdl-diff`))).toBe(false);
});
test("only an existing lock gives the message about a lock", () => {
  const repository = new Repository();
  rmSync(join(repository.root, ".git/info"), { recursive: true, force: true });
  repository.write(".git/info", "");
  expect(expectRefusal(repository)).not.toContain("lock");
  rmSync(join(repository.root, ".git/info"));
  repository.tool("setup");
  rmSync(join(repository.root, attributes));
  chmodSync(join(repository.root, ".git"), 0o555);
  const refusal = expectRefusal(repository);
  chmodSync(join(repository.root, ".git"), 0o755);
  expect(refusal).not.toContain("exists");
  repository.write(config, "");
  repository.write(`${config}.lock`, "");
  expect(expectRefusal(repository)).toContain(
    `${repository.root}/${config}.lock exists, delete it if`,
  );
});
test.each([
  "setup --force --undo",
  "setup --registers",
  "setup --undo --exit-code",
  "setup setup",
  "setup a.rdl",
  "--force a.rdl b.rdl",
  "--undo a.rdl b.rdl",
])("refuses the arguments %s", (given) => {
  const repository = new Repository();
  repository.write("a.rdl", "");
  repository.write("b.rdl", "");
  const before = state(repository);
  const { status, out, errors } = repository.tool(...given.split(" "));
  expect({ status, out }).toEqual(refused);
  expect(errors).toMatch(/^rdl-diff: .+\nUsage: rdl-diff /u);
  expect(state(repository)).toEqual(before);
});
test("names only the files that it wrote", () => {
  const repository = new Repository();
  repository.tool("setup");
  rmSync(join(repository.root, attributes));
  const { out } = repository.tool("setup");
  expect(out).toContain(`${attributes}: *.rdl diff=rdl\n`);
  expect(out).not.toContain(".git/config");
});
test("shortens a long command in a refusal, so that the way out stays visible", () => {
  const repository = new Repository();
  repository.git("config", "diff.rdl.command", `mine ${"x".repeat(5000)}`);
  const message = expectRefusal(repository);
  expect(message).toStartWith('rdl-diff: diff.rdl.command is already "mine xxx');
  expect(message).toEndWith('…"; --force replaces it\n');
  expect(message.length).toBeLessThan(140);
});
test("refuses, also with --force, if the config of the work tree has another driver", () => {
  const repository = new Repository();
  repository.git("config", "extensions.worktreeConfig", "true");
  repository.git("config", "--worktree", "diff.rdl.command", "old-driver");
  expectRefusal(repository);
  const refusal = expectRefusal(repository, "--force");
  const way = / delete it with: (.+)\n/u.exec(refusal)?.[1] ?? "false";
  expect(repository.shell(way).status).toBe(0);
  expect(repository.tool("setup").status).toBe(0);
});
test("refuses, also with --force, if the environment has another driver", () => {
  const env = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "diff.rdl.command",
    GIT_CONFIG_VALUE_0: "other",
  };
  expect(new Repository().run("rdl-diff", ["setup", "--force"], { env })).toMatchObject(refused);
});
test("--force also has an effect if the user added another driver after setup", () => {
  const repository = new Repository();
  repository.tool("setup");
  const [ours, added] = [state(repository), ['[diff "rdl"]\n\tcommand = other\n', custom]];
  repository.write(config, `${ours[0]}${added[0]}`);
  repository.write(attributes, `${ours[1]}${added[1]}`);
  expectRefusal(repository);
  expect(repository.tool("setup", "--force").status).toBe(0);
  expect(repository.git("config", "diff.rdl.command")).toContain("rdl-diff");
  expect(repository.git("check-attr", "diff", "a.rdl")).toBe("a.rdl: diff: rdl\n");
  repository.tool("setup", "--undo");
  expect(repository.git("config", "diff.rdl.command")).toBe("other\n");
  expect(read(repository, attributes)).toBe(custom);
});
test.each([
  ["0600", 0o600],
  ["0644", 0o644],
])("keeps the mode %s of the files", (_, mode) => {
  const repository = new Repository();
  repository.write(attributes, "# mine\n");
  const modes = () =>
    [config, attributes].map((path) => statSync(join(repository.root, path)).mode & 0o777);
  for (const path of [config, attributes]) chmodSync(join(repository.root, path), mode);
  repository.tool("setup");
  expect(modes()).toEqual([mode, mode]);
  repository.tool("setup", "--undo");
  expect(modes()).toEqual([mode, mode]);
});
test("does not replace a file that changes while setup runs", () => {
  const repository = new Repository();
  rmSync(join(repository.root, ".git/info"), { recursive: true, force: true });
  const before = read(repository, config);
  const git = Bun.which("git") ?? "";
  const script = `[ "$1" != check-attr ] || echo "# other" >> ${config}`;
  writeFileSync(join(repository.bin, "git"), `#!/bin/sh\n${script}\nexec ${git} "$@"\n`, {
    mode: 0o755,
  });
  expect(repository.tool("setup")).toMatchObject(refused);
  expect(state(repository)).toEqual([`${before}# other\n`, undefined]);
  expect(repository.shell("ls -d .git/info .git/*.lock").out).toBe("");
});
test("a rule cannot control the terminal through a message", () => {
  const repository = new Repository();
  repository.write("sub/.gitattributes", "evil\u001b[2J.rdl diff=custom\n");
  expect(expectRefusal(repository)).toContain("evil\\u{1b}[2J.rdl");
  repository.git("config", "diff.rdl.command", "x\u001b[2J");
  expect(expectRefusal(repository)).toContain("x\\u{1b}[2J");
});

const ends = fc.constantFrom("", "\n", "\n\n", " ", "\r\n");
const textOf = (parts: readonly string[]) =>
  fc.tuple(fc.array(fc.constantFrom(...parts), { maxLength: 6 }), ends).map(([all, end]) => {
    return all.length ? all.join("\n") + end : "";
  });
const sections = [
  '[diff "rdl"]\n\tcommand = old --option # comment',
  '[diff "rdl"]\n\tcommand = one\n\tcommand = "two; x" ; more',
  '[diff "rdl"] command = "a\\\\b"',
  '[Diff "rdl"]\r\n  textconv = cat\r',
  '[diff "other"]\n\tcommand = rdl-diff',
  '# Written by "rdl-diff setup"',
  "[alias]\n\tx = a \\\n b",
  "[user]\tname = \u00e9 ",
  "",
];
const rules = [
  "*.c diff=cpp",
  "*.rdl diff=custom",
  "*.rdl diff=rdl",
  '# Written by "rdl-diff setup"',
  '"a b.rdl" -diff',
  "[attr]mine diff=x",
  "\u00e9",
  "",
];
const start = "[core]\n\trepositoryformatversion = 0\n";
interface Files {
  readonly config: string;
  readonly attributes: string | undefined;
}
const inputs: fc.Arbitrary<Files> = fc.record({
  config: textOf(sections).map((text) => start + text),
  attributes: fc.option(textOf(rules), { nil: undefined }),
});
/** Setup and then undo, with a change by the user between them. */
function roundTrip(files: Files, edit: (repository: Repository) => void) {
  const repository = new Repository();
  repository.write(config, files.config);
  if (files.attributes !== undefined) repository.write(attributes, files.attributes);
  expect(repository.tool("setup", "--force")).toMatchObject({ status: 0, errors: "" });
  expect(repository.git("config", "diff.rdl.command")).toContain("rdl-diff");
  expect(repository.git("check-attr", "diff", "a b.rdl")).toBe("a b.rdl: diff: rdl\n");
  edit(repository);
  expect(repository.tool("setup", "--undo")).toMatchObject({ status: 0, errors: "" });
  return state(repository);
}
const slow = 60_000;
test(
  "--undo restores each byte of generated files",
  async () => {
    await fc.assert(
      fc.property(inputs, (files) => {
        expect(roundTrip(files, () => undefined)).toEqual([files.config, files.attributes]);
      }),
      {
        seed: 9201,
        numRuns: 30,
        examples: [
          [{ config: `${start}[a]\n\tb = c`, attributes: "*.c diff=cpp" }],
          [{ config: start, attributes: "" }],
          [{ config: start, attributes: undefined }],
          [{ config: `${start}${sections[0]}\n${sections[1]}`, attributes: undefined }],
        ],
      },
    );
  },
  slow,
);
/** The own line break stays if the user added a line after it. */
const joined = (text: string, after: string) =>
  text && after && !text.endsWith("\n") ? `${text}\n${after}` : text + after;
test(
  "--undo keeps each byte that the user added after setup",
  async () => {
    const edits = fc.record({
      first: fc.constantFrom("", "# first\n", "\n"),
      key: fc.constantFrom("", "\ttextconv = cat\n", "# note\n\n  binary = true"),
      section: fc.constantFrom("", "[a]\n\tb = c\n", "\n# end\n"),
      rule: fc.constantFrom("", "*.d diff=cpp\n", "\n#", "*.rdl !diff"),
    });
    await fc.assert(
      fc.property(inputs, edits, (files, { first, key, section, rule }) => {
        const added = key ? key : section;
        const edited = roundTrip(files, (repository) => {
          repository.write(config, first + (read(repository, config) ?? "") + added);
          repository.write(attributes, first + (read(repository, attributes) ?? "") + rule);
        });
        const text = joined(files.attributes ?? "", rule);
        const isAbsent = files.attributes === undefined && first + rule === "";
        expect(edited).toEqual([
          first + joined(files.config, key ? `[diff "rdl"]\n${key}` : section),
          isAbsent ? undefined : first + text,
        ]);
      }),
      { seed: 9202, numRuns: 30 },
    );
  },
  slow,
);
