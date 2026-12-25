import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { err, ok, type Result } from "../source/index.js";
import { ask, run } from "./git.js";

/**
 * Git stops a diff if its driver fails or is not installed. The shell then shows the text diff, and
 * `:` hides its status, because git accepts only zero.
 */
const command =
  'f() { rdl-diff "$@" || git --no-pager diff --no-ext-diff --no-index -- "$2" "$5" || :; }; f';
const key = "diff.rdl.command";
/** The local command that `--force` replaced. */
const replacedKey = "diff.rdl.replacedCommand";
const line = "*.rdl diff=rdl";
const block = `# Written by "rdl-diff setup"\n${line}\n`;

interface Repository {
  readonly attributesFile: string;
  readonly attributes: string;
  /** The command that git uses now, from any configuration file. */
  readonly current?: string;
  /** The command in the configuration of this repository. */
  readonly local?: string;
}
async function setting(...args: readonly string[]) {
  const found = await ask(["config", ...args]);
  return found.ok ? found.value : undefined;
}
async function inspect(): Promise<Result<Repository, string>> {
  const path = await ask(["rev-parse", "--git-path", "info/attributes"]);
  if (!path.ok) return err("Run this in a git repository");
  const attributes = await readFile(path.value, "utf8").then(
    (text) => text,
    () => "",
  );
  const [current, local] = [await setting("--get", key), await setting("--local", "--get", key)];
  return ok({ attributesFile: path.value, attributes, current, local });
}
/** The driver that an `.rdl` file has from another attribute, such as a committed one. */
async function otherDriver(): Promise<string | undefined> {
  const top = await ask(["rev-parse", "--show-cdup"]);
  const cwd = (top.ok && top.value) || ".";
  const files = await run("git", ["ls-files", "-z", "--", "*.rdl"], { cwd });
  const input = `any.rdl\0${files.output}`;
  const { output } = await run("git", ["check-attr", "-z", "--stdin", "diff"], { cwd, input });
  const cells = output.split("\0");
  for (let i = 0; i + 2 < cells.length; i += 3) {
    const value = cells[i + 2];
    if (value !== "unspecified" && value !== "rdl") return `${cells[i]} has diff=${value}`;
  }
}
async function writeAttributes(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}
const isOurs = (value: string) => value.includes("rdl-diff");

/** Writes only what is missing, so a second call or a call after a crash ends in the same state. */
export async function setup(force: boolean): Promise<Result<string, string>> {
  const repository = await inspect();
  if (!repository.ok) return repository;
  const { attributesFile, attributes, current, local } = repository.value;
  const hasLine = attributes.includes(block);
  if (hasLine && current === command) return ok("Already set up. Nothing changed.\n");
  if (!force) {
    if (current !== undefined && current !== command)
      return err(`${key} is already ${current}\nReplace it with --force`);
    const other = hasLine ? undefined : await otherDriver();
    if (other) return err(`${other}\nReplace it with --force`);
  }
  if (current !== command) {
    if (local !== undefined && !isOurs(local)) await ask(["config", "--local", replacedKey, local]);
    const written = await ask(["config", "--local", "--replace-all", key, command]);
    if (!written.ok) return written;
  }
  if (!hasLine) {
    const separator = attributes && !attributes.endsWith("\n") ? "\n" : "";
    await writeAttributes(attributesFile, attributes + separator + block);
  }
  const configFile = await ask(["rev-parse", "--git-path", "config"]);
  return ok(
    `${configFile.ok ? configFile.value : ".git/config"}: ${key} = ${command}\n` +
      `${attributesFile}: ${line}\n` +
      `Undo with: rdl-diff setup --undo\n` +
      ((await isInstalled()) ? "" : "rdl-diff is not on PATH, so git shows only the text diff\n"),
  );
}
async function isInstalled() {
  return (await run("sh", ["-c", "command -v rdl-diff"])).status === 0;
}
export async function undo(): Promise<Result<string, string>> {
  const repository = await inspect();
  if (!repository.ok) return repository;
  const { attributesFile, attributes, local } = repository.value;
  const removed: string[] = [];
  if (local !== undefined && isOurs(local)) {
    const old = await setting("--local", "--get", replacedKey);
    const change = old === undefined ? ["--unset-all", key] : ["--replace-all", key, old];
    const written = await ask(["config", "--local", ...change]);
    if (!written.ok) return written;
    await ask(["config", "--local", "--unset-all", replacedKey]);
    removed.push(old === undefined ? `Removed ${key}` : `Restored ${key} = ${old}`);
  }
  if (attributes.includes(block)) {
    const rest = attributes.replace(block, "");
    await (rest ? writeFile(attributesFile, rest) : rm(attributesFile));
    removed.push(`Removed ${line} from ${attributesFile}`);
  }
  return ok(`${removed.length ? removed.join("\n") : "Nothing to undo."}\n`);
}
