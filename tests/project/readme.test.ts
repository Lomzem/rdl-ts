import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function execute(block: string) {
  const dir = mkdtempSync(join(tmpdir(), "rdl-readme-"));
  const file = join(dir, "example.ts");
  const facade = fileURLToPath(new URL("../../src/index.js", import.meta.url));
  writeFileSync(
    file,
    `
    export const logs: unknown[][] = [];
    const console = { error: (...args: unknown[]) => { throw new Error(JSON.stringify(args)); }, log: (...args: unknown[]) => logs.push(args) };
    ${block.replaceAll('"@lomzem/rdl"', JSON.stringify(facade))}
  `,
  );
  const result: unknown = await import(file).finally(() => rmSync(dir, { recursive: true }));
  assert(result && typeof result === "object" && "logs" in result);
  return result.logs;
}

test("README examples query and export an array, analyze an edit, save a property and compare two maps", async () => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  const blocks = Array.from(readme.matchAll(/^```ts\r?\n([\s\S]*?)^```\s*$/gmu), (m) => m[1] ?? "");
  const results = await Promise.all(blocks.map(execute));
  const description: unknown = expect.stringContaining('desc = "Control block";');
  expect(results).toMatchObject([
    [
      [
        { path: "top.control[1]", address: 40n },
        [{ instance: { path: "top" } }, { instance: { path: "top.control[1]" } }],
      ],
      ["top.control.enable", 0, 0],
      [expect.stringContaining('"complete":true')],
      [
        expect.stringContaining("RDL_TOP_CONTROL_OFFSET"),
        expect.stringContaining("top.control[2]"),
      ],
    ],
    [
      ["State", 48],
      ["Mode", 0],
    ],
    [["valid", "valid"]],
    [[[{ documentId: "main", text: description }], [], []], [[{ id: "main", text: description }]]],
    [
      ["unchanged", 1, 1],
      ["added", "additive", { after: { path: "top.status" } }],
      [
        "changed",
        "breaking",
        {
          differences: [{ kind: "address", before: 4n, after: 8n }],
          fields: [{ differences: [{ kind: "property", name: "reset", impact: "behavior" }] }],
        },
      ],
    ],
  ]);
});
