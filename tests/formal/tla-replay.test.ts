import assert from "node:assert/strict";
import { expect, test } from "bun:test";
import {
  createLineIndex,
  createProvenanceIndex,
  locateOffset,
  lookupOrigin,
  offsetFromPosition,
  provenanceForRange,
  type Result,
} from "../../src/source/index.js";
import { preprocess, type PreprocessResult } from "../../src/preprocess/index.js";
import { parseDocument, parseExpression, walkSyntax } from "../../src/syntax/index.js";
import { evaluateExpression, type RdlValue } from "../../src/values/index.js";
import { createMap, type Analysis } from "../../src/map/index.js";
import { elaborate } from "../../src/elaborate/index.js";
import { open, type Project } from "../../src/project/index.js";
import { prepare, apply, type EditCommand } from "../../src/edit/index.js";
import { toJson, toMarkdown, toCHeader } from "../../src/export/index.js";
import {
  compareMaps,
  type ComponentInstance,
  type InstancePair,
  type MapComparison,
} from "../../src/compare/index.js";
import source from "../../spec/tla/vectors/Source.json" with { type: "json" };
import preprocessCases from "../../spec/tla/vectors/Preprocess.json" with { type: "json" };
import syntax from "../../spec/tla/vectors/Syntax.json" with { type: "json" };
import values from "../../spec/tla/vectors/Values.json" with { type: "json" };
import maps from "../../spec/tla/vectors/Map.json" with { type: "json" };
import elaboration from "../../spec/tla/vectors/Elaborate.json" with { type: "json" };
import addresses from "../../spec/tla/vectors/Address.json" with { type: "json" };
import layouts from "../../spec/tla/vectors/Layout.json" with { type: "json" };
import projects from "../../spec/tla/vectors/Project.json" with { type: "json" };
import reuse from "../../spec/tla/vectors/Reuse.json" with { type: "json" };
import edits from "../../spec/tla/vectors/Edit.json" with { type: "json" };
import exportsCases from "../../spec/tla/vectors/Export.json" with { type: "json" };
import comparisons from "../../spec/tla/vectors/Compare.json" with { type: "json" };

function unwrap<T>(r: Result<T, { code: string }>) {
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}
function code(r: Result<unknown, { code: string }>) {
  return r.ok ? "ok" : r.error.code;
}
test("Source: line and provenance searches agree at every offset", () => {
  const lines = createLineIndex("a\r\nb\rc\n");
  for (const v of source) {
    const p = locateOffset(lines, v.offset);
    assert(p);
    expect(p).toEqual({ line: v.line, column: v.column });
    expect(offsetFromPosition(lines, p)).toBe(v.back);
    const segment = (start: number, end: number) => ({
      start,
      end,
      source: { documentId: "a", start, end },
      generated: false,
    });
    const second = { ...segment(v.cut, 7), generated: v.generated };
    second.source = { documentId: "b", start: 10, end: v.generated ? 13 : 17 - v.cut };
    const origins = [segment(0, v.cut), second];
    const index = createProvenanceIndex(origins, lines);
    assert(index);
    expect(lookupOrigin(index, v.offset)).toEqual(origins[v.origin]);
    const place = provenanceForRange(index, "expanded", { start: v.offset, end: v.offset });
    const documentId = v.offset < v.cut ? "a" : "b";
    expect(place.range).toEqual({ documentId, start: v.lo, end: v.hi });
  }
});

