import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  apply,
  openSource,
  prepare,
  walkSyntax,
  type EditCommand,
  type InstanceSpec,
  type Project,
  type SyntaxNode,
} from "../../src/index.js";
import { tokenizeExpression } from "../../src/syntax/index.js";

function opened(text: string) {
  const project = openSource(text);
  assert(project.ok);
  return project.value;
}
/** The first node with a name, in the order of the source. */
function node(project: Project, name: string): SyntaxNode {
  const [document] = project.documents;
  assert(document);
  for (const found of walkSyntax(document))
    if ("name" in found && found.name === name) return found;
  throw new Error(`Expected '${name}'.`);
}
function edit(project: Project, commands: readonly EditCommand[]) {
  const candidate = prepare(project, commands, { mode: "sourceOnly" });
  if (!candidate.ok) return candidate.error.code;
  const next = apply(project, candidate.value, "draft");
  assert(next.ok);
  expect(next.value.documents[0]?.diagnostics).toEqual([]);
  return next.value.documents[0]?.text;
}
const tokensOf = (text: string) => tokenizeExpression(text).map((token) => token.text);
const instance = (name: string): InstanceSpec => ({ kind: "instance", type: "T", name });
const documentId = "main.rdl";

const slots = ["reset", "address", "stride", "alignment"] as const;
const operators = { reset: "=", address: "@", stride: "+=", alignment: "%=" };
const gap = fc.constantFrom("", " ", " /* ; = @ */ ", " // , += %=\n ");
const part = fc.constantFrom(undefined, "1", "(2+3)", "c ? 4 : 5", "S'{a:1, b:'{2,3}}", "f(@)");
test("each part of an instance can be added, replaced and removed, in the order of the grammar", () => {
  void fc.assert(
    fc.property(
      fc.record({
        head: fc.constantFrom("", "[2]", "[2][3]", "[7:0]"),
        parts: fc.array(part, { minLength: 4, maxLength: 4 }),
        changes: fc.array(fc.option(part, { nil: "keep" }), { minLength: 4, maxLength: 4 }),
        gaps: fc.array(gap, { minLength: 9, maxLength: 9 }),
        others: fc.constantFrom(["", ";"], ["", ", z @ 8;"], ["y = 1, ", ";"]),
        order: fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4 }),
      }),
      ({ head, parts, changes, gaps, others: [before, after], order }) => {
        const valid = (value?: string) => (value === "f(@)" ? "7" : value);
        const own = parts.map(valid);
        const written = slots
          .map((slot, i) => {
            const text = own[i];
            const [a, b] = [gaps[2 * i] ?? "", gaps[2 * i + 1] ?? ""];
            return text === undefined ? "" : `${a}${operators[slot]}${b}${text}`;
          })
          .join("");
        const start = `addrmap top {T ${before}x${head}`,
          end = `${gaps[8]}${after}};`;
        const project = opened(start + written + end);
        const target = node(project, "x");
        const wanted = own.map((value, i) => {
          const change = valid(changes[i]);
          const isRefused = change && slots[i] === "stride" && !/\[\d\]/.test(head);
          return change === "keep" || isRefused ? value : change;
        });
        const commands = order.flatMap((i): EditCommand[] => {
          const slot = slots[i],
            expression = wanted[i];
          assert(slot);
          if (expression === own[i]) return [];
          if (expression === undefined) return [{ kind: "removeExpression", target, slot }];
          return [{ kind: "replaceExpression", target, slot, expression }];
        });
        const text = edit(project, commands) ?? "";
        const expected = slots.map((slot, i) =>
          wanted[i] === undefined ? "" : `${operators[slot]} ${wanted[i]}`,
        );
        expect(tokensOf(text)).toEqual(tokensOf(`${start} ${expected.join(" ")} ${after}};`));
        const comments = (source: string) => source.match(/\/\*.*?\*\/|\/\/.*/g)?.length ?? 0;
        expect(comments(text)).toBe(comments(start + written + end));
      },
    ),
    { seed: 6101, numRuns: 400 },
  );
});
test.each([
  ["field {} x;", "reset"],
  ["signal {} x;", ""],
  ["reg {field {} f;} x[2];", "address stride alignment"],
  ["regfile {T a;} x[2];", "address stride alignment"],
  ["external mem {} x[2];", "address stride alignment"],
  ["addrmap {T a;} x[2];", "address stride alignment"],
  ["T x[2];", "address stride alignment"],
  ["T x;", "address alignment"],
  ["T x += 4;", "address alignment"],
  ["Unknown x[2];", "reset address stride alignment"],
  ["Unknown x;", "reset address alignment"],
])("%s accepts only its own parts", (source, accepted) => {
  const project = opened(`reg T {field {} f;};addrmap Unused {${source}};`);
  const target = node(project, "x");
  const known = slots.filter((slot) => {
    const result = edit(project, [{ kind: "replaceExpression", target, slot, expression: "8" }]);
    return result !== "invalid-target";
  });
  expect(known.join(" ")).toBe(accepted);
});
test.each([
  ["f = 1", "f[5:2] = 1"],
  ["f[8]", "f[5:2]"],
  ["f[ 7 /* high */ : 0 ] = 1", "f[ 5 /* high */ : 2 ] = 1"],
])("a bit range for %s", (before, after) => {
  for (const [head, type] of [
    ["", "field {}"],
    ["field F {};", "F"],
  ]) {
    const source = (part: string) => `${head}reg X {${type} e, ${part};};`;
    const project = opened(source(before));
    const target = node(project, "f");
    expect(edit(project, [{ kind: "setBitRange", target, msb: "5", lsb: "2" }])).toBe(
      source(after),
    );
  }
});
test.each([
  ["F[7:0] = 8'h1 /* w */;", "F[7:0] /* w */;"],
  ["F[7:0] = 8'h1/* w */;", "F[7:0]/* w */;"],
  ["F[7:0] = /* w */ 8'h1;", "F[7:0] /* w */;"],
  ["F[7:0] /* v */ =/* w */ 8'h1;", "F[7:0] /* v */ /* w */;"],
  ["F[7:0] = 8'h1 // w\r\n;", "F[7:0] // w\r\n;"],
  ["F[7:0] = // w\r\n8'h1;", "F[7:0] // w\r\n;"],
  ["\n\t\tF[7:0] = // w\n\t\t\t8'h1;", "\n\t\tF[7:0] // w\n\t\t;"],
])("the removal of a reset leaves the comments of %j on their line", (before, after) => {
  const text = (field: string) => `reg R { field {} ${field} };`;
  const project = opened(text(before));
  const command = { kind: "removeExpression", target: node(project, "F"), slot: "reset" } as const;
  expect(edit(project, [command])).toBe(text(after));
});
test.each([
  ["{ sw = r; }", ["sw"], "{}"],
  ["{ sw = r; hw = r; }", ["sw", "hw"], "{}"],
  ["{sw = r;}", ["sw"], "{}"],
  ["{ sw = r; hw = r; we; }", ["hw"], "{ sw = r; we; }"],
  ["{sw = r;hw = r; we;}", ["hw"], "{sw = r; we;}"],
  ["{ sw = r; hw = r; }", ["sw"], "{ hw = r; }"],
  ["{ sw = r; hw = r; }", ["hw"], "{ sw = r; }"],
  ["{ sw = r; /* w */ }", ["sw"], "{ /* w */ }"],
  ["{ /* w */ sw = r; }", ["sw"], "{ /* w */ }"],
  ["{\n  sw = r;\n}", ["sw"], "{\n}"],
  ["{sw = r; hw = r;}", ["sw"], "{hw = r;}"],
  ["{sw = r; hw = r;}", ["hw"], "{sw = r;}"],
  ["{sw = r; hw = r; we;}", ["hw"], "{sw = r; we;}"],
  ["{ sw = /* w */ r; hw = r; }", ["sw"], "{ /* w */ hw = r; }"],
  ["{ sw = r; hw = /* a */ r /* b */; }", ["hw"], "{ sw = r; /* a */ /* b */ }"],
  ["{ sw = /* a */ r; hw = /* b */ r; }", ["sw", "hw"], "{ /* a */ /* b */ }"],
  ["{ sw = // w\n r; hw = r; }", ["sw"], "{ // w\n hw = r; }"],
  [
    "{\r\n\tsw = /* a */ r; // c\r\n\thw = /* a */ // b\r\n\t\tr;\r\n}",
    ["hw"],
    "{\r\n\tsw = /* a */ r; // c\r\n\t/* a */\r\n\t// b\r\n}",
  ],
])("the removal of statements from %j leaves no second space", (before, removed, after) => {
  const project = opened(`field F ${before};`);
  const target = node(project, "F");
  const commands = removed.map(
    (property) => ({ kind: "removeProperty", target, property }) as const,
  );
  expect(edit(project, commands)).toBe(`field F ${after};`);
});
test.each([
  ["T a, /* w */ b;", ["b"], "T a /* w */;"],
  ["T a, /* w */ b, c;", ["b"], "T a, /* w */ c;"],
  ["reg X {field {} f;} /* w */ a;", ["a"], "reg X {field {} f;} /* w */;"],
  ["\treg {\r\n\t\t/* c1 */\r\n\t\tfield {} f; // c2\r\n\t} a;", ["a"], "\t/* c1 */\r\n\t// c2"],
])("the removal of instances from %j leaves the comments in place", (before, removed, after) => {
  const text = (body: string) => `reg T {field {} f;};\naddrmap top {\n${body}\n};`;
  const project = opened(text(before));
  const commands = removed.map(
    (name) => ({ kind: "delete", target: node(project, name) }) as const,
  );
  expect(edit(project, commands)).toBe(text(after));
});
test("only a field gets a bit range", () => {
  const project = opened("reg R {field {} f;};addrmap top {R a[2];signal {} s;};");
  const target = node(project, "a");
  for (const other of [target, node(project, "s")]) {
    const range = { kind: "setBitRange", target: other, msb: "5", lsb: "2" } as const;
    expect(edit(project, [range])).toBe("invalid-target");
  }
  expect(edit(project, [{ kind: "removeExpression", target, slot: "reset" }])).toBe(
    "missing-target",
  );
});

