import { afterAll, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { chmodSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { removeFolders, Repository } from "./repository.js";

afterAll(removeFolders);
const slow = 60_000;
const design = (reset: number) =>
  `addrmap top {\n  reg {\n    field { reset=${reset}; } f[7:0];\n  } a;\n};\n`;

function prepared(isInstalled: boolean) {
  const repository = new Repository();
  assert.equal(repository.tool("setup").status, 0);
  if (!isInstalled) rmSync(join(repository.bin, "rdl-diff"));
  return repository;
}
/** Applies the output of a diff from `HEAD` to the index, in both directions, to clean checkouts. */
function expectPatch(repository: Repository) {
  repository.git("add", "-A");
  repository.git("commit", "-q", "--allow-empty", "-m", "next");
  const script = [
    "set -e",
    "rm -rf ../clean ../patch",
    "git diff HEAD~1 HEAD > ../patch",
    "[ -s ../patch ] || exit 0",
    "git clone -q . ../clean",
    "cd ../clean",
    "git checkout -q HEAD~1",
    "git apply --index ../patch",
    "git diff --cached --no-ext-diff --quiet origin/main",
    "git apply --index -R ../patch",
    "git diff --cached --no-ext-diff --quiet HEAD",
  ];
  expect(repository.shell(script.join("\n"))).toMatchObject({ status: 0, out: "" });
}
const cases: Readonly<Record<string, (repository: Repository) => void>> = {
  "with NUL bytes": (repository) => {
    repository.write("nul.rdl", "\0new\n");
  },
  "of a deleted file": ({ root }) => {
    rmSync(join(root, "a.rdl"));
  },
  "of a deleted file with NUL bytes": ({ root }) => {
    rmSync(join(root, "nul.rdl"));
  },
  "of a new file": (repository) => {
    repository.write("deep/new.rdl", design(3));
  },
  "of a new empty file": (repository) => {
    repository.write("new.rdl", "");
  },
  "of a mode": ({ root }) => {
    chmodSync(join(root, "a.rdl"), 0o755);
  },
  "of a renamed file": (repository) => {
    renameSync(join(repository.root, "a.rdl"), join(repository.root, "b c.rdl"));
    repository.write("b c.rdl", design(1));
  },
  "of a file that becomes a link": ({ root }) => {
    rmSync(join(root, "a.rdl"));
    symlinkSync("nul.rdl", join(root, "a.rdl"));
  },
  "without a final newline": (repository) => {
    repository.write("a.rdl", design(1).trimEnd());
  },
};
const programs = [
  ["installed", true],
  ["missing", false],
] as const;
test.each(programs.flatMap((program) => Object.keys(cases).map((name) => [...program, name])))(
  "if the program is %s (%p), git can apply the diff %s",
  (_, isInstalled, name) => {
    const repository = prepared(Boolean(isInstalled));
    repository.write("a.rdl", design(0));
    repository.write("nul.rdl", "\0old\n");
    repository.commit();
    cases[String(name)]?.(repository);
    expectPatch(repository);
  },
);
test("git can apply the diff of a changed file in the work tree with --binary", () => {
  const repository = prepared(true);
  repository.write("a.rdl", "\0old\n");
  repository.commit();
  repository.write("a.rdl", "\0new\n");
  const script = "git diff --binary | git apply -R && git diff --exit-code";
  expect(repository.shell(script)).toMatchObject({ status: 0, out: "" });
});
test("says one time that the program is missing", () => {
  const repository = prepared(false);
  repository.write("a.rdl", design(0));
  repository.write("b.rdl", design(0));
  repository.commit();
  expect(repository.run("git", ["show", "--ext-diff"]).errors).toBe("rdl-diff is not on PATH\n");
});
test.each([
  ["with a rename", ["old", "new"]],
  ["without a rename", ["--no-renames", "old", "new"]],
  ["with a path to another folder", ["--no-renames", "../work\\ tree/old", "new"]],
  ["with full paths", ["--no-renames", '"$PWD/old"', '"$PWD/new"']],
])("git diff --no-index %s has the names that git gives", (_, args) => {
  const repository = prepared(false);
  repository.write("old/a.rdl", design(0));
  repository.write("old/b.rdl", design(0) + "// more\n// and more\n");
  repository.write("new/a.rdl", design(1));
  repository.write("new/c.rdl", design(1) + "// more\n// and more\n");
  const diff = (flag: string) =>
    repository.shell(`git diff ${flag} --no-index ${args.join(" ")}`).out;
  expect(diff("--no-ext-diff")).toContain("c.rdl");
  expect(diff("--ext-diff")).toBe(diff("--no-ext-diff"));
});

const names = ["a.rdl", "b.rdl", "deep/a.rdl", 'deep/it\'s "new"\n%s \\n.rdl', "-x.rdl"] as const;
const lines = fc.array(
  fc.constantFrom(
    "reg {",
    "} r;",
    "",
    "\0",
    "\r",
    "\ttext  ",
    "é",
    "--- a/x",
    "diff --git a/x b/x",
  ),
  { maxLength: 12 },
);
const content = fc
  .tuple(lines, fc.constantFrom("", "\n"))
  .map(([parts, end]) => parts.join("\n") + end);
const file = fc.option(fc.record({ content, isExecutable: fc.boolean() }));
const tree = fc.tuple(file, file, file, file, file);
function fill(
  repository: Repository,
  files: typeof tree extends fc.Arbitrary<infer Files> ? Files : never,
) {
  for (const [i, name] of names.entries()) {
    const path = join(repository.root, name);
    rmSync(path, { force: true });
    const found = files[i];
    if (!found) continue;
    repository.write(name, found.content);
    chmodSync(path, found.isExecutable ? 0o755 : 0o644);
  }
}
test.each(programs)(
  "if the program is %s, git can apply the diff of generated files",
  async (_, isInstalled) => {
    await fc.assert(
      fc.property(tree, tree, (before, after) => {
        const repository = prepared(isInstalled);
        repository.write("other.txt", "");
        fill(repository, before);
        repository.commit();
        fill(repository, after);
        expectPatch(repository);
        removeFolders();
      }),
      { seed: 9101, numRuns: 8 },
    );
  },
  slow,
);
