import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ask, run } from "./git.js";
import { excerpt } from "./message.js";

const split = (output: string) => output.split("\0").filter(Boolean);

/** One line of a file with attributes. */
interface Rule {
  readonly file: string;
  readonly text: string;
  /** Absent for a macro, which gives a name to other attributes. */
  readonly pattern?: string;
  readonly macro?: string;
  readonly attributes: readonly string[];
}
/** A pattern with a space is in quotes. The white space can be a byte order mark. */
const ruleLine = /^\s*(?:\[attr\](?<macro>\S+)|"(?<quoted>(?:[^"\\]|\\.)*)"|(?<plain>[^\s#]\S*))/u;
function rulesOf(file: string, content: string): Rule[] {
  const lines = content.split("\n");
  return lines.flatMap((line) => {
    const found = ruleLine.exec(line);
    if (!found) return [];
    const { macro, quoted, plain } = found.groups ?? {};
    const attributes = line.slice(found[0].length).split(/\s+/u).filter(Boolean);
    return [{ file, text: line.trim(), macro, pattern: quoted ?? plain, attributes }];
  });
}

/** The macro `binary` is a part of git. */
function macrosWithDriver(rules: readonly Rule[]): ReadonlySet<string> {
  const names = new Set(["binary"]);
  let size = 0;
  while (size !== names.size) {
    size = names.size;
    for (const { macro, attributes } of rules)
      if (macro !== undefined && setsDriver(attributes, names)) names.add(macro);
  }
  return names;
}
const setsDriver = (attributes: readonly string[], macros: ReadonlySet<string>) =>
  attributes.some(
    (attribute) =>
      (/^-?diff(?:=|$)/u.test(attribute) && attribute !== "diff=rdl") || macros.has(attribute),
  );

/** One item of a pattern can be this character. A list with a range or a negation counts as each one. */
function canBe(item: string, character: string) {
  if (item === "?") return true;
  if (item.length === 1) return item === character;
  return /^\[[!^]|-/u.test(item) || item.slice(1, -1).includes(character);
}
/**
 * False only if no path with the end `.rdl` can match. This reads the pattern from its end. A pattern
 * with an escape or a named class counts as a match, because no such rule needs an exact answer.
 */
function canMatchRdl(pattern: string) {
  if (/\\|\[:/u.test(pattern)) return true;
  const items = pattern.match(/\[[!^]?\]?[^\]]*\]|./gsu) ?? [];
  for (const character of "ldr.") {
    const item = items.pop();
    if (item === "*") return true;
    if (item === undefined || !canBe(item, character)) return false;
  }
  return true;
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
async function readRules(path: string, name = path) {
  return rulesOf(name, await readFile(path, "utf8").catch(() => ""));
}
/** The rules after the own line of setup have priority over it. The other rules do not. */
function rulesAbove(rules: readonly Rule[], ownLine: string) {
  const own = rules.map(({ text }) => text).lastIndexOf(ownLine);
  return { hasOwn: own >= 0, rules: rules.slice(own + 1) };
}
/** The answer of git. It also knows attributes that are in no file, such as the ones of a commit. */
async function otherEffectiveDriver(files: readonly string[], cwd: string) {
  const paths = ["any.rdl", ...files.filter((path) => path.endsWith(".rdl"))];
  const input = paths.map((path) => `${path}\0`).join("");
  const { output } = await run("git", ["check-attr", "-z", "--stdin", "diff"], { cwd, input });
  const cells = output.split("\0");
  const at = cells.findIndex(
    (value, i) => i % 3 === 2 && value !== "unspecified" && value !== "rdl",
  );
  if (at >= 0) return `${cells[at - 2]} already has the attribute diff=${excerpt(cells[at] ?? "")}`;
}
/**
 * A rule that gives a driver to `.rdl` files, or can give one as soon as such a file exists. The own
 * line would have priority over it. If the own line is there already, then only the rules after it
 * can give another driver.
 */
export async function otherDriver(ownFile: string, ownLine: string): Promise<string | undefined> {
  const top = await ask(["rev-parse", "--show-cdup"]);
  const cwd = (top.ok && top.value) || ".";
  const listed = await run(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--", "*.rdl", ":(glob)**/.gitattributes"],
    { cwd },
  );
  const files = split(listed.output);
  const names = files.filter((path) => path.endsWith(".gitattributes"));
  const [own, ...others] = await Promise.all([
    readRules(ownFile),
    ...(await sharedFiles()).map((file) => readRules(file)),
    ...names.map((name) => readRules(join(cwd, name), name)),
  ]);
  const above = rulesAbove(own ?? [], ownLine);
  const all = [...(own ?? []), ...others.flat()];
  const macros = macrosWithDriver(all);
  const ignoreCase = await ask(["config", "--type=bool", "--get", "core.ignoreCase"]);
  const caseOf = (pattern: string) =>
    ignoreCase.ok && ignoreCase.value === "true" ? pattern.toLowerCase() : pattern;
  const isOther = ({ pattern, attributes }: Rule) =>
    pattern !== undefined && setsDriver(attributes, macros) && canMatchRdl(caseOf(pattern));
  const rule = (above.hasOwn ? above.rules : all).find(isOther);
  if (rule)
    return `the rule "${excerpt(rule.text)}" in ${rule.file} can set the diff of .rdl files`;
  return otherEffectiveDriver(files, cwd);
}