function expanded(result: PreprocessResult) {
  const unit = result.units[0];
  assert(unit);
  let end = 0;
  for (const o of unit.origins) {
    expect(o.start).toBe(end);
    expect(o.end).toBeGreaterThan(end);
    end = o.end;
  }
  expect(end).toBe(unit.text.length);
  return unit;
}
test("Preprocess: nested branches, cyclic includes and bounded output", () => {
  const roots = ["a"];
  for (const v of preprocessCases) {
    if (v.kind === "branch") {
      assert(v.output !== undefined);
      const text = "\x60ifdef P\n\x60ifdef A\nX\n\x60elsif B\nY\n\x60else\nZ\n\x60endif\n\x60endif";
      const macros = { ...(v.p && { P: "" }), ...(v.a && { A: "" }), ...(v.b && { B: "" }) };
      const result = preprocess({ roots, files: [{ id: "a", text }], macros });
      expect(result.complete).toBe(true);
      expect(expanded(result).text.replace(/\s/g, "")).toBe(v.output);
    } else if (v.kind === "include") {
      const files = [
        { id: "a", text: '\x60include "b"' },
        { id: "b", text: v.cycle ? '\x60include "a"' : "Q" },
      ];
      const includes = [
        { from: "a", request: "b", to: "b" },
        { from: "b", request: "a", to: "a" },
      ];
      const result = preprocess({ roots, files, includes, limits: { includeDepth: v.limit } });
      expect(result.diagnostics.map((d) => d.code)).toEqual(v.rejected ? ["include-depth"] : []);
      assert(v.separators !== undefined);
      expect(expanded(result).text).toBe((v.rejected ? "" : "Q") + " ".repeat(v.separators));
    } else if (v.kind === "macro") {
      assert(v.repeated !== undefined && v.count !== undefined);
      const result = preprocess({
        roots,
        files: [{ id: "a", text: "a\x60M\x60M c" }],
        macros: { M: "xx" },
        limits: { expandedCharacters: v.limit, repeatedCharacters: v.repeated },
      });
      expect(result.gaps.map((d) => d.code)).toEqual(v.length === 7 ? [] : ["expansion-limit"]);
      const unit = expanded(result);
      expect(unit.text).toBe("axxxx c".slice(0, v.length));
      expect(unit.origins.length).toBe(v.count);
    } else if (v.kind === "read") {
      assert(v.pad !== undefined && v.calls !== undefined);
      const result = preprocess({
        roots,
        files: [{ id: "a", text: `\`M${v.calls}${" ".repeat(v.pad)}` }],
        macros: { M0: "", M1: "`M0`M0", M2: "`M1`M1", M3: "`M2`M2" },
        limits: { repeatedCharacters: v.repeated },
      });
      expect(result.gaps.map((d) => d.code)).toEqual(v.complete ? [] : ["expansion-limit"]);
      if (v.complete) expect(expanded(result).text).toBe(" ".repeat(v.pad));
    } else if (v.kind === "skip" || v.kind === "error") {
      assert(v.count !== undefined && v.skipped !== undefined && v.done !== undefined);
      const line = v.kind === "skip" ? '\x60include "h"\n' : "\x60Z";
      const header = "\x60ifdef Q\n" + "x".repeat(v.skipped) + "\n\x60endif";
      const result = preprocess({
        roots,
        files: [
          { id: "a", text: line.repeat(v.count) },
          ...(v.kind === "skip" ? [{ id: "h", text: header }] : []),
        ],
        includes: [{ from: "a", request: "h", to: "h" }],
        limits: { repeatedCharacters: v.repeated },
      });
      const errors = Array<string>(v.kind === "error" ? v.done : 0).fill("undefined-macro");
      expect(result.gaps.map((d) => d.code)).toEqual(
        v.complete ? errors : [...errors, "expansion-limit"],
      );
    } else {
      assert(v.kind === "perl" && v.complete !== undefined && v.count !== undefined);
      const result = preprocess({
        roots,
        files: [{ id: "a", text: "a<%%>bc" }],
        limits: { expandedCharacters: v.limit },
      });
      expect(result.complete).toBe(v.complete);
      expect(result.gaps.map((d) => d.code)).toEqual(
        v.length === 4 ? ["unsupported-perl"] : ["unsupported-perl", "expansion-limit"],
      );
      const unit = expanded(result);
      expect(unit.text).toBe("a bc".slice(0, v.length));
      expect(unit.origins.length).toBe(v.count);
    }
  }
});
test("Syntax: recovery resumes at the next assignment within the depth limit", () => {
  for (const v of syntax) {
    const expr = v.bad ? "" : "(".repeat(v.n) + "1" + ")".repeat(v.n);
    const text = "addrmap t {a=" + expr + ";" + " ".repeat(v.gap) + "b=2;};";
    const doc = parseDocument(text, "t", { syntaxDepth: v.limit });
    expect(doc.diagnostics.some((d) => d.code === "resource.syntax-depth")).toBe(v.blocked);
    expect(doc.nodes.length).toBe(v.blocked ? 0 : 1);
    if (v.blocked) continue;
    const parent = doc.nodes[0];
    assert(parent);
    expect(parent.range).toMatchObject({ start: 0, end: v.parentEnd });
    expect(parent.children).toHaveLength(2);
    const [a, b] = parent.children;
    expect(a).toMatchObject({ recovered: v.recovered, range: { start: 11, end: v.firstEnd } });
    expect(b).toMatchObject({
      recovered: false,
      range: { start: v.secondStart, end: v.secondEnd },
    });
    expect(doc.diagnostics.some((d) => d.code === "syntax.parse")).toBe(v.bad);
  }
});

