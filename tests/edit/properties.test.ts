import { test, expect } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  open,
  openSource,
  prepare,
  apply,
  literal,
  walkSyntax,
  type EditCommand,
  type Project,
} from "../../src/index.js";

const trivia = fc.string({
  unit: fc.constantFrom(" ", "\t", "\r\n", "\n", "/* 😀 */", "// comment\n"),
});
const locked = { id: "lib", text: "reg Word {field {} data;};", writable: false };

test("batched edits preserve untouched text, reject stale candidates and protect read-only files", () => {
  return fc.assert(
    fc.property(
      trivia,
      trivia,
      fc.string(),
      fc.nat(1000),
      (before, between, description, index) => {
        const text = before + 'addrmap top { desc = "old";' + between + "Word ctrl; };" + before;
        const opened = open({
          files: [locked, { id: "main", text }],
          configurations: [{ id: "device", roots: ["lib", "main"] }],
        });
        assert(opened.ok);
        const project = opened.value;
        const word = project.documents[0]?.nodes[0];
        const top = project.documents[1]?.nodes[0];
        assert(word && top?.kind === "component");
        const ctrl = top.body[1];
        assert(ctrl?.kind === "instance");
        const edits: EditCommand[] = [
          { kind: "rename", target: ctrl, name: "ctrl" + index },
          { kind: "setProperty", target: top, property: "desc", expression: literal(description) },
        ];
        expect(prepare(project, [...edits, { kind: "delete", target: word }])).toMatchObject({
          ok: false,
          error: { code: "read-only" },
        });
        const preview = prepare(project, edits);
        assert(preview.ok);
        const candidate = preview.value;
        assert.equal(candidate.edits.length, 2);
        let expected = text;
        for (const edit of [...candidate.edits].sort((a, b) => b.start - a.start)) {
          assert.equal(edit.documentId, "main");
          assert(0 <= edit.start && edit.start <= edit.end && edit.end <= text.length);
          expected = expected.slice(0, edit.start) + edit.text + expected.slice(edit.end);
        }
        const saved = apply(project, candidate);
        assert(saved.ok);
        assert.equal(saved.value.serialize()[1]?.text, expected);
        assert.equal(saved.value.serialize()[0]?.text, locked.text);
        for (const policy of ["checked", "draft"] as const)
          expect(apply(saved.value, candidate, policy)).toMatchObject({
            ok: false,
            error: { code: "stale-candidate" },
          });
        assert.equal(project.serialize()[1]?.text, text);
        assert.equal(project.serialize()[0]?.text, locked.text);
      },
    ),
    { seed: 5401 },
  );
});

/** A few names again and again, as enums or structs. */
const declarations = fc.uniqueArray(
  fc.record({ name: fc.constantFrom("A", "B", "C"), isEnum: fc.nat(3).map(Boolean) }),
  { selector: ({ name }) => name, maxLength: 3 },
);
const body = fc.record({ declared: declarations, split: fc.nat(3) });
const encoded = fc.constantFrom("none", "own", "default", "inner", "register", "top");

test("a field can name the enums that a map tells for it, and no others", () => {
  let id = 0;
  const written = ({
    declared,
    split,
  }: {
    declared: readonly { name: string; isEnum: boolean }[];
    split: number;
  }) => {
    const lines = declared.map(({ name, isEnum }) =>
      isEnum ? `enum ${name} {m${id++} = 0;};` : `struct ${name} {boolean s;};`,
    );
    return [lines.slice(0, split), lines.slice(split)] as const;
  };
  return fc.assert(
    fc.property(
      fc.tuple(body, body, body, body),
      encoded,
      fc.constantFrom("", 'desc = "d";'),
      fc.constantFrom(" ", "\n"),
      ([outside, inTop, inReg, inField], place, other, gap) => {
        id = 0;
        const [root, top, reg, field] = [outside, inTop, inReg, inField].map(written);
        assert(root && top && reg && field);
        const at = (own: string, line: string) => (place === own ? [line] : []);
        const text = [
          "enum Z {z = 0;};",
          ...root[0],
          "addrmap top {",
          ...at("default", "default encode = Z;"),
          ...top[0],
          "reg {",
          ...reg[0],
          "field {",
          ...field[0],
          ...at("own", "encode = Z;"),
          ...at("inner", "default encode = Z;"),
          other,
          ...field[1],
          "} f;",
          ...at("register", "f->encode = Z;"),
          ...reg[1],
          "} r0;",
          ...at("top", "r0.f->encode = Z;"),
          ...top[1],
          "};",
          ...root[1],
        ].join(gap);
        const opened = open({
          files: [{ id: "main", text }],
          configurations: [{ id: "device", roots: ["main"], top: "top" }],
        });
        assert(opened.ok);
        const project = opened.value,
          analysis = project.analyze("device");
        assert(analysis.ok && analysis.value.status === "valid");
        const { map } = analysis.value,
          target = map.find("top.r0.f");
        assert(target?.kind === "field");
        const range = map.definition(target)?.range;
        const [document] = project.documents;
        const declared = [...walkSyntax(document?.nodes ?? [])].find(
          (node) => node.kind === "component" && node.range.start === range?.start,
        );
        assert(declared);
        const offered = map.enumsFor(target) ?? [];
        for (const name of ["A", "B", "C", "Z"]) {
          const own = { kind: "setProperty", target: declared } as const,
            fromTop = { kind: "setInstanceProperty", target } as const;
          // No command changes an assignment in a body between the top and the field.
          const next =
            place === "register"
              ? openSource(text.replace("->encode = Z", `->encode = ${name}`))
              : prepared(project, {
                  ...(place === "top" ? fromTop : own),
                  property: "encode",
                  expression: name,
                });
          const after = next.ok
            ? next.value.analyze(place === "register" ? "default" : "device")
            : next;
          const found =
            after.ok && after.value.status === "valid" && after.value.map.find("top.r0.f");
          const encode = found ? found.properties.encode : undefined;
          const members =
            encode?.state === "known" && encode.value.kind === "enumType" && encode.value.members;
          expect([name, members ? members.map((m) => m.name) : undefined]).toEqual([
            name,
            offered.find((one) => one.name === name)?.definition.members.map((m) => m.name),
          ]);
        }
      },
    ),
    { seed: 2212, numRuns: 300 },
  );
});
function prepared(project: Project, command: EditCommand) {
  const candidate = prepare(project, [command]);
  return candidate.ok ? apply(project, candidate.value) : candidate;
}

test.each([
  ["reset", "bit'(\\reg::v)"],
  ["reset", "longint'(\\reg::v)"],
  ["reset", "\\reg::v"],
  ["encode", "\\reg"],
])("a new %s = %s uses the escaped enum in the field body", (property, expression) => {
  const opened = openSource(`enum \\reg { v = 1; };
    field F {
      sw = rw;
      enum \\reg { v = 1; };
    };
    reg R { F f[2]; };
    addrmap top { R r0; };`);
  assert(opened.ok);
  const target = opened.value.documents[0]?.nodes[1];
  assert(target?.kind === "component");
  const next = prepared(opened.value, { kind: "setProperty", target, property, expression });
  assert(next.ok);
  const after = next.value.analyze("default");
  assert(after.ok && after.value.status === "valid");
  const local = after.value.enums[1];
  assert(local);
  expect(after.value.references.find((ref) => ref.name === "reg")?.definition).toEqual(
    local.nameRange,
  );
});
