import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

export const program = resolve(import.meta.dirname, "../../dist/rdl-diff.js");
const build = spawnSync(process.execPath, [
  resolve(import.meta.dirname, "../../scripts/build-cli.ts"),
]);
assert.equal(build.status, 0, String(build.stderr));
/** Without this reference, the garbage collector could close the input too early. */
let cleaner: ChildProcess | undefined;
let parent: string | undefined;
/**
 * Bun runs no code at the end of a run that stops early. So another program waits until this one
 * ends, which closes its input, and then removes all folders. Some can be read-only at that time.
 */
function createParent() {
  const folder = mkdtempSync(join(tmpdir(), "rdl-diff-test-"));
  const script = 'cat; chmod -R u+w "$0"; rm -rf "$0"';
  cleaner = spawn("sh", ["-c", script, folder], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  cleaner.unref();
  return folder;
}
export function temporaryFolder() {
  parent ??= createParent();
  return mkdtempSync(join(parent, "folder-"));
}
let programs: string | undefined;
/** The programs of this machine without an installed `rdl-diff`. */
function findPrograms() {
  const places = (process.env.PATH ?? "").split(delimiter).map((folder) => {
    if (!existsSync(join(folder, "rdl-diff"))) return folder;
    const links = temporaryFolder();
    for (const name of readdirSync(folder))
      if (name !== "rdl-diff") symlinkSync(join(folder, name), join(links, name));
    return links;
  });
  return places.join(delimiter);
}
export interface Ran {
  readonly status: number | null;
  readonly out: string;
  readonly errors: string;
}
type Variables = Readonly<Record<string, string>>;
export type Runtime = "bun" | "node";
/** A folder with a `rdl-diff` program on its own `PATH`, and with no settings of the user. */
export class Repository {
  readonly root: string;
  readonly bin = temporaryFolder();
  constructor(runtime: Runtime = "bun", environment: Variables = {}, name = "work tree") {
    this.root = join(temporaryFolder(), name);
    mkdirSync(this.root);
    const script = `#!/bin/sh\nexec ${runtime} ${program} "$@"\n`;
    writeFileSync(join(this.bin, "rdl-diff"), script, { mode: 0o755 });
    programs ??= findPrograms();
    this.environment = {
      PATH: this.bin + delimiter + programs,
      HOME: this.bin,
      GIT_CONFIG_NOSYSTEM: "1",
      // After a signal, a program that still ends would create a removed folder again for its cache.
      NODE_DISABLE_COMPILE_CACHE: "1",
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      GIT_AUTHOR_NAME: "a",
      GIT_AUTHOR_EMAIL: "a@example.com",
      GIT_COMMITTER_NAME: "a",
      GIT_COMMITTER_EMAIL: "a@example.com",
      LC_ALL: "C.UTF-8",
      TERM: "xterm",
      ...environment,
    };
    this.git("init", "-q", "-b", "main");
  }
  private readonly environment: Variables;
  run(command: string, args: readonly string[], options: { env?: Variables; input?: string } = {}) {
    const { env, input } = options;
    const result = spawnSync(command, args, {
      cwd: this.root,
      env: { ...this.environment, ...env },
      input,
      encoding: "utf8",
      maxBuffer: 100_000_000,
    });
    assert.ifError(result.error);
    return { status: result.status, out: result.stdout, errors: result.stderr } satisfies Ran;
  }
  /** The output of a git command that must succeed without a message. */
  git(...args: readonly string[]) {
    const { status, out, errors } = this.run("git", args);
    assert.equal(status, 0, `git ${args.join(" ")}\n${errors}`);
    return out;
  }
  tool(...args: readonly string[]) {
    return this.run("rdl-diff", args);
  }
  shell(script: string, env?: Variables) {
    return this.run("sh", ["-c", script], { env });
  }
  /** Its own process group can get a signal, as from a terminal. */
  start(script: string) {
    const options = { cwd: this.root, env: this.environment, detached: true } as const;
    return spawn("sh", ["-c", script], { ...options, stdio: "ignore" });
  }
  write(path: string, text: string | Uint8Array) {
    mkdirSync(dirname(join(this.root, path)), { recursive: true });
    writeFileSync(join(this.root, path), text);
  }
  commit(message = "c") {
    this.git("add", "-A");
    this.git("commit", "-q", "-m", message);
  }
}
