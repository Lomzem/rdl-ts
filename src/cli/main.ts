import { existsSync, rmSync, statSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import module from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { err, ok, type Result } from "../source/index.js";
import { parseArguments, usage, type Command, type GitChange, type Side } from "./args.js";
import { fileDiff, showDiff, treeDiff, wantsColor, type TextDiff } from "./git.js";
import { paint, plain, printable } from "./layout.js";
import type { Outcome, Request } from "./protocol.js";
import { compareRegisters } from "./registers.js";
import { setup, undo } from "./setup.js";

const status = { fine: 0, failed: 2, breaking: 3 } as const;
type Status = (typeof status)[keyof typeof status];

/** A pager that closes early is not a failure. */
let closedStatus: Status = status.fine;
process.stdout.on("error", () => process.exit(closedStatus));
function write(text: string) {
  return new Promise<void>((resolve) => {
    process.stdout.write(text, () => {
      resolve();
    });
  });
}
function complain(message: string): Status {
  process.stderr.write(`rdl-diff: ${message}\n`);
  return status.failed;
}
async function temporaryFolder() {
  const folder = await mkdtemp(join(tmpdir(), "rdl-diff-"));
  process.on("exit", () => {
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => process.exit(status.failed));

const columns = () => process.stdout.columns || Number(process.env.COLUMNS) || 80;
async function writeOutcome(outcome: Outcome, title: string, color: boolean, end = "\n") {
  if (outcome.kind === "identical") return;
  const heading = paint("title", `registers in ${printable(title)}`);
  const text =
    outcome.kind === "compared"
      ? `${heading}\n${outcome.report}${end}`
      : `${heading}: not compared, ${printable(outcome.reason)}\n`;
  await write(color ? text : plain(text));
}
/** The time in seconds that `git diff` waits at most for one file. The largest maps need about this. */
function timeLimit() {
  const seconds = Number(process.env.RDL_DIFF_TIMEOUT);
  return seconds > 0 ? seconds : 10;
}
const pathOf = ({ blob, file }: Side) => (blob === "." ? undefined : file);
const isFile = ({ blob, mode }: Side) => blob === "." || mode.startsWith("100");

async function gitDriver({ change, parts }: Extract<Command, { kind: "driver" }>): Promise<Status> {
  const { before, after, path, newPath } = change;
  const request: Request = {
    before: pathOf(before),
    after: pathOf(after),
    includes: false,
    width: columns(),
    full: !parts.text,
  };
  const registers: Promise<Outcome> =
    parts.registers && isFile(before) && isFile(after)
      ? compareRegisters(request, timeLimit())
      : Promise.resolve({ kind: "identical" });
  const [color, text, outcome] = await Promise.all([wantsColor(), textOf(change), registers]);
  await writeOutcome(outcome, path === newPath ? path : `${path} → ${newPath}`, color);
  if (!parts.text) return status.fine;
  const isShown = text.ok && (await showDiff(text.value, color));
  if (isShown || (await showDiff(fileDiff(before.file, after.file), color))) return status.fine;
  return complain(`git shows no text diff of ${path}`);
}
function textOf(change: GitChange): Promise<Result<TextDiff, string>> {
  return temporaryFolder().then(
    (folder) => treeDiff(change, folder),
    () => err("no temporary folder"),
  );
}
/** Another program cannot read a pipe such as `<(git show HEAD:a.rdl)` a second time. */
async function readable(path: string, name: string): Promise<Result<string, string>> {
  if (!existsSync(path)) return err(`${path} does not exist`);
  const found = statSync(path);
  if (found.isDirectory()) return err(`${path} is a folder`);
  if (found.isFile() || path === "/dev/null") return ok(path);
  const copy = join(await temporaryFolder(), name);
  await writeFile(copy, await readFile(path));
  return ok(copy);
}
const existing = (path: string) => (path === "/dev/null" ? undefined : path);
async function compareFiles(command: Extract<Command, { kind: "files" }>): Promise<Status> {
  const { parts, exitCode } = command;
  const before = await readable(command.before, "old.rdl");
  if (!before.ok) return complain(before.error);
  const after = await readable(command.after, "new.rdl");
  if (!after.ok) return complain(after.error);
  const request: Request = {
    before: existing(before.value),
    after: existing(after.value),
    includes: true,
    width: columns(),
    full: !parts.text,
  };
  const [color, outcome] = await Promise.all([
    wantsColor(),
    parts.registers ? compareRegisters(request) : ({ kind: "identical" } as const),
  ]);
  if (exitCode) closedStatus = statusOf(outcome);
  await writeOutcome(
    outcome,
    `${command.before} → ${command.after}`,
    color,
    parts.text ? "\n" : "",
  );
  if (parts.text && !(await showDiff(fileDiff(before.value, after.value), color)))
    return complain("git shows no text diff");
  return closedStatus;
}
function statusOf(outcome: Outcome): Status {
  if (outcome.kind === "skipped") return status.failed;
  return outcome.kind === "compared" && outcome.breaking ? status.breaking : status.fine;
}
async function report(result: Promise<Result<string, string>>): Promise<Status> {
  const finished = await result;
  if (!finished.ok) return complain(finished.error);
  await write(finished.value);
  return status.fine;
}
async function main(): Promise<Status> {
  const fromGit = process.env.GIT_DIFF_PATH_COUNTER !== undefined;
  const command = parseArguments(process.argv.slice(2), fromGit);
  switch (command.kind) {
    case "driver":
      return gitDriver(command);
    case "files":
      return compareFiles(command);
    case "unmerged":
      await write(`* Unmerged path ${command.path}\n`);
      return status.fine;
    case "setup":
      return report(setup(command.force));
    case "undo":
      return report(undo());
    case "help":
      await write(usage);
      return status.fine;
    case "invalid":
      return complain(`${command.message}\n${usage}`);
  }
}
module.enableCompileCache?.();
process.exit(await main());
