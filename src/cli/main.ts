import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import module from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { err, ok, type Result } from "../source/index.js";
import { parseArguments, usage, type Command } from "./args.js";
import { showFileDiff, startTextDiff, wantsColor } from "./git.js";
import { paint, plain, printable } from "./layout.js";
import { complain } from "./message.js";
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
function fail(message: string): Status {
  complain(message);
  return status.failed;
}
function onSignal(work: () => void) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, work);
}
/** A signal cannot come between the new folder and its removal, because no step waits. */
function temporaryFolder() {
  // Without a handler, a signal ends the program and skips the handler for its exit.
  onSignal(() => process.exit(status.failed));
  const folder = mkdtempSync(join(tmpdir(), "rdl-diff-"));
  process.on("exit", () => {
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}
/** Setup ends by itself, because it has to put the files back first. */
function stopOnSignal() {
  const controller = new AbortController();
  onSignal(() => {
    controller.abort();
  });
  return controller.signal;
}

const columns = () =>
  process.stdout.columns || Number(/^\d{1,5}$/u.exec(process.env.COLUMNS ?? "")?.[0]) || 80;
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
async function gitDriver({ change, parts }: Extract<Command, { kind: "driver" }>): Promise<Status> {
  const { args, title, before, after, areFiles, isTextPath } = change;
  if (!isTextPath) return fail(`${title} is not compared, because its name is not UTF-8`);
  const request = { before, after, includes: false, width: columns(), full: !parts.text };
  const showText = parts.text ? startTextDiff(args) : undefined;
  const [color, outcome] = await Promise.all([
    wantsColor(),
    parts.registers && areFiles ? compareRegisters(request, timeLimit()) : skipped,
  ]);
  await writeOutcome(outcome, title, color);
  return !showText || (await showText()) ? status.fine : fail("git shows no text diff");
}
const skipped: Outcome = { kind: "identical" };
/** Another program cannot read a pipe such as `<(git show HEAD:a.rdl)` a second time. */
async function readable(path: string, name: string): Promise<Result<string, string>> {
  if (!existsSync(path)) return err(`${path} does not exist`);
  const found = statSync(path);
  if (found.isDirectory()) return err(`${path} is a folder`);
  if (found.isFile() || path === "/dev/null") return ok(path);
  const copy = join(temporaryFolder(), name);
  await writeFile(copy, await readFile(path));
  return ok(copy);
}
const existing = (path: string) => (path === "/dev/null" ? undefined : path);
async function compareFiles(command: Extract<Command, { kind: "files" }>): Promise<Status> {
  const { parts, exitCode } = command;
  const before = await readable(command.before, "old.rdl");
  if (!before.ok) return fail(before.error);
  const after = await readable(command.after, "new.rdl");
  if (!after.ok) return fail(after.error);
  const request: Request = {
    before: existing(before.value),
    after: existing(after.value),
    includes: true,
    width: columns(),
    full: !parts.text,
  };
  const [color, outcome] = await Promise.all([
    wantsColor(),
    parts.registers ? compareRegisters(request) : skipped,
  ]);
  if (exitCode) closedStatus = statusOf(outcome);
  await writeOutcome(
    outcome,
    `${command.before} → ${command.after}`,
    color,
    parts.text ? "\n" : "",
  );
  if (parts.text && !(await showFileDiff(before.value, after.value)))
    return fail("git shows no text diff");
  return closedStatus;
}
function statusOf(outcome: Outcome): Status {
  if (outcome.kind === "skipped") return status.failed;
  return outcome.kind === "compared" && outcome.breaking ? status.breaking : status.fine;
}
async function report(result: Promise<Result<readonly string[], string>>): Promise<Status> {
  const finished = await result;
  if (!finished.ok) return fail(finished.error);
  await write(finished.value.map((line) => `${printable(line)}\n`).join(""));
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
      await write(`* Unmerged path ${printable(command.path)}\n`);
      return status.fine;
    case "setup":
      return report(setup(command.force, stopOnSignal()));
    case "undo":
      return report(undo(stopOnSignal()));
    case "help":
      await write(usage);
      return status.fine;
    case "invalid":
      complain(command.message);
      process.stderr.write(usage);
      return status.failed;
  }
}
module.enableCompileCache?.();
process.exit(
  await main().catch((error: unknown) =>
    fail(error instanceof Error ? error.message : String(error)),
  ),
);
