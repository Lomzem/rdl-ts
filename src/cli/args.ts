export interface GitChange {
  /** The arguments of git, for the text diff. */
  readonly args: readonly string[];
  /** The path of the file, or both paths for a rename. */
  readonly title: string;
  /** Absent if the file does not exist on this side. */
  readonly before?: string;
  readonly after?: string;
  /** False for a link, which has a path as its content. */
  readonly areFiles: boolean;
}
export interface Parts {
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

function setup(given: ReadonlySet<Flag>): Command {
  if (given.has("--undo")) return { kind: "undo" };
  return { kind: "setup", force: given.has("--force") };
}
/** Git gives seven arguments, or nine for a rename. A side that does not exist has the mode `.`. */
function driver(args: readonly string[], parts: Parts): Command {
  const [path = "", before = "", , oldMode = "", after = "", , newMode = "", newPath] = args;
  const change = {
    args,
    title: newPath === undefined || newPath === path ? path : `${path} → ${newPath}`,
    before: oldMode === "." ? undefined : before,
    after: newMode === "." ? undefined : after,
    areFiles: [oldMode, newMode].every((mode) => mode === "." || mode.startsWith("100")),
  };
  return { kind: "driver", change, parts };
}
function files(values: readonly string[], given: ReadonlySet<Flag>, parts: Parts): Command {
  const [before, after] = values;
  if (before === undefined || after === undefined || values.length > 2)
    return { kind: "invalid", message: "Expected an old and a new file" };
  if (!parts.registers && !parts.text)
    return { kind: "invalid", message: "Use --registers or --text, not both" };
  const exitCode = given.has("--exit-code");
  if (!parts.registers && exitCode)
    return { kind: "invalid", message: "--exit-code needs the registers" };
  return { kind: "files", before, after, parts, exitCode };
}
export function parseArguments(argv: readonly string[], fromGit: boolean): Command {
  const first = argv.findIndex((argument) => !isFlag(argument));
  const operands = first < 0 ? [] : argv.slice(first);
  const end = argv.indexOf("--");
  const head = end < 0 ? argv : argv.slice(0, end);
  const tail = end < 0 ? [] : argv.slice(end + 1);
  const given = new Set(head.filter(isFlag));
  const parts = { registers: !given.has("--text"), text: !given.has("--registers") };
  if (operands.length === 7 || operands.length === 9) return driver(operands, parts);
  const [path] = operands;
  // A file with a conflict has only a path.
  if (fromGit && path !== undefined && operands.length === 1) return { kind: "unmerged", path };
  if (given.has("--help")) return { kind: "help" };
  if (path === "setup" && end < 0 && head.every((value) => value === path || isFlag(value)))
    return setup(given);
  const values = head.filter((argument) => !isFlag(argument));
  const unknown = values.find((argument) => /^-./u.test(argument));
  if (unknown) return { kind: "invalid", message: `Unknown option ${unknown}` };
  return files([...values, ...tail], given, parts);
}
