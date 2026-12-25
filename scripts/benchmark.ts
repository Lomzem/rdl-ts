import assert from "node:assert/strict";
import { compile, openSource, type Analysis, type Project } from "../src/index.js";

const median = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? NaN;
function check(analysis: Analysis, count: number) {
  assert(analysis.status === "valid", JSON.stringify(analysis.diagnostics));
  assert.equal([...analysis.map.registers()].length, count);
}
function report(what: string, times: readonly number[]) {
  const result = median(times);
  const [least, most] = [Math.min(...times), Math.max(...times)].map((time) => time.toFixed(1));
  console.log(`${what}: median ${result.toFixed(1)} ms (${least} to ${most})`);
  return result;
}
function fresh(what: string, text: string, count: number, repeats: number) {
  if (repeats > 1) for (let i = 0; i < 3; i++) compile(text);
  const times = Array.from({ length: repeats }, () => {
    const start = performance.now();
    const analysis = compile(text);
    const time = performance.now() - start;
    check(analysis, count);
    return time;
  });
  return report(`${count} registers ${what}`, times);
}
const mapOf = (lines: readonly string[]) => `addrmap top {\n${lines.join("\n")}\n};\n`;
const numbers = (count: number) => Array.from({ length: count }, (_, i) => i);
function shared(count: number) {
  const type = "reg word { field { sw=rw; hw=r; } value[31:0]; };\n";
  const text = type + mapOf(numbers(count).map((i) => `word r${i};`));
  return fresh("of one type", text, count, 9);
}
const fields = numbers(8).map((i) => `field { sw=rw; hw=r; reset=${i}; } f${i}[4];`);
const distinctMap = (count: number) =>
  mapOf(numbers(count).map((i) => `reg {\n${fields.join("\n")}\n} r${i};`));
/** Every register has its own type, and the default limits must allow the largest count. */
const distinct = (count: number, repeats: number) =>
  fresh("of different types", distinctMap(count), count, repeats);
/** Types a property into one register, one character for each edit. */
function edits(count: number) {
  const text = distinctMap(count),
    at = text.indexOf("reset=3;", text.indexOf(`} r${count >> 1};`)),
    typed = "onread=rclr;";
  let project: Project | undefined;
  const times: number[] = [];
  for (let round = 0; round < 3; round++)
    for (let length = 0; length <= typed.length; length++) {
      const edited = text.slice(0, at) + typed.slice(0, length) + text.slice(at);
      const start = performance.now();
      const opened = openSource(edited, { previous: project });
      assert(opened.ok);
      const analysis = opened.value.analyze("default");
      times.push(performance.now() - start);
      assert(analysis.ok);
      if (length === typed.length) check(analysis.value, count);
      project = opened.value;
    }
  return report(`${count} registers of different types, one key`, times.slice(1));
}
/** Asks for the places of each instance, as an editor does after each key. */
function places(count: number) {
  const opened = openSource(distinctMap(count));
  assert(opened.ok);
  const analysis = opened.value.analyze("default");
  assert(analysis.ok && analysis.value.status === "valid");
  const { map } = analysis.value;
  const times = Array.from({ length: 9 }, () => {
    const start = performance.now();
    let known = 0;
    for (const instance of map.walk())
      if (map.source(instance) && map.definition(instance) && map.propertySource(instance, "reset"))
        known++;
    const time = performance.now() - start;
    assert.equal(known, count * fields.length);
    return time;
  });
  return report(`${count} registers of different types, the places of each instance`, times);
}
shared(20);
const few = shared(250),
  growth = shared(1000) / few / 4;
const [thousand, full] = [distinct(1000, 9), distinct(65_535, 1)];
const wideGrowth = full / thousand / 65.535;
const part = edits(1000) / thousand,
  asked = places(1000) / thousand;
console.log(`Time per register, 1000 registers to 250: ${growth.toFixed(2)}`);
console.log(`Time per register, 65535 registers to 1000: ${wideGrowth.toFixed(2)}`);
console.log(`One key to a new analysis: ${part.toFixed(2)}`);
console.log(`The places of each instance to a new analysis: ${asked.toFixed(2)}`);
if (process.argv.includes("--check")) {
  assert(growth <= 2, "The time for each register grows more than 2 times");
  assert(wideGrowth <= 4, "The time for each register of its own type grows more than 4 times");
  assert(full <= 30_000, "65535 registers of different types take more than 30 s");
  assert(asked <= 0.5, "The places of each instance take more than half of a new analysis");
  assert(part <= 0.5, "One key takes more than half of a new analysis");
}
