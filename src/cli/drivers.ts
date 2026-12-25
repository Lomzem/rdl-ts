import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ask, run } from "./git.js";

const split = (output: string) => output.split("\0").filter(Boolean);
/** A path that a pattern matches, if the pattern can match an `.rdl` file at all. */
function examples(pattern: string): string[] {
  const path = pattern
    .replace(/^\//u, "")
    .replaceAll(/\*+|\?/gu, "x")
    .replaceAll(/\[(?![!^])([^\]])[^\]]*\]/gu, "$1");
  if (path.endsWith(".rdl")) return [path];
  return /[*?]$/u.test(pattern) ? [`${path}.rdl`] : [];
}
/** Patterns with a space are in quotes. */
const patternOf = (line: string) => /^\s*(?:"((?:[^"\\]|\\.)*)"|([^\s#]\S*))/u.exec(line);
/** Paths that do not exist yet, but that a rule in this file is for. */
async function futurePaths(file: string, folder: string) {
  const text = await readFile(file, "utf8").catch(() => "");
  return [
    "any.rdl",
    ...text.split("\n").flatMap((line) => {
      const pattern = patternOf(line);
      return pattern ? examples(pattern[1] ?? pattern[2] ?? "") : [];
    }),
  ].map((path) => join(folder, path));
}
/** Attributes from outside the work tree. Git before 2.41 cannot tell where they are. */
async function sharedFiles() {
  const [system, global, set] = await Promise.all([
    ask(["var", "GIT_ATTR_SYSTEM"]),
    ask(["var", "GIT_ATTR_GLOBAL"]),
    ask(["config", "--type=path", "--get", "core.attributesFile"]),
  ]);
  const settings = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const usual = set.ok ? set.value : join(settings, "git/attributes");
  return [system.ok ? system.value : "", global.ok ? global.value : usual].filter(Boolean);
}
/**
 * The driver that an `.rdl` file has now, or gets as soon as it exists. The line of setup has
 * priority over each other file with attributes, so it would replace this driver.
 */
export async function otherDriver(ownFile: string): Promise<string | undefined> {
  const top = await ask(["rev-parse", "--show-cdup"]);
  const cwd = (top.ok && top.value) || ".";
  const listed = await run(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--", "*.rdl", ":(glob)**/.gitattributes"],
    { cwd },
  );
  const files = split(listed.output);
  const rules = files.filter((path) => path.endsWith(".gitattributes"));
  const future = await Promise.all([
    ...[ownFile, ...(await sharedFiles())].map((file) => futurePaths(file, "")),
    ...rules.map((file) => futurePaths(join(cwd, file), dirname(file))),
  ]);
  const paths = new Set([...files.filter((path) => path.endsWith(".rdl")), ...future.flat()]);
  const input = [...paths].map((path) => `${path}\0`).join("");
  const { output } = await run("git", ["check-attr", "-z", "--stdin", "diff"], { cwd, input });
  const cells = output.split("\0");
  const at = cells.findIndex(
    (value, i) => i % 3 === 2 && value !== "unspecified" && value !== "rdl",
  );
  if (at >= 0) return `${cells[at - 2]} already has the attribute diff=${cells[at]}`;
}
