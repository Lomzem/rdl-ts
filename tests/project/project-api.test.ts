import { expect, test } from "bun:test";
import {
  open,
  openSource,
  compile,
  apply,
  prepare,
  parseDocument,
  parseExpression,
  walkSyntax,
  type ProjectInput,
} from "../../src/index.js";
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
  const target = [...walkSyntax(project.documents[0]?.nodes ?? [])].find(
    (n) => n.kind === "instance" && n.name === "ctrl",
  );
  if (!target) throw Error("Missing register");
  const candidate = unwrap(prepare(project, [{ kind: "rename", target, name: "status" }]));
  const updated = unwrap(apply(project, candidate));
  expect(updated.documents[0]?.parsed).not.toBe(project.documents[0]?.parsed);
  expect(updated.documents[1]?.parsed).toBe(project.documents[1]?.parsed);
  const node = updated.documents[1]?.nodes[0];
  if (!node) throw new Error("Missing field declaration");
  expect(project.documents[1]?.nodes[0]).toBe(node);
  expect(prepare(updated, [{ kind: "delete", target: node }], { mode: "sourceOnly" }).ok).toBe(
    true,
  );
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

test("serialization preserves malformed source, whitespace and mixed line endings", () => {
  for (const source of [text, "addrmap broken { /* unterminated", "😀\r\n\n", ""])
    expect(unwrap(openSource(source)).serialize()[0]?.text).toBe(source);
});
test("caller mutations cannot change permissions, source text, or macros", () => {
  const file = { id: "main", text, writable: true };
  const macros = { WIDTH: "1" };
  const p = unwrap(
    open({ files: [file], configurations: [{ id: "main", roots: ["main"], macros }] }),
  );
  file.writable = false;
  file.text = "changed";
  macros.WIDTH = "2";
  expect(p.serialize()).toEqual([{ id: "main", text, writable: true }]);
  expect(p.configurations[0]?.macros).toEqual({ WIDTH: "1" });
});
test("malformed runtime values cannot masquerade as limits, maps, or property component names", () => {
  const config = { id: "c", roots: ["main"] };
  const input = { files: [{ id: "main", text }], configurations: [config] };
  for (const malformed of [
    { configurations: [{ ...config, macros: [] }] },
    { configurations: [{ ...config, parameters: null }] },
    { limits: [] },
    { limits: null },
    { externalProperties: [{ name: "x", type: "string", origin: "x", components: ["bad"] }] },
  ]) {
    const r: unknown = Reflect.apply(open, undefined, [{ ...input, ...malformed }]);
    expect(r).toMatchObject({ error: { code: "invalid-input" } });
  }
});

test("every object that an analysis or a parse exposes is frozen", () => {
  const source = `enum mode { on = 1 { desc = "On"; }; };
    struct pair { bit low; accesstype access; };
    property tag { type = pair; component = reg; };
    property hidden { type = bit; component = field; default = 1; };
    signal { field_reset; } reset_n;
    \`define WORDS words[2] += 8
    addrmap top {
      default hw = r;
      reg word #(longint unsigned WIDTH = 32) {
        regwidth = WIDTH;
        tag = pair'{low: 1, access: rw};
        field { sw = rw; encode = mode; hidden; } a[3:0] = 2;
        field { ispresent = true; } b[4];
        b->next = a;
      };
      word \`WORDS;
      words->desc = "Words";
    };`;
  const reports = [
    source,
    source + "addrmap top { missing gone; constraint c { this; }; };",
  ].flatMap((input) => [compile(input), unwrap(unwrap(openSource(input)).analyze("default"))]);
  expect(reports.map((report) => report.status)).toEqual(["valid", "valid", "partial", "partial"]);
  const broken = source.replace("= 2;", "= ;") + "enum { @ = 1 };";
  const pending: unknown[] = reports.flatMap((report) =>
    report.status === "failed" ? [] : [report, report.map.at(8n)[0]?.instance],
  );
  pending.push(compile(broken), parseDocument(broken), parseDocument(source));
  pending.push(unwrap(parseExpression("a[1] + pair'{b: 2}")));
  const seen = new Set<unknown>([Object.prototype, Array.prototype, Function.prototype]);
  while (pending.length) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);
    if (!Object.isFrozen(value)) throw new Error("Not frozen: " + Object.keys(value).join());
    const nested: unknown[] = Object.values(value);
    pending.push(Object.getPrototypeOf(value), ...nested);
  }
});
