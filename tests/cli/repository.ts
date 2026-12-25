import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const program = resolve(import.meta.dirname, "../../dist/rdl-diff.js");
const build = spawnSync(process.execPath, [
  resolve(import.meta.dirname, "../../scripts/build-cli.ts"),
]);
assert.equal(build.status, 0, String(build.stderr));
const folders: string[] = [];
export function removeFolders() {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
}
export function temporaryFolder() {
  const folder = mkdtempSync(join(tmpdir(), "rdl-diff-test-"));
  folders.push(folder);
  return folder;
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
  readonly root = join(temporaryFolder(), "work tree");
  readonly bin = temporaryFolder();
  constructor(runtime: Runtime = "bun", environment: Variables = {}) {
    mkdirSync(this.root);
    const script = `#!/bin/sh\nexec ${runtime} ${program} "$@"\n`;
    writeFileSync(join(this.bin, "rdl-diff"), script, { mode: 0o755 });
    this.environment = {
      PATH: `${this.bin}:${process.env.PATH ?? ""}`,
      HOME: this.bin,
      GIT_CONFIG_NOSYSTEM: "1",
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
  write(path: string, text: string | Uint8Array) {
    mkdirSync(dirname(join(this.root, path)), { recursive: true });
    writeFileSync(join(this.root, path), text);
  }
  commit(message = "c") {
    this.git("add", "-A");
    this.git("commit", "-q", "-m", message);
  }
}