const operands = {
  integer: { kind: "integer", width: 1, value: 1n },
  zero: { kind: "integer", width: 1, value: 0n },
  boolean: { kind: "boolean", value: true },
  string: { kind: "string", value: "a" },
  enum: { kind: "enum", enumName: "E", memberName: "one", width: 1, value: 1n },
  enumType: { kind: "enumType", name: "E", members: [] },
  array: { kind: "array", elements: [] },
  struct: { kind: "struct", structType: "S", fields: {} },
  reference: { kind: "reference", path: [{ name: "a" }] },
} satisfies Record<string, RdlValue>;
const byName = new Map<string, RdlValue>(Object.entries(operands));
function evaluate(text: string, expressionWork?: number) {
  return evaluateExpression(unwrap(parseExpression(text)), {
    limits: { expressionWork },
    resolve: (name) => byName.get(name.slice(1)),
  });
}
function verdict(text: string) {
  const r = evaluate(text);
  if (!r.ok)
    return r.error.code === "expression.zero"
      ? "zeroError"
      : r.error.code.slice("expression.".length);
  if (r.value.kind === "boolean") return String(r.value.value);
  assert(r.value.kind === "integer" && r.value.width === 1 && [0n, 1n].includes(r.value.value));
  return r.value.value === 1n ? "one" : "zero";
}
test("Values: operators return the modeled result or error for every operand kind", () => {
  for (const v of values) {
    if (v.kind === "unary") {
      assert(v.verdict !== undefined);
      expect(verdict(v.op + " x" + v.lhs)).toBe(v.verdict);
    } else if (v.kind === "binary") {
      for (const name of byName.keys()) {
        const expression = "x" + v.lhs + " " + v.op + " x" + name;
        const expected: unknown = Reflect.get(v, name);
        assert(typeof expected === "string");
        expect(verdict(expression), expression).toBe(expected);
      }
    } else if (v.kind === "literal") {
      assert(v.value !== undefined);
      const r = evaluate(v.width + "'d" + v.n, v.work);
      expect(code(r)).toBe(v.verdict === "ok" ? "ok" : "expression." + v.verdict);
      if (r.ok)
        expect(r.value).toEqual({ kind: "integer", width: v.width, value: BigInt(v.value) });
    } else {
      assert(v.kind === "cast" && v.value !== undefined);
      const target = v.target === 64 ? "longint" : String(v.target);
      expect(unwrap(evaluate(target + "'(" + v.n + ")"))).toEqual({
        kind: "integer",
        value: BigInt(v.value),
        width: v.width,
      });
    }
  }
});

