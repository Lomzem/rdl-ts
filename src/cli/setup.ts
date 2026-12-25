import { err, ok, type Result } from "../source/index.js";
import { addBlock, isChanged, ownLine, removeBlock, type Block } from "./block.js";
import { otherDriver } from "./drivers.js";
import { ask, run } from "./git.js";
import { excerpt } from "./message.js";
import { readMetadata, replaceAll, type Change, type MetadataFile } from "./metadata.js";
import { driverCommand } from "./text-diff.js";

const key = "diff.rdl.command";
const settingLine = (command: string) => `\tcommand = "${command.replaceAll(/["\\]/gu, "\\$&")}"`;
const configBlock: Block = {
  section: '[diff "rdl"]',
  line: settingLine(driverCommand),
  unsigned: "ff09629e",
};
const attributesBlock: Block = { line: "*.rdl diff=rdl", unsigned: "ebe4e46f" };

interface State {
  readonly config: MetadataFile;
  readonly attributes: MetadataFile;
}
/** Setup and undo read this, plan both files from it, and then write once. */
async function readState(): Promise<Result<State, string>> {
  const folder = await ask(["rev-parse", "--git-common-dir"]);
  if (!folder.ok) return err("Run this in a git repository");
  const config = await readMetadata(folder.value, "config");
  if (!config.ok) return config;
  const attributes = await readMetadata(folder.value, "info/attributes");
  return attributes.ok ? ok({ config: config.value, attributes: attributes.value }) : attributes;
}
const change = (file: MetadataFile, text: string | undefined): Change[] =>
  text === file.text ? [] : [{ file, text }];

interface Setting {
  readonly scope: string;
  readonly command: string;
}
/** All drivers in the settings of git. The last one has the highest priority. */
async function configuredDrivers(): Promise<readonly Setting[]> {
  const { output } = await run("git", ["config", "-z", "--show-scope", "--get-all", key]);
  const cells = output.split("\0");
  return cells.flatMap((command, i) => (i % 2 ? [{ scope: cells[i - 1] ?? "", command }] : []));
}
const refresh = (text: string | undefined, block: Block) =>
  addBlock(text === undefined ? undefined : removeBlock(text, block), block);

/** The new content of both files, or the reason why setup does not write. */
function plan(
  { config, attributes }: State,
  drivers: readonly Setting[],
  other: string | undefined,
  force: boolean,
): Result<readonly Change[], string> {
  const oldLine = ownLine(config.text, configBlock);
  const isOwn = (command: string) => command === driverCommand || settingLine(command) === oldLine;
  const above = drivers.find(
    ({ scope, command }) => /^(?:worktree|command)$/u.test(scope) && !isOwn(command),
  );
  if (above?.scope === "worktree")
    return err(
      `${key} is in the configuration of this work tree, which has priority; ` +
        `delete it with: git config --worktree --unset-all ${key}`,
    );
  if (above)
    return err(`${key} is in the environment, which has priority; run setup without this setting`);
  const command = drivers.at(-1)?.command;
  const isOther = command !== undefined && !isOwn(command);
  if (isOther && !force) return err(`${key} is already "${excerpt(command)}"; --force replaces it`);
  if (other !== undefined && !force) return err(`${other}; --force replaces it`);
  const hasDriver = oldLine === configBlock.line && !isOther;
  const hasRule = ownLine(attributes.text, attributesBlock) !== undefined && other === undefined;
  return ok([
    ...change(config, hasDriver ? config.text : refresh(config.text, configBlock)),
    ...change(attributes, hasRule ? attributes.text : refresh(attributes.text, attributesBlock)),
  ]);
}
export async function setup(
  force: boolean,
  stop: AbortSignal,
): Promise<Result<readonly string[], string>> {
  const state = await readState();
  if (!state.ok) return state;
  const { config, attributes } = state.value;
  const [drivers, other] = [
    await configuredDrivers(),
    await otherDriver(attributes.path, attributesBlock.line),
  ];
  const changes = plan(state.value, drivers, other, force);
  if (!changes.ok) return changes;
  if (!changes.value.length) return ok(["Already set up. Nothing changed."]);
  const written = await replaceAll(changes.value, stop);
  if (!written.ok) return written;
  const summaries = new Map([
    [config, `${key}, which runs rdl-diff, or git alone if rdl-diff is missing`],
    [attributes, attributesBlock.line],
  ]);
  const isInstalled = (await run("sh", ["-c", "command -v rdl-diff"])).status === 0;
  return ok([
    ...changes.value.map(({ file }) => `${file.path}: ${summaries.get(file)}`),
    "Undo with: rdl-diff setup --undo",
    ...(isInstalled ? [] : ["rdl-diff is not on PATH, so git shows only the text diff"]),
  ]);
}
export async function undo(stop: AbortSignal): Promise<Result<readonly string[], string>> {
  const state = await readState();
  if (!state.ok) return state;
  const { config, attributes } = state.value;
  const blocks = [[config, configBlock] as const, [attributes, attributesBlock] as const];
  const edited = blocks.find(
    ([{ text }, block]) => ownLine(text, block) === undefined && isChanged(text, block),
  );
  if (edited)
    return err(
      `${edited[0].path}: the lines of setup have a change, so nothing was removed; ` +
        "delete them after the comment 'Written by \"rdl-diff setup\"', and run this again",
    );
  const changes = [
    ...change(config, config.text && removeBlock(config.text, configBlock)),
    ...change(attributes, attributes.text && removeBlock(attributes.text, attributesBlock)),
  ];
  if (!changes.length) return ok(["Setup wrote nothing here. Nothing changed."]);
  const written = await replaceAll(changes, stop);
  return written.ok ? ok(changes.map(({ file }) => `${file.path}: removed`)) : written;
}
