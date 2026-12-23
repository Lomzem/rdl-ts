import { test, expect } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { open, prepare, apply, literal, type EditCommand } from "../../src/index.js";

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