const configuration = { id: "cfg", roots: ["main"] };
const word = "reg Word {field {} f;};";
const reg = "reg {field {} f;} ctrl;";
const top = (body: string) => "addrmap top {" + body + "};";
function analyze(text: string) {
  return elaborate({ files: [{ id: "main", text }], configuration }).analysis;
}
function registerMap(a: Analysis) {
  assert(a.status !== "failed");
  return a.map;
}
function issues(a: Analysis) {
  return a.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
}
test("Map: indexed paths and address hits include both views of each element", () => {
  for (const v of maps) {
    const array = "[2] @0 +=" + v.stride + ";";
    const a = analyze(
      word + top("Word a" + array + "alias a Word copy" + array) + (v.valid ? "" : "<%%>"),
    );
    expect(a.status).toBe(v.valid ? "valid" : "partial");
    const original = registerMap(a);
    expect(original.complete).toBe(v.complete);
    const map = createMap(original);
    expect(map.complete).toBe(v.complete);
    if (v.name !== undefined) {
      const element = map.find(v.name);
      assert(element?.kind === "reg" && v.address !== undefined);
      expect(element).toMatchObject({ path: v.found, address: BigInt(v.address) });
      expect(map.parentOf(element)?.path).toBe(v.parent);
      expect(map.parentOf(element)).toBe(map.roots[0]);
    } else {
      assert(v.x !== undefined);
      const names = ["top.a[0]", "top.a[1]", "top.copy[0]", "top.copy[1]"];
      const wanted = names.filter((_, i) => [v.a0, v.a1, v.copy0, v.copy1][i]);
      const hits = map.at(BigInt(v.x)).filter((h) => h.instance.kind === "reg");
      expect(hits.map((h) => h.instance.path)).toEqual(wanted);
      for (const h of hits) expect(map.find(h.instance.path)).toBe(h.instance);
    }
  }
});

function scopeCase(d: (typeof elaboration)[number]["data"]) {
  assert(d.orderError !== undefined && d.duplicate !== undefined);
  const prefix = (d.global ? "signal {field_reset;} global_rst;" : "") + "field F {};";
  const ctrl = "reg {F f;} ctrl;";
  const dynamic = 'ctrl.f->desc="x";';
  const defaults = d.dup ? "default sw=r;default sw=w;" : "default sw=r;";
  const local = d.local ? "signal {field_reset;} local_rst;" : "";
  const a = analyze(prefix + top(defaults + local + (d.early ? dynamic + ctrl : ctrl + dynamic)));
  expect(issues(a).includes("dynamic.order")).toEqual(d.orderError);
  expect(issues(a).includes("property.duplicate-default")).toEqual(d.duplicate);
  const reset = registerMap(a).find("top.ctrl.f")?.properties.resetsignal;
  if (!d.reset) expect(reset?.state).toBe("unset");
  else {
    assert(reset?.state === "known" && reset.value.kind === "reference");
    expect(reset.value.path.at(-1)?.name).toBe(d.reset);
  }
  return a;
}
test("Elaborate: declaration order, property precedence, recursion, lexical resets and analysis status", () => {
  const structs = [
    "struct B {longint n;};struct A {B x;};",
    "struct A {A x;};",
    "struct A {B x;};struct B {A y;};",
  ];
  const components = [
    "regfile A {regfile B {" + reg + "}; B y;};",
    "regfile A {A x;};",
    "regfile A {regfile B {A x;};B y;};",
  ];
  for (const { data: d, status } of elaboration) {
    let a: Analysis;
    if (d.edge !== undefined) {
      const text =
        d.kind === "struct" ? structs[d.edge] + top(reg) : components[d.edge] + top("A block;");
      a = analyze(text);
      expect(issues(a).includes(d.kind + ".cycle")).toEqual(d.cycle);
    } else if (d.kind === "property") {
      const defaults = d.hasDefault ? "default sw=r;" : "";
      const value = d.constant ? "w" : "(w)";
      const assigned = d.assigned ? `sw=${value};` : "";
      const dynamic = d.dynamic ? "ctrl.f->sw=w1;" : "";
      a = analyze(top(defaults + "reg {field {" + assigned + "} f;} ctrl;" + dynamic));
      const sw = registerMap(a).find("top.ctrl.f")?.properties.sw;
      const access = new Map([
        ["builtin", "rw"],
        ["default", "r"],
        ["assignment", "w"],
        ["dynamic", "w1"],
      ]);
      assert(d.origin);
      expect(sw).toMatchObject({
        state: "known",
        origin: d.origin,
        value: { memberName: access.get(d.origin) },
      });
    } else if (d.kind === "scope") a = scopeCase(d);
    else {
      assert(d.kind === "analysis" && d.gap !== undefined);
      a = analyze((d.root ? top(reg) : "") + (d.gap ? "<%%>" : ""));
      expect(a.status !== "valid" && a.gaps.length > 0).toEqual(d.gap);
    }
    expect(status).toBe(a.status);
    if (a.status !== "failed") expect(a.map.complete).toBe(status === "valid");
  }
});

