import { spawn } from "node:child_process";
import { err, ok, type Result } from "../source/index.js";
import { gatedTextDiff } from "./text-diff.js";

/** A program can stop before it reads its input. Its status tells the rest. */
const ignore = () => undefined;

interface RunOptions {
  readonly input?: string;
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
  { input = "", cwd, show = false }: RunOptions = {},
): Promise<Finished> {
  return new Promise((done) => {
    const child = spawn(program, args, {
      cwd,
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
    child.stdin?.on("error", ignore);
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
/** The text diff of one file. It prepares itself and then waits, so that the registers come first. */
export function startTextDiff(args: readonly string[]) {
  const child = spawn("sh", ["-c", gatedTextDiff, "rdl-diff", ...args], {
    stdio: ["pipe", "inherit", "inherit"],
  });
  child.stdin.on("error", ignore);
  const finished = new Promise<boolean>((done) => {
    child.on("error", () => {
      done(false);
    });
    child.on("close", (status) => {
      done(status === 0);
    });
  });
  return () => {
    child.stdin.end("show\n");
    return finished;
  };
}
/** Shows the diff of two files. The status 1 means that they differ, and the signal that a pager closed. */
export async function showFileDiff(before: string, after: string): Promise<boolean> {
  const color = process.env.NO_COLOR ? ["--no-color"] : [];
  const args = ["--no-pager", "diff", "--no-ext-diff", "--no-index", ...color, "--", before, after];
  const { status, signal } = await run("git", args, { show: true });
  return status === 0 || status === 1 || signal === "SIGPIPE";
}