/** Statements with the comments that describe them. An anchor is a name in the statement. */
const blocks = [
  "T a;",
  "T b, c; // both of them",
  "// a register\n  // on two lines\n  reg {field {} x;} d @8, e;",
  "/* close */ external T #(.N(1)) g[2], h /* ; */ ;",
  "T i; /* one */ // two",
  "sw = rw; // access",
  "/* above */\n  alias a T j;",
];
const anchors = [["a"], ["b", "c"], ["d", "e"], ["g", "h"], ["i"], [], ["j"]];
test("a new statement does not part another one from its comments", () => {
  void fc.assert(
    fc.property(
      fc.shuffledSubarray([...blocks.keys()], { minLength: 1 }),
      fc.nat(),
      fc.boolean(),
      fc.constantFrom("", "\n  // apart\n"),
      fc.constantFrom("\n", "\r\n"),
      (order, pick, isBefore, apart, feed) => {
        const place = pick % order.length,
          names = anchors[order[place] ?? 0] ?? [];
        fc.pre(names.length > 0);
        const texts = order.map((i) => blocks[i] ?? "");
        const source = (list: readonly string[]) =>
          `addrmap top { // the top${apart}\n${list.map((t) => `  ${t}\n`).join("")}};\n`.replaceAll(
            "\n",
            feed,
          );
        const project = opened(source(texts));
        const anchor = node(project, names[pick % names.length] ?? "");
        const added = {
          kind: "insertInstance",
          documentId,
          parent: node(project, "top"),
          instance: instance("added"),
          [isBefore ? "before" : "after"]: anchor,
        } as const;
        texts.splice(isBefore ? place : place + 1, 0, "T added;");
        expect(edit(project, [added])).toBe(source(texts));
      },
    ),
    { seed: 6102, numRuns: 300 },
  );
});
test("a new statement needs one anchor that is a direct statement of the body", () => {
  const project = opened("addrmap top {reg {field {} f;} a;T b;};");
  const [parent, a, b, f] = ["top", "a", "b", "f"].map((name) => node(project, name));
  const added = { kind: "insertInstance", documentId, parent, instance: instance("c") } as const;
  expect(edit(project, [{ ...added, before: f }])).toBe("invalid-anchor");
  expect(edit(project, [{ ...added, after: f }])).toBe("invalid-anchor");
  const both: unknown = Reflect.apply(prepare, undefined, [
    project,
    [{ ...added, before: a, after: b }],
  ]);
  expect(both).toMatchObject({ error: { code: "invalid-command" } });
  expect(edit(project, [{ ...added, parent: undefined, after: a }])).toBe("invalid-anchor");
});

