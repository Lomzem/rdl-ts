import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { err, ok, type Result } from "../source/index.js";
import type { GitChange, Side } from "./args.js";

interface RunOptions {
  readonly input?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  /** Sends the output to the user instead of returning it. */
  readonly show?: boolean;
}
interface Finished {
  /** Absent if the program did not start, or if a signal stopped it. */
  readonly status: number | null;
  readonly signal?: string | null;
  readonly output: string;
}
export function run(
  program: string,
  args: readonly string[],
  { input = "", env, cwd, show = false }: RunOptions = {},
): Promise<Finished> {
  return new Promise((done) => {
    const child = spawn(program, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", show ? "inherit" : "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => {
      done({ status: null, output: "" });
    });
    child.on("close", (status, signal) => {
      done({ status, signal, output: Buffer.concat(chunks).toString("utf8") });
    });
    child.stdin?.on("error", () => {
      // The program did not read its input. Its status tells the rest.
    });
    child.stdin?.end(input);
  });
}
export async function ask(
  args: readonly string[],
  options?: RunOptions,
): Promise<Result<string, string>> {
  const { status, output } = await run("git", args, options);
  return status === 0 ? ok(output.trimEnd()) : err(`git ${args[0]} failed`);
}
/** The decision of git: its settings, its pager and the terminal. `NO_COLOR` is above them. */
export async function wantsColor(): Promise<boolean> {
  if (process.env.NO_COLOR) return false;
  const terminal = Boolean(process.stdout.isTTY);
  const [answer, pager] = await Promise.all([
    ask(["config", "--get-colorbool", "color.diff", String(terminal)]),
    // This setting has no effect on the answer to the other question.
    ask(["config", "--type=bool", "--get", "color.pager"]),
  ]);
  if (!answer.ok) return terminal;
  const isPlainPager = process.env.GIT_PAGER_IN_USE && pager.ok && pager.value === "false";
  return answer.value === "true" && !isPlainPager;
}
const indexLine = (side: "a" | "b", path: string, mode: string, blob: string) =>
  `${mode} ${blob}\t${side}/${path}\0`;
const exists = ({ blob }: Side) => blob !== ".";
const isWorkingFile = ({ blob }: Side) => /^0+$/u.test(blob);

/** A diff that git can show. */
export interface TextDiff {
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}
/**
 * Lets git itself compare the two versions, as two trees that hold only this file. So the header,
 * the settings and the attributes are the same as without this driver. The new objects go to a
 * temporary folder, so the repository does not change.
 */
export async function treeDiff(
  { path, newPath, before, after, header }: GitChange,
  folder: string,
): Promise<Result<TextDiff, string>> {
  // A diff of two files outside git, by `git diff --no-index`, has no blob on either side.
  if (isWorkingFile(before) && isWorkingFile(after)) return err("no blobs");
  const repository = await ask(["rev-parse", "--git-path", "objects"]);
  if (!repository.ok) return repository;
  const known = [resolve(repository.value), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES];
  const objects = {
    GIT_OBJECT_DIRECTORY: join(folder, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: known.filter(Boolean).join(delimiter),
  };
  await mkdir(objects.GIT_OBJECT_DIRECTORY);
  const env = { ...objects, GIT_INDEX_FILE: join(folder, "index") };
  const blobOf = async (side: Side) =>
    isWorkingFile(side) ? ask(["hash-object", "-w", "--", side.file], { env }) : ok(side.blob);
  const [old, next] = [await blobOf(before), await blobOf(after)];
  if (!old.ok) return old;
  if (!next.ok) return next;
  const copied = /^copy from /mu.test(header);
  const lines = [
    exists(before) ? indexLine("a", path, before.mode, old.value) : "",
    exists(after) ? indexLine("b", newPath, after.mode, next.value) : "",
    copied ? indexLine("b", path, before.mode, old.value) : "",
  ];
  const added = await ask(["update-index", "-z", "--index-info"], { env, input: lines.join("") });
  if (!added.ok) return added;
  const tree = await ask(["write-tree", "--missing-ok"], { env });
  if (!tree.ok) return tree;
  const treeOf = async (side: Side, name: string) =>
    exists(side) ? ok(`${tree.value}:${name}`) : ask(["hash-object", "-t", "tree", "--stdin"]);
  const [a, b] = [await treeOf(before, "a"), await treeOf(after, "b")];
  if (!a.ok) return a;
  if (!b.ok) return b;
  const pairing = copied ? ["-C01%", "--find-copies-harder"] : ["-M01%"];
  return ok({ args: [...pairing, a.value, b.value], env: objects });
}
/** The diff of two files. It works outside a repository too. */
export const fileDiff = (before: string, after: string): TextDiff => ({
  args: ["--no-index", "--", before, after],
});
/**
 * Shows the diff that git makes without this driver. The status 1 means that the files differ, and
 * the signal means that the user closed the pager.
 */
export async function showDiff({ args, env }: TextDiff, color: boolean): Promise<boolean> {
  const native = ["--no-pager", "diff", "--no-ext-diff", `--color=${color ? "always" : "never"}`];
  const { status, signal } = await run("git", [...native, ...args], { env, show: true });
  return status === 0 || status === 1 || signal === "SIGPIPE";
}
