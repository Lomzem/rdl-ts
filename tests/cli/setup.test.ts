import { afterAll, expect, test } from "bun:test";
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
import { removeFolders, Repository } from "./repository.js";

afterAll(removeFolders);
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
/** What setup adds to a file that ends with a line break. */
const written = '# Written by "rdl-diff setup"\n*.rdl diff=rdl\n';
test.each<[string, (repository: Repository) => void, string]>([
  [
    "a file that git does not track",
    (repository) => {
      repository.write("sub/.gitattributes", custom);
      repository.write("sub/new.rdl", "");
    },
    "sub/new.rdl",
  ],
  [
    "an ignored file",
    (repository) => {
      repository.write(".gitignore", "sub\n");
      repository.write("sub/.gitattributes", "made.rdl diff\n");
      repository.write("sub/made.rdl", "");
    },
    "sub/made.rdl",
  ],
  [
    "files that do not exist yet",
    (repository) => {
      repository.write("sub/.gitattributes", '# none\n"new *.rdl" -diff\n');
    },
    "sub/new x.rdl",
  ],
  [
    "a folder in .git/info/attributes",
    (repository) => {
      repository.write(attributes, "/sub/** diff=custom\n");
    },
    "sub/x.rdl",
  ],
  [
    "all repositories of the user",
    (repository) => {
      repository.write("../attributes", custom);
      repository.git("config", "--global", "core.attributesFile", "../attributes");
    },
    "any.rdl",
  ],
])("setup refuses if there is another driver for %s", (_, write, path) => {
  const repository = new Repository();
  write(repository);
  expect(expectRefusal(repository)).toContain(`${path} already has the attribute diff=`);
  expect(repository.tool("setup", "--force").status).toBe(0);
  expect(repository.git("check-attr", "diff", path)).toBe(`${path}: diff: rdl\n`);
});
test.each([
  ["a driver with a similar name", "diff.rdl.command", "my-rdl-diff-wrapper"],
  ["the plain command", "diff.rdl.command", "rdl-diff"],
])("--undo leaves %s that setup did not write", (_, key, value) => {
  const repository = new Repository();
  repository.git("config", key, value);
  repository.write(attributes, `a.rdl ${written}*.rdl diff=rdl\n`);
  const before = state(repository);
  expect(repository.tool("setup", "--undo")).toEqual({
    status: 0,
    out: "Setup wrote nothing here. Nothing changed.\n",
    errors: "",
  });
  expect(state(repository)).toEqual(before);
});
test("--undo leaves a driver that the user changed after setup", () => {
  const repository = new Repository();
  repository.tool("setup");
  repository.git("config", "diff.rdl.command", "rdl-diff --text");
  repository.tool("setup", "--undo");
  expect(repository.git("config", "diff.rdl.command")).toBe("rdl-diff --text\n");
  expect(read(repository, attributes)).toBeUndefined();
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
test("refuses, also with --force, if the config of the work tree has another driver", () => {
  const repository = new Repository();
  repository.git("config", "extensions.worktreeConfig", "true");
  repository.git("config", "--worktree", "diff.rdl.command", "old-driver");
  expectRefusal(repository);
  expect(expectRefusal(repository, "--force")).toContain("worktree");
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
test("keeps the modes of the files", () => {
  const repository = new Repository();
  repository.write(attributes, "# mine\n");
  const modes = () =>
    [config, attributes].map((path) => statSync(join(repository.root, path)).mode & 0o777);
  for (const path of [config, attributes]) chmodSync(join(repository.root, path), 0o600);
  repository.tool("setup");
  expect(modes()).toEqual([0o600, 0o600]);
  repository.tool("setup", "--undo");
  expect(modes()).toEqual([0o600, 0o600]);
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
test("a file name cannot control the terminal through a message", () => {
  const repository = new Repository();
  repository.write("sub/.gitattributes", custom);
  repository.write("sub/evil\u001b[2J.rdl", "");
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
  attributes: fc.option(
    textOf(rules).filter((text) => !text.includes(written)),
    { nil: undefined },
  ),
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
  const result = state(repository);
  removeFolders();
  return result;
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
