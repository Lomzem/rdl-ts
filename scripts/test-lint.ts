import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

type Fixture = [file: string, code: string, ...errors: string[]];
const boundary = "rdl(feature-boundary)";
const clean: Fixture[] = [
  ["src/index.ts", 'export * from "./syntax/index.js";'],
  ["src/source/internal.ts", "export const value = 1;"],
  ["src/source/index.ts", 'export { value } from "./internal.js";'],
  ["src/syntax/index.ts", 'export { value } from "../source/index.js";'],
  ["tests/callbacks.ts", "[1].map(a => [2].map(b => [3].map(c => a+b+c)));"],
  ["tests/strings.ts", 'export const sample = "// @ts-ignore";'],
  ["tests/clean.ts", 'import "../src/index.js";'],
  ["scripts/clean.mjs", 'import "../src/source/index.js";'],
];

const bad: Fixture[] = [
  [
    "src/source/unsafe.ts",
    "export const f = (x: unknown) => x as string;",
    "typescript(no-unsafe-type-assertion)",
  ],
  [
    "tests/nesting.ts",
    "[1].map(a => [2].map(b => [3].map(c => [4].map(d => a+b+c+d))));",
    "eslint(max-nested-callbacks)",
  ],
  ["src/export/value.ts", 'import "../values/index.js";', boundary],
  ["src/edit/value.ts", 'import "../values/index.js";', boundary],
  [
    "src/source/depth.ts",
    "export function f(x: number) { if(x) { if(x>1) { if(x>2) { if(x>3) return x; } } } }",
    "eslint(max-depth)",
  ],
  [
    "tests/ternary.ts",
    "export const f = (x: number) => x ? x > 2 ? 1 : 2 : 3;",
    "eslint(no-nested-ternary)",
  ],
  ["src/source/any.ts", "export type Value = any;", "typescript(no-explicit-any)"],
  ["src/source/comment.ts", "// @ts-ignore\nexport const x = 1;", "typescript(ban-ts-comment)"],
  [
    "src/source/assertion.ts",
    "export const f = (x?: string) => x!;",
    "typescript(no-non-null-assertion)",
  ],
  ["src/source/assign.ts", 'export const x = JSON.parse("1");', "typescript(no-unsafe-assignment)"],
  ["src/source/argument.ts", 'Math.abs(JSON.parse("1"));', "typescript(no-unsafe-argument)"],
  ["src/source/call.ts", 'JSON.parse("1")();', "typescript(no-unsafe-call)"],
  [
    "src/source/member.ts",
    'export const x = typeof JSON.parse("1").x;',
    "typescript(no-unsafe-member-access)",
  ],
  [
    "src/source/return.ts",
    'export const f = (): number => JSON.parse("1");',
    "typescript(no-unsafe-return)",
  ],
  [
    "src/source/switch.ts",
    'export function f(x: "a" | "b") { switch(x) { case "a": return 1; } }',
    "typescript(switch-exhaustiveness-check)",
  ],
  [
    "scripts/lines.ts",
    `export function f(x: number) {\n${"x++;\n".repeat(98)}return x;\n}`,
    "eslint(max-lines-per-function)",
  ],
  [
    "scripts/callbacks.mjs",
    "[1].map(a => [2].map(b => [3].map(c => a+b+c)));",
    "eslint(max-nested-callbacks)",
  ],
  [
    "tests/try.ts",
    "try { console.log(1); } catch(e) { console.error(e); }",
    "rdl(no-try)",
    "rdl(no-try)",
  ],
  ["src/source/throw.ts", "throw new Error();", "rdl(no-throw)"],
  ["src/source/disable.ts", "/* oxlint-disable */\nexport const x = 1;", "rdl(no-disable-comment)"],
  ["scripts/disable.ts", "export const x = 1; // eslint-disable-line", "rdl(no-disable-comment)"],
  ["src/flat.ts", "export const x = 1;", boundary],
  ["src/syntax/deep.ts", 'import "../source/internal.js";', boundary],
  ["src/syntax/dynamic.ts", 'export const load = () => import("../source/internal.js");', boundary],
  ["src/source/forbidden.ts", 'export * from "../syntax/index.js";', boundary],
  ["src/export/forbidden.ts", 'export { value } from "../syntax/index.js";', boundary],
  ["tests/deep.ts", 'import "../src/source/internal.js";', boundary],
  ["scripts/deep.mjs", 'import "../src/source/internal.js";', boundary],
  ["src/source/a.ts", 'import "./b.js";', "import(no-cycle)"],
  ["src/source/b.ts", 'import "./a.js";', "import(no-cycle)"],
];

const root = resolve(import.meta.dirname, "..");
function runLint(workspace: string, fixtures: Fixture[]) {
  for (const [file, code] of fixtures) {
    const path = join(workspace, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, code);
  }
  return spawnSync(
    join(root, "node_modules/.bin/oxlint"),
    ["--type-aware", "--format=json", "src", "tests", "scripts"],
    { cwd: workspace, encoding: "utf8" },
  );
}

function check(result: ReturnType<typeof runLint>, fixtures: Fixture[], status: number) {
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr || result.stdout);
  const report: unknown = JSON.parse(result.stdout);
  assert(
    report && typeof report === "object" && "number_of_files" in report && "diagnostics" in report,
  );
  assert.equal(report.number_of_files, fixtures.length);
  assert(Array.isArray(report.diagnostics));
  const actual: string[] = [];
  const diagnostics: unknown[] = report.diagnostics;
  for (const item of diagnostics) {
    assert(
      item &&
        typeof item === "object" &&
        "filename" in item &&
        "code" in item &&
        "severity" in item,
    );
    assert(typeof item.filename === "string" && typeof item.code === "string");
    assert.equal(item.severity, "error");
    actual.push(`${item.filename}: ${item.code}`);
  }
  const expected = fixtures.flatMap(([file, , ...rules]) =>
    rules.map((rule) => `${file}: ${rule}`),
  );
  assert.deepEqual(actual.sort(), expected.sort());
}

const cache = join(homedir(), ".cache");
mkdirSync(cache, { recursive: true });
const workspace = mkdtempSync(join(cache, "rdl-ts-lint-test-"));
mkdirSync(join(workspace, "tools"));
for (const file of ["tsconfig.json", ".oxlintrc.json", "tools/oxlint-rdl-plugin.mjs"]) {
  copyFileSync(join(root, file), join(workspace, file));
}
function scan() {
  return spawnSync(process.execPath, [join(root, "scripts/check-suppressions.ts")], {
    cwd: workspace,
    encoding: "utf8",
  });
}
const passing = runLint(workspace, clean);
const cleanScan = scan();
const failing = runLint(workspace, bad);
writeFileSync(
  join(workspace, "tools/disabled.mjs"),
  "/* oxlint-disable rdl/no-disable-comment */\n// @ts-nocheck\n// @ts-expect-error",
);
const badScan = scan();
rmSync(workspace, { recursive: true, force: true });
check(passing, clean, 0);
check(failing, [...clean, ...bad], 1);
console.log(
  `Oxlint passed ${clean.length} clean fixtures and reported the expected rules for ${bad.length} bad fixtures.`,
);
assert.equal(cleanScan.status, 0, cleanScan.stderr);
assert.equal(badScan.status, 1);
for (const directive of [
  "oxlint-disable",
  "eslint-disable",
  "@ts-ignore",
  "@ts-nocheck",
  "@ts-expect-error",
])
  assert(badScan.stderr.includes(directive), badScan.stderr);
assert.match(badScan.stderr, /tools[\\/]disabled.mjs/);
console.log("Suppression scanner rejected all five directives and accepted string literals.");
