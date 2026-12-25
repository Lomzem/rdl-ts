import {
  chmodSync,
  constants,
  existsSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  access,
  chmod,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { err, ok, type Result } from "../source/index.js";

/** Bytes as Latin-1 text, so that each byte is one character and comes back unchanged. */
const bytes = "latin1";
export interface MetadataFile {
  readonly path: string;
  /** Absent if the file does not exist. */
  readonly text: string | undefined;
}
export interface Change {
  readonly file: MetadataFile;
  readonly text: string | undefined;
}
const hasCode = (error: unknown, code: string) =>
  error instanceof Error && "code" in error && error.code === code;
function attempt<T>(work: Promise<T>, failure: string): Promise<Result<T, string>> {
  return work.then(ok, (error: unknown) =>
    err(`${failure}: ${hasCode(error, "EEXIST") ? "a lock file exists" : codeOf(error)}`),
  );
}
const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown error";

/**
 * Reads a file of the repository. A link could lead to a file that other repositories use, so it is
 * refused.
 */
export async function readMetadata(
  folder: string,
  name: string,
): Promise<Result<MetadataFile, string>> {
  const root = await attempt(realpath(folder), `Cannot read ${folder}`);
  if (!root.ok) return root;
  const path = join(root.value, name);
  const parent = await realpath(dirname(path)).catch(() => dirname(path));
  const found = await lstat(path).catch(() => undefined);
  if (parent !== dirname(path) || found?.isSymbolicLink())
    return err(`${path} is a link, so nothing was written`);
  if (!found) return ok({ path, text: undefined });
  const text = await attempt(readFile(path, bytes), `Cannot read ${path}`);
  return text.ok ? ok({ path, text: text.value }) : text;
}

/** Undoes what is done so far. It also runs if a signal stops the program between two steps. */
class Transaction {
  private readonly steps: (() => void)[] = [];
  constructor() {
    process.on("exit", () => {
      for (const step of this.steps.reverse()) step();
    });
  }
  onFailure(step: () => void) {
    this.steps.push(step);
  }
  complete() {
    this.steps.length = 0;
  }
}
const lockOf = (path: string) => `${path}.lock`;
/** Writes the new text next to the file, under the name that also stops git from changing it. */
async function prepare({ file, text }: Change, transaction: Transaction) {
  const { path } = file;
  const failure = `Cannot write ${path}`;
  if (file.text !== undefined) {
    const isWritable = await attempt(access(path, constants.W_OK), failure);
    if (!isWritable.ok) return isWritable;
  }
  const created = await attempt(mkdir(dirname(path), { recursive: true }), failure);
  if (!created.ok) return created;
  if (created.value !== undefined)
    transaction.onFailure(() => {
      rmdirSync(dirname(path));
    });
  const mode = await lstat(path).then(
    (found) => found.mode,
    () => undefined,
  );
  const written = await attempt(
    writeFile(lockOf(path), text ?? "", { encoding: bytes, flag: "wx" }),
    failure,
  );
  if (!written.ok) return written;
  transaction.onFailure(() => {
    rmSync(lockOf(path), { force: true });
  });
  return mode === undefined ? written : attempt(chmod(lockOf(path), mode), failure);
}
function restore({ path, text }: MetadataFile) {
  if (text === undefined) rmSync(path, { force: true });
  else {
    writeFileSync(lockOf(path), text, bytes);
    if (existsSync(path)) chmodSync(lockOf(path), statSync(path).mode);
    renameSync(lockOf(path), path);
  }
}
/** Changes all files or none. */
export async function replaceAll(changes: readonly Change[]): Promise<Result<void, string>> {
  const transaction = new Transaction();
  for (const change of changes) {
    const prepared = await prepare(change, transaction);
    if (!prepared.ok) return prepared;
  }
  for (const { file } of changes) {
    const now = await readMetadata(dirname(file.path), basename(file.path));
    if (!now.ok) return now;
    if (now.value.text !== file.text) return err(`${file.path} changed at the same time`);
  }
  for (const { file, text } of changes) {
    const { path } = file;
    transaction.onFailure(() => {
      restore(file);
    });
    const removed = text === undefined ? rm(path) : rename(lockOf(path), path);
    const done = await attempt(removed, `Cannot write ${path}`);
    if (!done.ok) return done;
    if (text === undefined) await rm(lockOf(path), { force: true });
  }
  transaction.complete();
  return ok(undefined);
}
