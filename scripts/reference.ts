import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { compile, type Instance } from "../src/index.js";
function recordsFrom(text: string) {
  const parsed: unknown = JSON.parse(text);
  assert(Array.isArray(parsed));
  const rows: unknown[] = parsed;
  return rows.map((row) => {
    assert(row && typeof row === "object" && "path" in row && typeof row.path === "string");
    const record: Record<string, string> = { path: row.path };
    const entries: [string, unknown][] = Object.entries(row);
    for (const [key, value] of entries) {
      assert(typeof value === "string");
      record[key] = value;
    }
    return record;
  });
}
const python = process.env.RDL_REFERENCE_PYTHON ?? "python3";
for (const name of ["basic", "udp", "parameters", "arrays"]) {
  const file = `tests/fixtures/${name}.rdl`;
  const reference = spawnSync(python, ["scripts/reference.py", file], { encoding: "utf8" });
  if (reference.error) throw new Error(`Reference compiler failed: ${reference.error.message}`);
  if (reference.status !== 0) throw new Error(`Reference compiler failed: ${reference.stderr}`);

  const report = compile(readFileSync(file, "utf8"), { top: "top" });
  assert(report.status === "valid", JSON.stringify(report.diagnostics));
  const records: Record<string, string>[] = [];
  for (const node of report.map.walk()) {
    records.push(describe(node));
  }
  const expected = recordsFrom(reference.stdout);
  if (name === "arrays") {
    const ours = records.find((record) => record.path === "top");
    const theirs = expected.find((record) => record.path === "top");
    assert.equal(
      ours?.size,
      "84",
      "SystemRDL 2.0 section 5.1.2.5 excludes trailing stride padding",
    );
    assert.equal(theirs?.size, "96", "Pinned compiler trailing stride padding");
    assert.deepEqual(ours, { ...theirs, size: "84" });
    assert.deepEqual(
      records.filter((record) => record.path !== "top"),
      expected.filter((record) => record.path !== "top"),
      name,
    );
  } else {
    assert.deepEqual(records, expected, name);
  }
  console.log(`Compiler comparison passed: ${name}`);
}

function describe(node: Instance) {
  const record: Record<string, string> = { path: node.path };
  if ("address" in node) {
    record.address = String(node.address);
    record.size = String(node.size);
  }
  if (node.kind === "field") {
    record.lsb = String(node.lsb);
    record.msb = String(node.msb);
  }
  for (const prop of ["reset", "owner", "count"]) {
    const p = node.properties[prop];
    if (p?.state === "known" && (p.value.kind === "integer" || p.value.kind === "string"))
      record[prop] = String(p.value.value);
  }
  return record;
}
