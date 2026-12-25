interface GitChange {
  /** The arguments of git, for the text diff. */
  readonly args: readonly string[];
  /** The path of the file, or both paths for a rename. */
  readonly title: string;
  /** Absent if the file does not exist on this side. */
  readonly before?: string;
  readonly after?: string;
  /** False for a link, which has a path as its content. */
  readonly areFiles: boolean;
  /** False if the path has bytes that are not UTF-8. This program cannot give such a path to git. */
  readonly isTextPath: boolean;
}
interface Parts {
  readonly registers: boolean;
  readonly text: boolean;
}
export type Command =
  | { readonly kind: "driver"; readonly change: GitChange; readonly parts: Parts }
  | { readonly kind: "unmerged"; readonly path: string }
  | {
      readonly kind: "files";
      readonly before: string;
      readonly after: string;
      readonly parts: Parts;
      readonly exitCode: boolean;
    }
  | { readonly kind: "setup"; readonly force: boolean }
  | { readonly kind: "undo" }
  | { readonly kind: "help" }
  | { readonly kind: "invalid"; readonly message: string };

export const usage = `Usage: rdl-diff [--registers | --text] [--exit-code] <old.rdl> <new.rdl>
       rdl-diff setup [--force]
       rdl-diff setup --undo

  --registers  Show only the changes of the registers, all of them in full
  --text       Show only the text diff
  --exit-code  Exit with 3 for a breaking change, 2 if the files cannot be
               compared, and 0 for all else
  setup        Use rdl-diff for "git diff" of .rdl files in this repository
  --force      Replace a driver that .rdl files already have
  --undo       Remove what setup wrote
`;
const flags = ["--registers", "--text", "--exit-code", "--force", "--undo", "--help"] as const;
type Flag = (typeof flags)[number];
const isFlag = (argument: string): argument is Flag => flags.some((flag) => flag === argument);

const setupFlags: ReadonlySet<Flag> = new Set(["--force", "--undo"]);
const invalid = (message: string): Command => ({ kind: "invalid", message });
function setup(operands: readonly string[], given: ReadonlySet<Flag>): Command {
  const [flag, second] = given;
  if (operands.length) return invalid("setup takes no file");
  if (second) return invalid("setup takes only one option");
  if (flag && !setupFlags.has(flag)) return invalid(`setup does not take ${flag}`);
  return flag === "--undo" ? { kind: "undo" } : { kind: "setup", force: flag === "--force" };
}
/** Git gives seven arguments, or nine for a rename. A side that does not exist has the mode `.`. */
function driver(args: readonly string[], parts: Parts): Command {
  const [path = "", before = "", , oldMode = "", after = "", , newMode = "", newPath] = args;
  const change = {
    args,
    title: newPath === undefined || newPath === path ? path : `${path} → ${newPath}`,
    before: oldMode === "." ? undefined : before,
    after: newMode === "." ? undefined : after,
    isTextPath: !`${path}${newPath}`.includes("\uFFFD"),
    areFiles: [oldMode, newMode].every((mode) => mode === "." || mode.startsWith("100")),
  };
  return { kind: "driver", change, parts };
}
function files(values: readonly string[], given: ReadonlySet<Flag>, parts: Parts): Command {
  const [before, after] = values;
  const setupFlag = [...given].find((flag) => setupFlags.has(flag));
  if (setupFlag) return invalid(`${setupFlag} is only for setup`);
  if (before === undefined || after === undefined || values.length > 2)
    return invalid("Expected an old and a new file");
  if (!parts.registers && !parts.text) return invalid("Use --registers or --text, not both");
  const exitCode = given.has("--exit-code");
  if (!parts.registers && exitCode) return invalid("--exit-code needs the registers");
  return { kind: "files", before, after, parts, exitCode };
}
/** The call of git for one file. A file with a conflict has only a path. */
function gitCall(operands: readonly string[], parts: Parts): Command | undefined {
  const [path] = operands;
  if (operands.length === 7 || operands.length === 9) return driver(operands, parts);
  if (path !== undefined && operands.length === 1) return { kind: "unmerged", path };
}
export function parseArguments(argv: readonly string[], fromGit: boolean): Command {
  const first = argv.findIndex((argument) => !isFlag(argument));
  const end = argv.indexOf("--");
  const head = end < 0 ? argv : argv.slice(0, end);
  const tail = end < 0 ? [] : argv.slice(end + 1);
  const given = new Set(head.filter(isFlag));
  const parts = { registers: !given.has("--text"), text: !given.has("--registers") };
  const call = fromGit && gitCall(first < 0 ? [] : argv.slice(first), parts);
  if (call) return call;
  if (given.has("--help")) return { kind: "help" };
  const values = head.filter((argument) => !isFlag(argument));
  const unknown = values.find((argument) => /^-./u.test(argument));
  if (unknown) return invalid(`Unknown option ${unknown}`);
  const [command, ...rest] = values;
  if (command === "setup") return setup([...rest, ...tail], given);
  return files([...values, ...tail], given, parts);
}
