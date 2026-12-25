import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import {
  apply,
  compile,
  openSource,
  prepare,
  walkSyntax,
  type EditCommand,
  type Project,
  type RdlValue,
  type RegisterMap,
  type SourceRange,
  type SyntaxNode,
} from "../../src/index.js";
import { RenameDesign } from "../../scripts/rename-designs.js";

function opened(text: string, top?: string) {
  const project = openSource(text, { top });
  assert(project.ok);
  return project.value;
}
function nodesOf(project: Project) {
  const [document] = project.documents;
  assert(document);
  return [...walkSyntax(document)];
}
function renamed(project: Project, target: SyntaxNode, partial = false) {
  const candidate = prepare(project, [{ kind: "rename", target, name: "changed", partial }]);
  if (!candidate.ok) return candidate;
  const next = apply(project, candidate.value, "draft");
  assert(next.ok);
  return { ok: true, value: next.value.serialize()[0]?.text ?? "" } as const;
}

// Each design has a component without an instance, so no analysis tells what its names mean.
const top = "addrmap top {reg {field {} word;} ctrl;};";
const plain = top.replace("word", "f");
const cases: readonly (readonly [string, SyntaxNode["kind"], string, boolean])[] = [
  ["another instance", "instance", `reg Unused {field {} word;word->reset=1;};${top}`, true],
  [
    "a property",
    "instance",
    `reg Unused {field {enable;} f;f->enable=f;};${top.replace("word", "enable")}`,
    true,
  ],
  [
    "the property of a reference",
    "instance",
    `reg Unused {field {} f;field {} g;f->next=g->anded;};${top.replace("word", "anded")}`,
    true,
  ],
  [
    "another path",
    "instance",
    `reg Part {field {} word;};addrmap Unused {Part p;p.word->reset=1;};${top}`,
    true,
  ],
  ["a type", "instance", `field word {};reg Unused {word f;};${top}`, true],
  [
    "an argument",
    "instance",
    `reg Part #(longint word=1) {field {} f[word];};addrmap Unused {Part #(.word(2)) p;};${top}`,
    true,
  ],
  [
    "a member",
    "instance",
    `enum E {word;};reg Unused {field {encode=E;reset=E::word;} f;};${top}`,
    true,
  ],
  [
    "the instance itself",
    "instance",
    `reg Part {field {} word;};addrmap Unused {Part p;p.word->reset=1;};addrmap top {Part ctrl;};`,
    true,
  ],
  [
    "a type in the same scope",
    "component",
    "field word {};reg Unused {word f;};addrmap top {reg {word f;} ctrl;};",
    true,
  ],
  [
    "a nearer type",
    "component",
    "field word {};reg Unused {field word {};word f;};addrmap top {reg {word f;} ctrl;};",
    true,
  ],
  [
    "an instance of the same name",
    "component",
    "field word {};reg Unused {field {} word;word->reset=1;};addrmap top {reg {word f;} ctrl;};",
    true,
  ],
  [
    "the enumeration as a value",
    "enum",
    `enum word {x;};reg Unused {field {encode=word;} f;};${top}`,
    true,
  ],
  [
    "a member of the enumeration",
    "enumMember",
    `enum E {word;};reg Unused {field {reset=E::word;} f;};${top}`,
    true,
  ],
  [
    "a member of another enumeration",
    "enumMember",
    `enum E {word;};reg Unused {enum E {word;};field {reset=E::word;} f;};${top}`,
    true,
  ],
  [
    "the property",
    "property",
    `property word {type=number;component=all;};reg Unused {field {word=1;} f;};${top}`,
    true,
  ],
  [
    "the enumeration, but finds an instance first",
    "enum",
    `enum word {x;};reg Unused {field {} f;field {} word;f->next=word;};${plain}`,
    true,
  ],
  [
    "a member of an enumeration with another name",
    "enumMember",
    `enum E {word;};enum F {word;};addrmap Part {addrmap Unused {reg {field {reset=F::word;} f;} inner;};};${top}`,
    true,
  ],
  [
    "a member of a struct",
    "structMember",
    `struct S {longint word;};property p {type=S;component=all;};reg Unused {field {p=S'{word:1};} f;};${top}`,
    true,
  ],
  [
    "a signal in an outer body",
    "instance",
    `addrmap Unused {signal {} word;reg {field {resetsignal=word;} f;} inner;};addrmap top {reg {field {} f;} inner;};`,
    true,
  ],
  [
    "an instance in a type that is declared before its use",
    "instance",
    `reg b {field {} word;};addrmap Unused {b a;a.word->reset=1;reg b {field {} word;};b c;};${plain}`,
    true,
  ],
  [
    "an instance in a type that a directive can hide",
    "instance",
    `reg b {field {} word;};addrmap Unused {\n\`ifdef M\nreg b {field {} f;};\n\`endif\naddrmap Part {b a;a.word->reset=1;};};${plain}`,
    false,
  ],
  [
    "an instance beside a type with the name of its component",
    "instance",
    `reg b {field {} word;};addrmap Unused {reg {field {} word;} b;b a;a.word->reset=1;};${plain}`,
    true,
  ],
  [
    "an anonymous component in inactive text",
    "instance",
    `signal {} word;\n\`ifdef M\naddrmap Unused {word a;};\n\`endif\n${plain}`,
    false,
  ],
  [
    "an instance in one of two types",
    "instance",
    `addrmap Unused {b a;a.word->reset=1;};\n\`ifdef M\nreg b {field {} f;};\n\`else\nreg b {field {} word;};\n\`endif\naddrmap top {b a;};`,
    false,
  ],
  [
    "an instance that a directive can hide",
    "instance",
    `\`define A Part a;\nreg Part {field {} word;};addrmap Unused {\n\`ifdef M\nreg {field {} f;} a;\n\`else\n\`A\n\`endif\na.word->reset=1;};${plain}`,
    false,
  ],
  ["a macro", "instance", `\`define M word\n${top}`, false],
  [
    "inactive text",
    "instance",
    `\`ifdef M\nreg Unused {field {} f;f->next=word;};\n\`endif\n${top}`,
    true,
  ],
  [
    "text after a directive in the same body",
    "instance",
    `addrmap top {reg {field {} word;\n\`ifdef M\nword->reset=1;\n\`endif\n} ctrl;};`,
    false,
  ],
];
test.each(cases)("a name that means %s", (_, kind, source, accepted) => {
  const project = opened(source, "top");
  const target = nodesOf(project)
    .filter((n) => n.kind === kind && "name" in n && /^(word|enable|anded)$/.test(n.name ?? ""))
    .at(kind === "instance" ? -1 : 0);
  assert(target);
  const result = renamed(project, target);
  expect(result.ok || result.error.code).toBe(accepted || "incomplete-rename");
});

