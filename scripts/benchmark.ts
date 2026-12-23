import assert from "node:assert/strict";
import { open } from "../src/index.js";

function sample(text: string, count: number) {
  const start = performance.now();
  const opened = open({
    files: [{ id: "main", text }],
    configurations: [{ id: "main", roots: ["main"] }],
  });
  assert(opened.ok);
  const result = opened.value.analyze("main");
  const elapsed = performance.now() - start;
  assert(result.ok);
  assert(result.value.status === "valid", JSON.stringify(result.value.diagnostics));
  assert.equal([...result.value.map.registers()].length, count);
  return elapsed;
}
function benchmark(count: number) {
  const text = `reg word { field { sw=rw; hw=r; } value[31:0]; };\naddrmap top {\n${Array.from({ length: count }, (_, i) => `word r${i};`).join("\n")}\n};\n`;
  const times = Array.from({ length: 5 }, () => sample(text, count)).sort((a, b) => a - b);
  const median = times[2];
  assert(median !== undefined);
  console.log(
    count +
      " registers, 5 samples, open + analyze median " +
      median.toFixed(2) +
      " ms (min " +
      Math.min(...times).toFixed(2) +
      ", max " +
      Math.max(...times).toFixed(2) +
      ")",
  );
  return median;
}
benchmark(20);
const small = benchmark(250);
const large = benchmark(1000);
console.log("time(1000)/time(250) = " + (large / small).toFixed(2));
