import { expect, test } from "bun:test";
import {
  open,
  openSource,
  compile,
  openWithCache,
  readProjectState,
  type ProjectInput,
} from "../../src/project/index.js";
import { documentOfNode } from "../../src/syntax/index.js";
import type { Result } from "../../src/source/index.js";
function unwrap<T>(r: Result<T, unknown>) {
  if (!r.ok) throw new Error("Expected success");
  return r.value;
}
const text = "addrmap top {reg {field {} f;} ctrl;};";
test("open validates foreign keys, duplicate identities, include bindings and limits", () => {
  const files = [{ id: "a", text }];
  const c = { id: "one", roots: ["a"] };
  const binding = { from: "a", request: "foo", to: "a" };
  const bad: ProjectInput[] = [
    { files, configurations: [] },
    { files: [...files, ...files], configurations: [c] },
    { files, configurations: [c, c] },
    { files, configurations: [{ ...c, roots: ["missing"] }] },
    { files, configurations: [{ ...c, includes: [{ ...binding, to: "missing" }] }] },
    { files, configurations: [{ ...c, includes: [binding, binding] }] },
    { files, configurations: [c], limits: { instances: 0 } },
    { files, configurations: [c], limits: { includeDepth: 1 } },
  ];
  for (const input of bad) expect(open(input).ok).toBe(false);
  expect(compile(text, { limits: { syntaxDepth: NaN } })).toMatchObject({
    status: "failed",
    gaps: [],
    diagnostics: [{ code: "invalid-input" }],
  });
});
test("projects capture immutable sources and cache results separately by configuration", () => {
  const files = [{ id: "a", text, writable: false }];
  const c = { id: "one", roots: ["a"] };
  const project = unwrap(open({ files, configurations: [c, { ...c, id: "two", top: "missing" }] }));
  files.splice(0);
  c.roots.splice(0);
  expect(project.serialize()).toEqual([{ id: "a", text, writable: false }]);
  expect(Object.isFrozen(project.documents)).toBe(true);
  expect(Object.isFrozen(project.documents[0]?.nodes)).toBe(true);
  expect(Object.isFrozen(project.configurations[0]?.roots)).toBe(true);
  const a = unwrap(project.analyze("one"));
  expect(a.status).toBe("valid");
  expect(unwrap(project.analyze("one"))).toBe(a);
  expect(unwrap(project.analyze("two")).status).toBe("failed");
  expect(project.analyze("missing")).toMatchObject({
    ok: false,
    error: { code: "unknown-configuration" },
  });
});
test("locations count UTF-16 code units across CRLF and reject invalid ranges", () => {
  const project = unwrap(openSource("//😀\r\n" + text));
  const documentId = project.documents[0]?.id ?? "";
  expect(unwrap(project.locate({ documentId, start: 4, end: 7 }))).toEqual({
    documentId,
    start: { line: 0, column: 4 },
    end: { line: 1, column: 1 },
  });
  for (const [start, end] of [
    [-1, 0],
    [1, 0],
    [1, 999],
    [0.5, 1],
  ] as const)
    expect(project.locate({ documentId, start, end }).ok).toBe(false);
  expect(project.locate({ documentId: "missing", start: 0, end: 0 }).ok).toBe(false);
});
test("editing reuses unchanged parsed documents and isolates analysis caches", () => {
  const project = unwrap(openSource(text, { includes: { common: "field F {};" } }));
  const state = readProjectState(project);
  if (!state) throw new Error("Missing state");
  const files = project
    .serialize()
    .map((f, i) => (i === 0 ? { ...f, text: text.replace("ctrl", "status") } : f));
  const updated = unwrap(openWithCache({ ...state.input, files }, state));
  expect(updated.documents[0]?.parsed).not.toBe(project.documents[0]?.parsed);
  expect(updated.documents[1]?.parsed).toBe(project.documents[1]?.parsed);
  const node = updated.documents[1]?.nodes[0];
  if (!node) throw new Error("Missing field declaration");
  expect(documentOfNode(node)).toBe(project.documents[1]?.parsed);
  const a = unwrap(updated.analyze("default"));
  expect(a).not.toBe(unwrap(project.analyze("default")));
  expect(a.status === "valid" && a.map.find("top.status")?.kind).toBe("reg");
});
test("compile accepts nested includes, macros, external properties and parameter overrides", () => {
  const body = '`include "a"\naddrmap top #(longint COUNT=1){Word items[COUNT];};';
  const a = compile(body, {
    top: "top",
    parameters: { COUNT: "2" },
    includes: { a: '`include "b"\n', b: "reg Word {regwidth=`WIDTH; tag; field {} data;};" },
    macros: { WIDTH: "64" },
    externalProperties: [
      { name: "tag", type: "string", components: ["reg"], origin: "test", default: '"ok"' },
    ],
  });
  expect(a.diagnostics).toEqual([]);
  expect(a.status === "valid" && a.map.find("top.items[1]")).toMatchObject({
    address: 8n,
    properties: { tag: { state: "known", value: { kind: "string", value: "ok" } } },
  });
});
test("prototype-like identifiers are ordinary user keys", () => {
  const a = compile(
    "addrmap top #(longint constructor=3){reg {field {} __proto__;} toString[constructor];};",
  );
  expect(a.status === "valid" && a.map.find("top.toString[2].__proto__")?.kind).toBe("field");
});
