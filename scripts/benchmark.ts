import assert from "node:assert/strict";
import { spyOn } from "bun:test";
import { open } from "../src/index.js";
import * as preprocessing from "../src/preprocess/index.js";
import * as syntax from "../src/syntax/index.js";
import * as elaboration from "../src/elaborate/index.js";
import * as mapping from "../src/map/index.js";

const times = { preprocess: 0, parse: 0, elaborate: 0, map: 0 };
type Phase = keyof typeof times;
function timed<Args extends unknown[], Result>(phase: Phase, fn: (...args: Args) => Result) {
  return (...args: Args) => {
    const start = performance.now();
    const result = fn(...args);
    times[phase] += performance.now() - start;
    return result;
  };
}
const preprocess = preprocessing.preprocess;
const parseDocument = syntax.parseDocument;
const elaborate = elaboration.elaborate;
const createMap = mapping.createMap;
const probes = [
  spyOn(preprocessing, "preprocess").mockImplementation(timed("preprocess", preprocess)),
  spyOn(syntax, "parseDocument").mockImplementation(timed("parse", parseDocument)),
  spyOn(mapping, "createMap").mockImplementation(timed("map", createMap)),
  spyOn(elaboration, "elaborate").mockImplementation(timed("elaborate", elaborate)),
];
function sample(text: string, count: number) {
  for (const probe of probes) probe.mockClear();
  times.preprocess = times.parse = times.elaborate = times.map = 0;
  const start = performance.now();
  const opened = open({
    files: [{ id: "main", text }],
    configurations: [{ id: "main", roots: ["main"] }],
  });
  assert(opened.ok);
  const physicalParse = times.parse;
  const result = opened.value.analyze("main");
  const total = performance.now() - start;
  assert(result.ok);
  assert(result.value.status === "valid", JSON.stringify(result.value.diagnostics));
  assert.equal([...result.value.map.registers()].length, count);
  for (const probe of probes) assert(probe.mock.calls.length > 0);
  const nested = times.preprocess + times.map + (times.parse - physicalParse);
  return { ...times, elaborate: times.elaborate - nested, total };
}
function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const [min, q1, , median, , q3, max] = sorted;
  assert(
    min !== undefined &&
      q1 !== undefined &&
      median !== undefined &&
      q3 !== undefined &&
      max !== undefined,
  );
  return { min, median, max, iqr: q3 - q1 };
}
function benchmark(count: number) {
  const text = `reg word { field { sw=rw; hw=r; } value[31:0]; };\naddrmap top {\n${Array.from({ length: count }, (_, i) => `word r${i};`).join("\n")}\n};\n`;
  for (let i = 0; i < 3; i++) sample(text, count);
  const samples = Array.from({ length: 7 }, () => sample(text, count));
  const { median, min, max, iqr } = stats(samples.map((s) => s.total));
  console.log(
    `${count} registers, open + analyze median ${median.toFixed(2)} ms (min ${min.toFixed(2)}, max ${max.toFixed(2)}, IQR ${iqr.toFixed(2)})`,
  );
  const phases: Phase[] = ["preprocess", "parse", "elaborate", "map"];
  for (const phase of phases) {
    const duration = stats(samples.map((s) => s[phase])).median;
    console.log(`  ${phase} ${duration.toFixed(2)} ms`);
  }
  return median;
}
console.log("3 warmups, 7 fresh projects per size. Phase times are exclusive medians.");
benchmark(20);
const small = benchmark(250);
const large = benchmark(1000);
const ratio = large / small;
console.log("time(1000)/time(250) = " + ratio.toFixed(2));
if (process.argv.includes("--check")) assert(ratio <= 6, "Median scaling ratio exceeds 6");
