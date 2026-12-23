import assert from "node:assert/strict";
import {
  openSource,
  apply,
  prepare,
  literal,
  compile,
  toJson,
  toCHeader,
  toMarkdown,
} from "../dist/index.js";

const text = "addrmap top { reg { field { reset=0; } data; } control; };\n";
const opened = openSource(text);
assert.ok(opened.ok);
const project = opened.value;
const report = project.analyze("default");
assert.ok(report.ok);
assert.equal(report.value.status, "valid");
const control = report.value.map.find("top.control");
assert.ok(control?.kind === "reg");
assert.equal(control.address, 0n);
const target = project.documents[0]?.nodes[0];
assert.ok(target);
const prepared = prepare(project, [
  {
    kind: "setProperty",
    target,
    property: "desc",
    expression: literal("Node test"),
  },
]);
assert.ok(prepared.ok);
assert.equal(prepared.value.analyses.default?.status, "valid");
const applied = apply(project, prepared.value);
assert.ok(applied.ok);
assert.equal(project.serialize()[0]?.text, text);
const saved = applied.value.serialize()[0]?.text;
assert.ok(saved);
assert.match(saved, /desc = "Node test";/);
const result = compile(saved);
assert.equal(result.status, "valid");
assert.equal(toJson(result.map).complete, true);
assert.ok(toMarkdown(result.map).ok);
assert.ok(toCHeader(result.map).ok);
console.log(`Built ESM package open/analyze/edit/save/export passed on Node ${process.version}.`);