const long = `"${"long ".repeat(20)}"`;
test.each([
  ["{}", { sw: "rw" }, "{ sw = rw; }"],
  ["{field {} f;}", { sw: "rw" }, "{sw = rw; field {} f;}"],
  ["{ hw = r; field {} f; }", { sw: "rw" }, "{ hw = r; sw = rw; field {} f; }"],
  ["{ hw = r; /* f */ field {} f; }", { sw: "rw" }, "{ hw = r; sw = rw; /* f */ field {} f; }"],
  ["{ hw = r; /* why */ }", { sw: "rw" }, "{ hw = r; /* why */ sw = rw; }"],
  [
    "{ hw = r; }",
    { desc: '"d"', sw: "rw", name: '"n"' },
    '{ name = "n"; desc = "d"; hw = r; sw = rw; }',
  ],
  ['{ hw = r; name = "n"; }', { desc: '"d"' }, '{ hw = r; name = "n"; desc = "d"; }'],
  ["{ default hw = r; field {} f; }", { sw: "rw" }, "{ default hw = r; sw = rw; field {} f; }"],
  [
    "{ enum E {x;}; hw = r; enum E2 {x;}; field {} f; }",
    { encode: "E2" },
    "{ enum E {x;}; hw = r; enum E2 {x;}; encode = E2; field {} f; }",
  ],
  ["{field {} f;}", { desc: long }, `{\n  desc = ${long};\n  field {} f;}`],
  ["{hw = r;}", { sw: long }, `{hw = r;\n  sw = ${long};\n}`],
  ["{\n}", { sw: "rw" }, "{\n  sw = rw;\n}"],
  [
    "{ // about X\n  // about f\n  field {} f;\n}",
    { name: '"n"' },
    '{ // about X\n  name = "n";\n  // about f\n  field {} f;\n}',
  ],
  [
    "{\n  hw = r; // why\n  // about f\n  field {} f;\n}",
    { sw: "rw" },
    "{\n  hw = r; // why\n  sw = rw;\n  // about f\n  field {} f;\n}",
  ],
  ["{\n  hw = r; we; field {} f;\n}", { sw: "rw" }, "{\n  hw = r; we; field {} f;\n  sw = rw;\n}"],
  ["{ hw = r;\n  we; }", { name: '"n"' }, '{\n  name = "n";\n  hw = r;\n  we; }'],
  ["{ hw = r;\n  field {} f; }", { encode: "f" }, "{ hw = r;\n  field {} f;\n  encode = f;\n}"],
])("new properties keep the form of the body %s", (before, values, after) => {
  for (const feed of ["\n", "\r\n"]) {
    const source = (body: string) =>
      `reg X ${body};\nreg Y {\n  hw = r;\n};\n`.replaceAll("\n", feed);
    const project = opened(source(before));
    const target = node(project, "X");
    const commands = Object.entries(values).map(([property, expression]): EditCommand => ({
      kind: "setProperty",
      target,
      property,
      expression,
    }));
    expect(edit(project, commands)).toBe(source(after));
  }
});
test("a new property can replace the one after which it goes", () => {
  const project = opened("reg X {\n  hw = r;\n  field {} f;\n};");
  const target = node(project, "X");
  const text = edit(project, [
    { kind: "removeProperty", target, property: "hw" },
    { kind: "setProperty", target, property: "sw", expression: "rw" },
  ]);
  expect(text?.replace(/\s+/g, " ")).toBe("reg X { sw = rw; field {} f; };");
});
test.each([
  ["  C a;\n", ["a"], ""],
  ["  C a; // about a\n", ["a"], "  // about a\n"],
  ["  // before\n  C a;\n  C b;\n", ["a"], "  // before\n  C b;\n"],
  ["  C a; C b;\n", ["a"], "  C b;\n"],
  ["  C a; C b;\n", ["b"], "  C a;\n"],
  ["  C a; C b; C c;\n", ["b"], "  C a; C c;\n"],
  ["  C a; C b;\n", ["a", "b"], ""],
  ["  reg {\n    field {} f;\n  } a;\n", ["a"], ""],
  ["  reg R {\n    field {} f;\n  };\n", ["R"], ""],
  ["  C a, b, c, d;\n", ["a", "b"], "  C c, d;\n"],
  ["  C a, b, c, d;\n", ["d", "a", "c"], "  C b;\n"],
  ["  C a, b;\n", ["a", "b"], ""],
  ["  external C #(.N(2)) a, b;\n", ["b", "a"], ""],
  ["  reg {field {} f;} a, b;\n", ["a", "b"], ""],
  [
    "  reg R #(longint N) {field {} f;} #(.N(2)) a;\n",
    ["a"],
    "  reg R #(longint N) {field {} f;};\n",
  ],
  ["  reg R {field {} f;} external a, b;\n", ["a", "b"], "  reg R {field {} f;};\n"],
  ["  external reg R {field {} f;} a;\n", ["a"], "  reg R {field {} f;};\n"],
])("deletion from %j of %j leaves no rest of a statement", (body, names, rest) => {
  for (const feed of ["\n", "\r\n"]) {
    const source = (text: string) =>
      `addrmap top {\n${text}  reg {field {} f;} last;\n};\n`.replaceAll("\n", feed);
    const project = opened(source(body));
    const commands = names.map((name): EditCommand => ({
      kind: "delete",
      target: node(project, name),
    }));
    expect(edit(project, commands)).toBe(source(rest));
    expect(edit(project, [...commands, ...commands.slice(0, 1)])).toBe("conflicting-edits");
  }
});
test.each([
  ["regfile X {\n  };", "regfile X {\n    T a;\n    T b;\n  };"],
  ["regfile X { };", "regfile X {\n    T a;\n    T b;\n  };"],
  ["regfile X {\n    T z;\n\n  };", "regfile X {\n    T z;\n\n    T a;\n    T b;\n  };"],
  ["regfile X { T z; };", "regfile X { T z;\n    T a;\n    T b;\n  };"],
])("statements at the end of the body %j leave no blanks", (before, after) => {
  const source = (text: string) => `addrmap top {\n  ${text}\n};\n`;
  const project = opened(source(before)),
    parent = node(project, "X");
  const commands = ["a", "b"].map((name): EditCommand => ({
    kind: "insertInstance",
    documentId,
    parent,
    instance: instance(name),
  }));
  expect(edit(project, commands)).toBe(source(after));
});