test("a rename tells the places that it cannot decide, and leaves only them if it is partial", () => {
  const source = `addrmap other {W a;};reg W {field {} f;};
\`define M W c;
addrmap top {W a;\`M};addrmap alone {W a;a.f->desc="W";};
\`ifdef N
addrmap hidden {W b; \`undef W
};
\`endif`;
  const project = opened(source, "top"),
    target = nodesOf(project).find((n) => n.kind === "component" && n.name === "W");
  assert(target);
  const missed = (ranges: readonly SourceRange[] = []) => ranges.map(({ start }) => start);
  const command = { kind: "rename", target, name: "Word" } as const;
  const refused = prepare(project, [command]),
    candidate = prepare(project, [{ ...command, partial: true }]);
  assert(!refused.ok && candidate.ok);
  expect(refused.error.code).toBe("incomplete-rename");
  const warnings = candidate.value.diagnostics.filter(({ code }) => code === "partial-rename");
  expect(missed(refused.error.ranges)).toContain(source.indexOf("W c"));
  expect(warnings.map(({ range }) => range)).toEqual([...(refused.error.ranges ?? [])]);
  const next = apply(project, candidate.value, "draft");
  assert(next.ok);
  const text = next.value.serialize()[0]?.text;
  expect(text).toContain("reg Word {");
  expect(text).toContain('addrmap alone {Word a;a.f->desc="W";}');
  expect(text).toContain("`define M W c;");
});
test.each([
  ["field A {};reg Unused {field B {};A p;};", "A", "A p"],
  ["field B {};reg Unused {field A {};B p;};", "A", "B p"],
  ["reg Unused {field A {};field B {};};", "A", "A {"],
])("a new name that another declaration has is refused in %j", (unused, name, place) => {
  const source = `${unused}addrmap top {reg {field {} f;} r0;};`;
  const project = opened(source, "top"),
    target = nodesOf(project).find((n) => n.kind === "component" && n.name === name);
  assert(target);
  const result = prepare(project, [{ kind: "rename", target, name: "B" }]);
  assert(!result.ok);
  expect(result.error.code).toBe("rename-capture");
  const [range] = result.error.ranges ?? [];
  expect(range?.start).toBe(source.indexOf(place));
});