function checkPairs(v: (typeof layouts)[number]) {
  assert(v.sa && v.sb && v.sc);
  const types = ["r", "w", "rw"]
    .map((sw) => "reg Word_" + sw + " {field {sw=" + sw + ";} f;};")
    .join("");
  const third = (v.alias ? "alias a " : "") + "Word_" + v.sc + " c @" + v.c + ";";
  const a = analyze(
    types + top("Word_" + v.sa + " a @0;Word_" + v.sb + " b @" + v.b + ";" + third),
  );
  expect(issues(a).filter((code) => code !== "address.overlap")).toEqual([]);
  const pairs = a.diagnostics
    .filter((d) => d.code === "address.overlap")
    .map((d) => {
      const names = Array.from(d.message.matchAll(/'([abc])'/g), (m) => m[1]);
      expect(names.length).toBe(2);
      return names.sort((a, b) => String(a).localeCompare(String(b))).join("");
    });
  expect(pairs.sort()).toEqual(["ab", "ac", "bc"].filter((_, i) => [v.ab, v.ac, v.bc][i]));
}
test("Address: an array follows the previous register at the largest alignment that applies", () => {
  const register = "reg {regwidth=8;field {} f;} ";
  const heads = {
    mem: "external mem {mementries=64;",
    regfile: "regfile {",
    addrmap: "addrmap {",
  };
  for (const v of addresses) {
    const addressing = "addressing=" + v.mode + ";";
    const head =
      v.kind === "mem" || v.kind === "regfile" ? heads[v.kind] : heads.addrmap + addressing;
    const body =
      (v.first ? register + "first @64;" : "") +
      (register + "pre @" + (v.cursor - 1) + ";") +
      ("reg {accesswidth=8;field {} f;} data[2]" + (v.request > 1 ? " %=" + v.request : "") + ";");
    const a = analyze(
      top(addressing + "alignment=" + v.alignment + ";" + head + body + "} block @0;"),
    );
    // The registers around the array have fixed addresses, which the inherited alignment can forbid.
    expect(issues(a).filter((code) => code !== "address.alignment")).toEqual([]);
    expect(registerMap(a).find("top.block.data")).toMatchObject({ address: BigInt(v.address) });
  }
});
test("Layout: subword boundaries, virtual spans and exact overlap pairs", () => {
  for (const v of layouts) {
    if (v.kind === "field") {
      const a = analyze(
        top("reg {accesswidth=8;field {sw=rw;} f[" + v.high + ":" + v.lo + "];} ctrl;"),
      );
      expect(a.diagnostics.map(({ code }) => code)).toEqual(v.error ? ["field.accesswidth"] : []);
    } else if (v.kind === "memory") {
      assert(v.occupied !== undefined);
      const a = analyze(
        top(
          "external mem {mementries=3;reg {field{} f;} data[2] @" +
            v.base +
            " +=" +
            v.stride +
            ";} ram;",
        ),
      );
      expect(issues(a)).toEqual(v.error ? ["memory.bounds"] : []);
      expect(registerMap(a).find("top.ram.data")).toMatchObject({
        occupiedSize: BigInt(v.occupied),
      });
    } else {
      assert(v.kind === "pairs");
      checkPairs(v);
    }
  }
});

