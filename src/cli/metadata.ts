import {
  access,
  chmod,
  constants,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { err, ok, type Result } from "../source/index.js";
import { complain } from "./message.js";

/** Bytes as Latin-1 text, so that each byte is one character and comes back unchanged. */
const bytes = "latin1";
/** A file in the folder that git has for the repository. */
export interface MetadataFile {
  readonly folder: string;
  /** The path from the folder. */
  readonly name: string;
  readonly path: string;
  /** Absent if the file does not exist. */
  readonly text: string | undefined;
}
export interface Change {
  readonly file: MetadataFile;
  readonly text: string | undefined;
}
const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown error";
function attempt<T>(work: Promise<T>, failure: string): Promise<Result<T, string>> {
  return work.then(ok, (error: unknown) => err(`${failure}: ${codeOf(error)}`));
}
const isAbsent = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(codeOf(error));
/** What is at a path itself, without following a link. */
const lookAt = (path: string) =>
  lstat(path).then(ok, (error: unknown) =>
    isAbsent(error) ? ok(undefined) : err(`Cannot read ${path}: ${codeOf(error)}`),
  );

/**
 * Reads a file of the repository. A link could lead to a file that other repositories use, so it is
 * refused.
 */
export async function readMetadata(
  given: string,
  name: string,
): Promise<Result<MetadataFile, string>> {
  const root = await attempt(realpath(given), `Cannot read ${given}`);
  if (!root.ok) return root;
  const folder = root.value;
  const path = join(folder, name);
  for (const place of [dirname(path), path]) {
    const found = await lookAt(place);
    if (!found.ok) return found;
    if (found.value?.isSymbolicLink()) return err(`${place} is a link, so nothing was written`);
    if (!found.value) return ok({ folder, name, path, text: undefined });
  }
  const text = await attempt(readFile(path, bytes), `Cannot read ${path}`);
  return text.ok ? ok({ folder, name, path, text: text.value }) : text;
}

/**
 * Both are next to the config, also for a file in a subfolder. So they can go away if the subfolder
 * becomes read-only, and the lock of the config is the one that git uses.
 */
const temporaryPath = ({ folder, path }: MetadataFile, end: string) =>
  join(folder, basename(path) + end);
const lockOf = (file: MetadataFile) => temporaryPath(file, ".lock");
const backupOf = (file: MetadataFile) => temporaryPath(file, ".before-rdl-diff");

/** What to undo if a later step fails. */
class Transaction {
  private readonly temporary = new Set<string>();
  private readonly folders = new Set<string>();
  private readonly replaced = new Set<MetadataFile>();
  addTemporary(path: string) {
    this.temporary.add(path);
  }
  addFolder(path: string) {
    this.folders.add(path);
  }
  addReplaced(file: MetadataFile) {
    this.replaced.add(file);
  }
  keep() {
    this.folders.clear();
    this.replaced.clear();
  }
  /** Restores each file and removes the temporary ones. The result is what this could not do. */
  async end(): Promise<readonly string[]> {
    const problems: string[] = [];
    const left: string[] = [];
    const remove = async (path: string, work: Promise<void>) => {
      if (!(await attempt(work, "")).ok) left.push(path);
    };
    for (const file of this.replaced) {
      const backup = backupOf(file);
      if (file.text === undefined) await remove(file.path, rm(file.path, { force: true }));
      else if (!(await attempt(rename(backup, file.path), "")).ok) {
        this.temporary.delete(backup);
        problems.push(`${file.path} is not restored, its old content is in ${backup}`);
      }
    }
    for (const path of this.temporary) await remove(path, rm(path, { force: true }));
    for (const path of this.folders) await remove(path, rmdir(path));
    return left.length ? [...problems, `delete ${left.join(" and ")}`] : problems;
  }
}

/** Creates the lock with the new text, and a copy of the old file. */
async function prepare({ file, text }: Change, transaction: Transaction) {
  const { path } = file;
  const failure = `Cannot write ${path}`;
  const created = await attempt(mkdir(dirname(path), { recursive: true }), failure);
  if (!created.ok) return created;
  if (created.value !== undefined) transaction.addFolder(dirname(path));
  for (const place of file.text === undefined ? [dirname(path)] : [dirname(path), path]) {
    const isWritable = await attempt(access(place, constants.W_OK), failure);
    if (!isWritable.ok) return isWritable;
  }
  const found = await lookAt(path);
  if (!found.ok) return found;
  const create = async (target: string, content: string) => {
    const mode = found.value ? 0o600 : 0o666;
    await writeFile(target, content, { encoding: bytes, flag: "wx", mode });
    transaction.addTemporary(target);
    if (found.value) await chmod(target, found.value.mode);
  };
  const lock = lockOf(file);
  const locked = await create(lock, text ?? "").then(ok, (error: unknown) =>
    codeOf(error) === "EEXIST"
      ? err(`${failure}: ${lock} exists, delete it if no other program is at work`)
      : err(`${failure}: ${codeOf(error)}`),
  );
  if (!locked.ok || file.text === undefined) return locked;
  // A run that did not finish can leave a copy. The file has its lines, so nobody needs the copy.
  const backup = backupOf(file);
  return attempt(
    rm(backup, { force: true }).then(() => create(backup, file.text ?? "")),
    failure,
  );
}
async function perform(
  changes: readonly Change[],
  transaction: Transaction,
  stop: AbortSignal,
): Promise<Result<void, string>> {
  for (const change of changes) {
    const prepared = await prepare(change, transaction);
    if (!prepared.ok) return prepared;
  }
  for (const { file } of changes) {
    const now = await readMetadata(file.folder, file.name);
    if (!now.ok) return now;
    if (now.value.text !== file.text) return err(`${file.path} changed at the same time`);
  }
  for (const { file, text } of changes) {
    const { path } = file;
    const work = text === undefined ? rm(path) : rename(lockOf(file), path);
    const done = await attempt(work, `Cannot write ${path}`);
    if (!done.ok) return done;
    transaction.addReplaced(file);
  }
  return stop.aborted ? err("Interrupted, so nothing was written") : ok(undefined);
}
/** Changes all files or none. */
export async function replaceAll(
  changes: readonly Change[],
  stop: AbortSignal,
): Promise<Result<void, string>> {
  const transaction = new Transaction();
  const result = await perform(changes, transaction, stop);
  if (result.ok) transaction.keep();
  const problems = await transaction.end();
  if (!result.ok) return err([result.error, ...problems].join("; "));
  if (problems.length) complain(problems.join("; "));
  return result;
}
