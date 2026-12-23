import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";

const forbidden = /(?:oxlint|eslint)-disable|@ts-(?:ignore|nocheck|expect-error)/u;
function check(path: string) {
  const source = readFileSync(path, "utf8");
  if (!forbidden.test(source)) return;
  const parsed = parseSync(path, source);
  for (const { value, start } of parsed.comments) {
    const match = forbidden.exec(value);
    if (!match) continue;
    const line = source.slice(0, start + 2 + match.index).split(/\r\n?|\n/u).length;
    console.error(`${path}:${line} Remove ${match[0]} and fix the underlying violation.`);
    process.exitCode = 1;
  }
  if (parsed.errors.length) {
    console.error(`${path} could not be scanned reliably. Fix the syntax errors.`);
    process.exitCode = 1;
  }
}
for (const dir of ["src", "tests", "scripts", "tools"]) {
  for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (file.isFile() && /\.[cm]?[jt]sx?$/u.test(file.name))
      check(join(file.parentPath, file.name));
  }
}
