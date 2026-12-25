import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "rdl-install-"));
process.on("exit", () => {
  rmSync(folder, { recursive: true, force: true });
});
function run(command: string, args: readonly string[], env: Record<string, string> = {}) {
  const cwd = resolve(import.meta.dirname, "..");
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stderr}`);
  return result.stdout;
}
const tarballs = join(folder, "tarball");
run("bun", ["pm", "pack", "--destination", tarballs]);
const tarball = join(tarballs, readdirSync(tarballs)[0] ?? "");
const [npm, bun] = [join(folder, "npm"), join(folder, "bun")];
mkdirSync(npm);
run("npm", ["install", "--global", "--prefix", npm, tarball]);
run("bun", ["add", "--global", tarball], { BUN_INSTALL: bun });

const [before, after] = [join(folder, "old.rdl"), join(folder, "new.rdl")];
writeFileSync(before, "addrmap top { reg { field {} f; } a; };");
writeFileSync(after, "addrmap top { reg { field {} f; } b; };");
for (const program of [npm, bun].map((prefix) => join(prefix, "bin/rdl-diff")))
  assert.match(run(program, ["--registers", before, after]), /top\.b ≈ +name a → b/u);
console.log("npm and Bun install a working rdl-diff command from the package tarball.");
