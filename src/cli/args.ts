export interface Side {
  readonly file: string;
  /** Git gives `.` for a side that does not exist, and only zeros for a file in the working tree. */
  readonly blob: string;
  readonly mode: string;
}
export interface GitChange {
  readonly path: string;
  readonly newPath: string;
  readonly before: Side;
  readonly after: Side;
  /** The extended header of git, such as `rename from`. Empty if the path is the same. */
  readonly header: string;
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

  --registers  Show only the changes of the registers, without a limit on lines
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
function driver(values: readonly string[], parts: Parts): Command {
  const [path = "", oldFile = "", oldBlob = "", oldMode = ""] = values;
  const [newFile = "", newBlob = "", newMode = "", newPath = path, header = ""] = values.slice(4);
  const before = { file: oldFile, blob: oldBlob, mode: oldMode };
  const after = { file: newFile, blob: newBlob, mode: newMode };
  return { kind: "driver", change: { path, newPath, before, after, header }, parts };
}
/** Git gives seven arguments, or nine for a rename, or only the path of a file with a conflict. */
export function parseArguments(argv: readonly string[], fromGit: boolean): Command {
  const given = new Set(argv.filter(isFlag));
  const values = argv.filter((argument) => !isFlag(argument));
  const [first, second] = values;
  const parts = { registers: !given.has("--text"), text: !given.has("--registers") };
  if (values.length === 7 || values.length === 9) return driver(values, parts);
  if (fromGit && first !== undefined && values.length === 1)
    return { kind: "unmerged", path: first };
  if (given.has("--help")) return { kind: "help" };
  if (first === "setup" && values.length === 1) return setup(given);
  const unknown = values.find((argument) => /^-./u.test(argument));
  if (unknown) return { kind: "invalid", message: `Unknown option ${unknown}` };
  if (first === undefined || second === undefined || values.length > 2)
    return { kind: "invalid", message: "Expected an old and a new file" };
  if (!parts.registers && !parts.text)
    return { kind: "invalid", message: "Use --registers or --text, not both" };
  if (!parts.registers && given.has("--exit-code"))
    return { kind: "invalid", message: "--exit-code needs the registers" };
  const exitCode = given.has("--exit-code");
  return { kind: "files", before: first, after: second, parts, exitCode };
}
