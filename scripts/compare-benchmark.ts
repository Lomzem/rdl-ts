import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import { measure, type Timing } from "./compare-scenarios.js";

const sizes = [1000, 10_000, 65_535];
const budgets: Record<string, number> = {
  "no change": 300,
  "one change": 300,
  "one insert": 300,
  "all changed": 1000,
  // The two maps share the instances that did not change.
  "one edit": 300,
  "one edit, incomplete": 300,
};
const repeats = 7;
async function bundle() {
  const { outputFiles } = await build({
    entryPoints: ["scripts/compare-scenarios.ts"],
    bundle: true,
    minify: true,
    platform: "browser",
    format: "iife",
    globalName: "Compare",
    write: false,
    target: "es2022",
  });
  assert(outputFiles[0]);
  return outputFiles[0].text;
}
const call = `[${sizes.join()}].flatMap((size) => Compare.measure(size, ${repeats}))`;
async function inNode() {
  const dir = mkdtempSync(join(tmpdir(), "rdl-compare-"));
  const file = join(dir, "bench.cjs");
  const print = `for (const t of ${call}) console.log([t.count, t.scenario, t.runs].join("|"));`;
  writeFileSync(file, `${await bundle()}\n${print}`);
  const run = spawnSync("node", [file], { encoding: "utf8" });
  rmSync(dir, { recursive: true });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout
    .trim()
    .split("\n")
    .map((line): Timing => {
      const [count, scenario = "", runs = ""] = line.split("|");
      return { count: Number(count), scenario, runs: runs.split(",").map(Number) };
    });
}
function runWorker(script: string) {
  return new Promise<Timing[]>((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
    const worker = new Worker(url);
    worker.onmessage = (event: MessageEvent<Timing[]>) => resolve(event.data);
    worker.onerror = (event) => reject(Error(event.message));
  });
}
async function inWorker() {
  const code = await bundle();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  return page.evaluate(runWorker, `${code}\npostMessage(${call});`).finally(() => browser.close());
}
const runtimes: Record<string, () => Promise<Timing[]>> = {
  bun: async () => sizes.flatMap((size) => measure(size, repeats)),
  node: inNode,
  chromium: inWorker,
};
function report(runtime: string, timings: readonly Timing[]) {
  return timings.map(({ count, scenario, runs }) => {
    const sorted = [...runs].sort((a, b) => a - b);
    const at = (part: number) =>
      Math.round((sorted[Math.floor(part * (repeats - 1))] ?? 0) * 10) / 10;
    const budget = budgets[scenario] ?? 0;
    const row = { runtime, count, scenario, cold: Math.round(runs[0] ?? 0) };
    return { ...row, median: at(0.5), min: at(0), max: at(1), budget, met: at(0.5) <= budget };
  });
}
const selected = process.argv.slice(2);
for (const [name, run] of Object.entries(runtimes)) {
  if (selected.length && !selected.includes(name)) continue;
  console.table(report(name, await run()));
}
