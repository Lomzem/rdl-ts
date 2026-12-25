import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  apply,
  openSource,
  prepare,
  walkSyntax,
  type EditCommand,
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

const slots = ["expression", "address", "stride", "alignment"] as const;
const operators = { expression: "=", address: "@", stride: "+=", alignment: "%=" };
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
          return change === "keep" ? value : change;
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
test("only a field or a signal gets a bit range", () => {
  const project = opened("reg R {field {} f;};addrmap top {R a[2];};");
  const target = node(project, "a");
  const range = { kind: "setBitRange", target, msb: "5", lsb: "2" } as const;
  expect(edit(project, [range])).toBe("invalid-target");
  expect(edit(project, [{ kind: "removeExpression", target }])).toBe("missing-target");
});