function input(address: number) {
  return {
    files: [{ id: "main", text: word + top("Word ctrl @" + address + ";") }],
    configurations: [configuration],
  };
}
function cachedAddress(p: Project, address: number) {
  const cached = unwrap(p.analyze("cfg"));
  expect(unwrap(p.analyze("cfg"))).toBe(cached);
  const fresh = unwrap(unwrap(open(input(address))).analyze("cfg"));
  expect(cached.status).toBe(fresh.status);
  expect(cached.diagnostics).toEqual(fresh.diagnostics);
  assert(cached.status === "valid" && fresh.status === "valid");
  expect(cached.references).toEqual(fresh.references);
  const map = registerMap(cached);
  expect(toJson(map)).toEqual(toJson(registerMap(fresh)));
  const ctrl = map.find("top.ctrl");
  assert(ctrl?.kind === "reg");
  return Number(ctrl.address);
}
test("Project: cached and fresh analysis agree after every revision", () => {
  for (const v of projects) {
    const seed = input(0);
    const original = unwrap(open(seed));
    seed.files.length = 0;
    let p = original,
      address = 0,
      result = -1,
      reused = false,
      error = "";
    for (const step of String(v.trace)) {
      if (step === "1") {
        result = cachedAddress(p, address);
        error = "";
      } else if (step === "2") {
        error = code(p.analyze("missing"));
      } else {
        assert(step === "3" || step === "4");
        address = step === "4" ? 4 - address : address;
        const next = unwrap(open(input(address), { previous: p }));
        reused = next.documents[0]?.nodes === p.documents[0]?.nodes;
        expect(reused).toBe(step === "3");
        p = next;
      }
    }
    expect({ address, result, reused, error }).toEqual({
      address: v.address,
      result: v.result,
      reused: v.reused,
      error: v.error,
    });
    expect(p.serialize()).toMatchObject(input(v.address).files);
    expect(original.serialize()).toMatchObject(input(v.original).files);
    expect(Object.isFrozen(original.documents)).toBe(true);
  }
});

type Versions = (typeof reuse)[number]["values"];
/**
 * Each declaration decides the value of one register or, for the two types, of one field. Those that
 * an edit can change without the others are neighbours, because two edits change all between them.
 */
function declarations(v: Versions) {
  const text = `\`define MACRO ${v.macro}
    property owner {component=reg;type=longint unsigned;default=${v.property};};
    addrmap top #(longint P=${v.parameter}) {
      default desc="${v.default}";
      reg {field {} f;} with_sibling;
      field Inner {reset=${v.inner};};
      reg Type {Inner inner;field {} own = ${v.type};};
      with_sibling.f->reset=${v.sibling};
      reg {field {} f;} other;
      reg {field {reset=\`MACRO;} f;} with_macro;
      reg {field {} f;owner;} with_property;
      reg {field {reset=P;} f;} with_parameter;
      Type with_type;
    };`;
  return { files: [{ id: "main", text }], configurations: [configuration] };
}
const registers = [
  ["macro", "with_macro"],
  ["default", "other"],
  ["property", "with_property"],
  ["parameter", "with_parameter"],
  ["type", "with_type"],
  ["sibling", "with_sibling"],
] as const;
function versionsIn(project: Project): Versions {
  const map = registerMap(unwrap(project.analyze("cfg")));
  const read = (path: string, name: string) => {
    const property = map.find(`top.${path}`)?.properties[name];
    assert(property?.state === "known");
    assert(property.value.kind === "integer" || property.value.kind === "string");
    return Number(property.value.value);
  };
  return {
    macro: read("with_macro.f", "reset"),
    default: read("other", "desc"),
    property: read("with_property", "owner"),
    parameter: read("with_parameter.f", "reset"),
    type: read("with_type.own", "reset"),
    inner: read("with_type.inner", "reset"),
    sibling: read("with_sibling.f", "reset"),
  };
}
test("Reuse: an analysis sees each declaration that an edit changed and keeps the other registers", () => {
  const zero = {
    macro: 0,
    default: 0,
    property: 0,
    parameter: 0,
    type: 0,
    inner: 0,
    sibling: 0,
  };
  for (const { first, second, analyzed, older, values, kept } of reuse) {
    const original = unwrap(open(declarations(zero)));
    expect(versionsIn(original)).toEqual(zero);
    const once = { ...zero, [first]: 1 };
    const edited = unwrap(open(declarations(once), { previous: original }));
    if (analyzed) expect(versionsIn(edited)).toEqual(once);
    const twice = { ...once, [second]: first === second ? 0 : 1 };
    const last = unwrap(open(declarations(twice), { previous: older ? original : edited }));
    expect(versionsIn(last)).toEqual(values);
    const [base, map] = [older || !analyzed ? original : edited, last].map((project) =>
      registerMap(unwrap(project.analyze("cfg"))),
    );
    for (const [kind, name] of registers)
      if (kept[kind]) expect(map?.find(`top.${name}`)).toBe(base?.find(`top.${name}`));
  }
});

