import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import {
  parseDocument,
  walkSyntax,
  documentOfNode,
  parseExpression,
} from "../../src/syntax/index.js";
import { evaluateExpression } from "../../src/values/index.js";
test("document expressions retain their physical ranges and can be evaluated directly", () => {
  const text =
    "addrmap top { external reg { field { posedge intr; } data[7:0]; } bank[2] @ longint'(1 + 2); };";
  const doc = parseDocument(text, "a");
  expect(doc.diagnostics).toEqual([]);
  const nodes = [...walkSyntax(doc)];
  for (const node of nodes) expect(documentOfNode(node)).toBe(doc);
  const bank = nodes.find((n) => n.kind === "instance" && n.name === "bank");
  assert(bank?.kind === "instance" && bank.address?.ast);
  expect(documentOfNode({ ...bank })).toBeUndefined();
  expect(bank.storage).toBe("external");
  expect(bank.address.ast.range).toEqual(bank.address.range);
  expect(evaluateExpression(bank.address.ast)).toEqual({
    ok: true,
    value: { kind: "integer", value: 3n, width: 64 },
  });
  const intr = nodes.find((n) => n.kind === "assignment");
  expect(intr?.modifier).toBe("posedge");
  expect(parseExpression("1; reset=2")).toMatchObject({ ok: false });
});