test("a reserved word cannot be a new name", () => {
  const source = "reg R {field {} f;};addrmap top {R a;};";
  const project = opened(source, "top"),
    [target] = nodesOf(project);
  assert(target);
  const [, parent] = project.documents[0]?.nodes ?? [];
  assert(parent);
  // Table 2 and Table D1.
  for (const name of "rw w1 rclr bit longint within regalign componentwidth this encode".split(" ")) {
    const commands: EditCommand[] = [
      { kind: "rename", target, name },
      { kind: "duplicate", target, name },
      {
        kind: "insertInstance",
        documentId: target.documentId,
        parent,
        instance: { kind: "instance", type: "R", name },
      },
      {
        kind: "insertComponent",
        documentId: target.documentId,
        component: { kind: "reg", name, children: [{ kind: "field", instance: "f" }] },
      },
    ];
    for (const command of commands)
      expect(prepare(project, [command])).toMatchObject({ error: { code: "invalid-command" } });
  }
});

/** A map without the names of its instances. A reference is the place of its target in the map. */
function shapeOf(map: RegisterMap) {
  const all = [...map.walk()];
  const place = new Map(all.map((i, index) => [i.path, index]));
  const shape = (value: RdlValue): unknown => {
    if (value.kind === "reference") {
      const path = value.path.map(({ name }) => name).join(".");
      return [place.get(path), value.property === "anded"];
    }
    if (value.kind === "enum") return ["enum", String(value.value)];
    if (value.kind === "enumType") return value.members.map((m) => String(m.value));
    return "value" in value ? String(value.value) : value.kind;
  };
  return all.map((i) => [
    i.kind,
    i.children.length,
    Object.entries(i.properties)
      .filter(([name]) => name !== "name")
      .map(([, p]) => (p.state === "known" ? JSON.stringify(shape(p.value)) : p.state))
      .sort(),
  ]);
}
test("a rename is complete also in components without an instance", () => {
  let count = 0;
  const probed = (text: string) =>
    compile(text + "addrmap probe {Unused u;Rest s;top t;};", { top: "probe" });
  for (let seed = 0; seed < 60; seed++) {
    const { text } = new RenameDesign(seed);
    const before = probed(text);
    if (before.status !== "valid") continue;
    const project = opened(text, "top");
    for (const target of nodesOf(project)) {
      if (target.kind === "assignment" || !("name" in target)) continue;
      if (!/^[a-d]$/.test(target.name ?? "")) continue;
      const result = renamed(project, target);
      assert(result.ok, `${text}: ${target.range.start}`);
      const after = probed(result.value);
      const isSame =
        after.status === "valid" && Bun.deepEquals(shapeOf(after.map), shapeOf(before.map));
      expect({ text, seed, range: target.range, isSame }).toMatchObject({ isSame: true });
      count++;
    }
  }
  expect(count).toBeGreaterThan(100);
}, 60_000);
