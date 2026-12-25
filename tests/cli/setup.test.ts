import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { removeFolders, Repository } from "./repository.js";

afterAll(removeFolders);
const attributes = ".git/info/attributes";
const read = (repository: Repository, path: string) =>
  readFileSync(join(repository.root, path), "utf8");
const state = (repository: Repository) => [
  read(repository, ".git/config"),
  existsSync(join(repository.root, attributes)) ? read(repository, attributes) : undefined,
];
const refused = { status: 2, out: "" };

test("writes two files in .git, says so, and changes nothing the second time", () => {
  const repository = new Repository();
  const first = repository.tool("setup");
  expect(first).toMatchObject({ status: 0, errors: "" });
  expect(first.out).toContain(".git/config: diff.rdl.command = ");
  expect(first.out).toContain(`${attributes}: *.rdl diff=rdl\n`);
  const written = state(repository);
  expect(repository.tool("setup").out).toBe("Already set up. Nothing changed.\n");
  expect(repository.tool("setup", "--force").out).toBe("Already set up. Nothing changed.\n");
  expect(state(repository)).toEqual(written);
  expect(repository.git("status", "--porcelain")).toBe("");
});
test.each([undefined, "*.c diff=cpp\n"])("--undo restores attributes %j", (text) => {
  const repository = new Repository();
  if (text) repository.write(attributes, text);
  const before = state(repository);
  repository.tool("setup");
  expect(repository.tool("setup", "--undo").status).toBe(0);
  expect(state(repository)).toEqual(before);
  expect(repository.tool("setup", "--undo").out).toBe("Nothing to undo.\n");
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
