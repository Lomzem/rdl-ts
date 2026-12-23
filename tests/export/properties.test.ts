import { test, expect } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { compile, toJson, toCHeader, toMarkdown } from "../../src/index.js";

const register = fc.record({
  count: fc.integer({ min: 1, max: 5 }),
  width: fc.constantFrom(16, 32, 64),
  reset: fc.nat(255),
});
test("JSON includes all registers and fields, and text exports require complete maps", () => {
  return fc.assert(
    fc.property(fc.array(register, { minLength: 1, maxLength: 8 }), (registers) => {
      const body = registers
        .map(
          ({ width, count, reset }, i) =>
            `reg {regwidth=${width}; field {} lo[7:0]=${reset}; field {} hi[${width - 1}:8];} ctrl${i}[${count}];`,
        )
        .join("\n");
      const text = `addrmap top {${body}};`;
      const full = compile(text),
        again = compile(text),
        partial = compile(text.replace("lo[7:0]", "lo[8:0]"));
      assert(full.status === "valid" && again.status === "valid" && partial.status === "partial");
      const ir = toJson(full.map);
      assert(JSON.stringify(ir));
      const paths: string[] = [];
      for (const reg of ir.roots[0]?.children ?? []) {
        paths.push(reg.path);
        for (const field of reg.children) paths.push(field.path);
      }
      assert.deepEqual(
        paths?.sort(),
        registers.flatMap((_, i) => [`top.ctrl${i}`, `top.ctrl${i}.lo`, `top.ctrl${i}.hi`]).sort(),
      );
      for (const render of [toCHeader, toMarkdown]) {
        const result: ReturnType<typeof toCHeader> = render(full.map);
        assert(result.ok && result.value.length > 0);
        assert.deepEqual(result, render(again.map));
        expect(render(partial.map)).toMatchObject({
          ok: false,
          error: { code: "export.incomplete-map" },
        });
      }
    }),
    { seed: 5501 },
  );
});