test.each([
  ["T", "\n"],
  ["T", "\r\n"],
  ["reg /* old */ {field {} f;}", "\n"],
  ["reg // old\n    {field {} f;}", "\n"],
  ["reg // old\n    {field {} f;}", "\r\n"],
])("deletions of %j beside a new statement leave no blanks", (type, feed) => {
  const names = ["a", "b", "c"],
    body = names.map((name) => `  ${type} ${name};${name === "b" ? " " : ""}\n`).join("");
  const source = `reg T {field {} f;};\naddrmap top {\n${body}};\n`.replaceAll("\n", feed);
  const project = opened(source);
  const [, parent] = project.documents[0]?.nodes ?? [];
  assert(parent?.kind === "component");
  for (let bits = 0; bits < 8; bits++)
    for (const anchor of parent.body)
      for (const side of ["before", "after"]) {
        const deleted = parent.body.filter((_, i) => (bits >> i) % 2);
        const text = edit(project, [
          ...deleted.map((target) => ({ kind: "delete", target }) as const),
          { kind: "insertInstance", documentId, parent, instance: instance("n"), [side]: anchor },
        ]);
        assert(text);
        expect(text).toMatch(/^ {2}T n;/m);
        expect(text.replace(/( [bn];) (?=\r?\n)/, "$1")).not.toMatch(/[ \t]\r?\n|\n\s*\n/);
        expect(text.replaceAll(feed, "")).not.toMatch(/[\r\n]/);
      }
});

test("a new dynamic assignment keeps the escape of a name that is a reserved word", () => {
  const source = (end: string) => `addrmap top {\n    reg {field {} \\reg, ok;} \\rw;\n${end}};\n`;
  const project = opened(source(""));
  const analysis = project.analyze("default");
  assert(analysis.ok && analysis.value.status === "valid");
  const { map } = analysis.value;
  const commands = ["top.rw", "top.rw.reg", "top.rw.ok"].map((path) => {
    const target = map.find(path);
    assert(target);
    return { kind: "setInstanceProperty", target, property: "desc", expression: '"x"' } as const;
  });
  const paths = ["\\rw", "\\rw.\\reg", "\\rw.ok"];
  const added = paths.map((path) => `    ${path}->desc = "x";\n`).join("");
  const candidate = prepare(project, commands);
  assert(candidate.ok);
  expect(apply(project, candidate.value)).toMatchObject({
    value: { documents: [{ text: source(added) }] },
  });
});