function editFiles(left: number, right: number, writable = true) {
  return [
    { id: "reg", text: "reg Word {field {reset=" + left + ";} f;}; // field\n" },
    { id: "main", text: top("Word ctrl @" + right + ";") + " // address\n", writable },
  ];
}
function replacements(p: Project, id: number) {
  const commands: EditCommand[] = [];
  for (const doc of p.documents) {
    for (const target of walkSyntax(doc)) {
      if (target.kind === "assignment")
        commands.push({ kind: "replaceExpression", target, expression: String(id) });
      if (target.kind === "instance" && target.address)
        commands.push({
          kind: "replaceExpression",
          target,
          slot: "address",
          expression: String(id),
        });
    }
  }
  expect(commands.length).toBe(2);
  return prepare(p, commands);
}
test("Edit: only a candidate for the current snapshot can replace both files", () => {
  for (const v of edits) {
    const files = editFiles(0, 0, !v.locked);
    const base = unwrap(open({ files, configurations: [{ id: "cfg", roots: ["reg", "main"] }] }));
    const candidate = replacements(base, v.first ?? 1);
    if (v.locked) {
      expect(code(candidate)).toBe(v.error);
      expect(base.serialize()).toMatchObject(editFiles(v.left, v.right, false));
      continue;
    }
    assert(v.first !== undefined && v.initial !== undefined);
    const first = unwrap(candidate),
      other = unwrap(replacements(base, 3 - v.first));
    expect(first.analyses.cfg?.status).toBe(v.first === 1 ? "valid" : "partial");
    const initial = apply(base, first, v.checked ? "checked" : "draft");
    expect(code(initial)).toBe(v.initial);
    const current = initial.ok ? initial.value : base;
    const next = apply(current, other, v.otherChecked ? "checked" : "draft");
    expect(code(next)).toBe(v.error);
    const final = next.ok ? next.value : current;
    expect(final.serialize()).toMatchObject(editFiles(v.left, v.right));
    const unchanged = first.edits.every((edit) => {
      const before = files.find((file) => file.id === edit.documentId)?.text;
      const after = final.serialize().find((file) => file.id === edit.documentId)?.text;
      assert(before && after);
      return (
        before.slice(0, edit.start) === after.slice(0, edit.start) &&
        before.slice(edit.end) === after.slice(edit.end)
      );
    });
    assert(v.preserved !== undefined);
    expect(unchanged).toBe(v.preserved);
    expect(base.serialize()).toMatchObject(files);
  }
});

function checkHeader(header: string, v: (typeof exportsCases)[number]) {
  const macros = Array.from(header.matchAll(/^#define (\w+) (0x[\da-f]+)ULL$/gm));
  const names = macros.map((m) => m[1]);
  expect(new Set(names).size).toBe(names.length);
  const offsets = macros.filter((m) => m[1]?.endsWith("_OFFSET")).map((m) => [m[1], Number(m[2])]);
  expect(offsets).toEqual([
    ["RDL_TOP_" + v.first + "_OFFSET", v.a],
    ["RDL_TOP_" + v.second + "_OFFSET", v.b],
  ]);

  for (const suffix of ["WIDTH", "MASK", "SHIFT"]) {
    expect(names).toContain("RDL_TOP_" + v.firstField + "_" + suffix);
    expect(names).toContain("RDL_TOP_" + v.secondField + "_" + suffix);
  }
}
test("Export: incomplete maps, unique names and one entry per register", () => {
  for (const v of exportsCases) {
    const name = v.collision ? "A" : "b";
    const a = analyze(
      word + top("Word a @0;Word " + name + " @" + v.address + ";") + (v.complete ? "" : "<%%>"),
    );
    const map = registerMap(a);
    const json = toJson(map),
      header = toCHeader(map),
      markdown = toMarkdown(map);
    expect(json.complete).toBe(v.json);
    expect(code(header)).toBe(v.header ? "ok" : "export.incomplete-map");
    expect(code(markdown)).toBe(v.markdown ? "ok" : "export.incomplete-map");
    const rows = json.roots[0]?.children.map((n) => [n.path, Number(n.address), Number(n.size)]);
    expect(rows).toContainEqual(["top.a", 0, 4]);
    expect(rows).toContainEqual(["top." + name, v.address, 4]);
    expect(rows).toHaveLength(2);
    if (!v.complete) continue;
    checkHeader(unwrap(header), v);
    const headings = Array.from(unwrap(markdown).matchAll(/^## (\S+) \((0x[\da-f]+)\)$/gm), (m) => [
      m[1],
      Number(m[2]),
    ]);
    expect(headings).toEqual([
      ["top.a", v.a],
      ["top." + name, v.b],
    ]);
    const [first, second] = [...map.registers()];
    assert(first && second && v.size !== undefined && v.padding !== undefined);
    expect({
      size: Number(first.size),
      padding: Number(second.address - first.address - first.size),
    }).toEqual({ size: v.size, padding: v.padding });
  }
});

type Comparison = (typeof comparisons)[number];
/** The registers of one map. A content that is a name is a reference to that register. */
const registersOf = (entries: Comparison["old"] | Comparison["new"]) =>
  Object.entries(entries).flatMap(([name, text]) => {
    const [address, content, partner, fate] = text.split(" ");
    return partner && fate ? [{ name, address, content, partner, fate }] : [];
  });
function comparedMap(
  name: string,
  entries: Comparison["old"] | Comparison["new"],
  complete: boolean,
) {
  const registers = registersOf(entries);
  const items = registers.map(
    (item) =>
      "reg {field {sw=rw;} f = " +
      (item.content === "p" ? 1 : 0) +
      ";} " +
      item.name +
      " @" +
      item.address +
      ";",
  );
  const links = registers
    .filter((item) => registers.some((other) => other.name === item.content))
    .map((item) => item.name + ".f->next = " + item.content + ".f;");
  const body = items.join("") + "reg {field {sw=r;} kept;} kept @0x100;" + links.join("");
  return registerMap(analyze("addrmap " + name + " {" + body + "};" + (complete ? "" : "<%%>")));
}
/** Each fact of the model that a comparison must list. The top address map is a register here. */
function expectedFacts(v: Comparison) {
  const [before, after] = [registersOf(v.old), registersOf(v.new)];
  if (v.oldTop !== "named") {
    const both = v.oldTop === "inferred";
    const top = { address: "0", content: "" };
    before.push({ ...top, name: "top", partner: both ? "next" : "-", fate: v.oldTop });
    after.push({ ...top, name: "next", partner: both ? "top" : "-", fate: v.newTop });
    if (!both) {
      before.push({ ...top, name: "kept", partner: "-", fate: v.oldTop });
      after.push({ ...top, name: "kept", partner: "-", fate: v.newTop });
    }
  }
  const old = before.flatMap(({ name, address, content, partner, fate }) => {
    const to = after.find((item) => item.name === partner);
    if (!to) return ["old " + name + " " + fate];
    const same = to.name === name && to.address === address && to.content === content;
    return same ? [] : [name + " " + partner + " " + fate];
  });
  const alone = after.filter((item) => item.partner === "-");
  return [...old, ...alone.map(({ name, fate }) => "new " + name + " " + fate)].sort();
}
function comparedFacts({ changes }: MapComparison) {
  const pair = ({ before, after, inferred }: InstancePair<ComponentInstance>) =>
    before.name + " " + after.name + " " + (inferred ? "inferred" : "named");
  return changes
    .flatMap((change) => {
      if (change.status === "shifted") return change.members.map(pair);
      if (change.status === "changed") return [pair(change)];
      if (change.before) return ["old " + change.before.name + " " + change.status];
      return ["new " + change.after.name + " " + change.status];
    })
    .sort();
}
test("Compare: each register has one pair or one fate", () => {
  for (const v of comparisons) {
    const before = comparedMap("top", v.old, v.whole);
    const after = comparedMap(v.newTop === "named" ? "top" : "next", v.new, v.complete);
    const result = compareMaps(before, after);
    expect({ v, facts: comparedFacts(result) }).toEqual({ v, facts: expectedFacts(v) });
    expect(result.unlisted).toBe(v.whole && v.complete ? "unchanged" : "unknown");
  }
});
