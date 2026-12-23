import { test } from "bun:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import {
  createLineIndex,
  locateOffset,
  offsetFromPosition,
  createProvenanceIndex,
  lookupOrigin,
  type ExpansionOrigin,
} from "../../src/source/index.js";

test("UTF-16 positions match a linear newline scan and round-trip every offset", () => {
  const text = fc.string({
    unit: fc.oneof(
      fc.constantFrom("\r", "\n", "\r\n", "😀"),
      fc.integer({ min: 0, max: 65535 }).map((n) => String.fromCharCode(n)),
    ),
  });
  return fc.assert(
    fc.property(text, (source) => {
      const index = createLineIndex(source);
      let line = 0,
        column = 0;
      for (let offset = 0; offset <= source.length; offset++) {
        const position = locateOffset(index, offset);
        assert.deepEqual(position, { line, column });
        assert.equal(offsetFromPosition(index, position), offset);
        if (source[offset] === "\n" || (source[offset] === "\r" && source[offset + 1] !== "\n")) {
          line++;
          column = 0;
        } else column++;
      }
    }),
    { seed: 5101 },
  );
});

test("provenance lookup matches a linear scan at boundaries, in segments and in gaps", () => {
  const segment = fc.record({
    gap: fc.nat(5),
    length: fc.integer({ min: 1, max: 16 }),
    generated: fc.boolean(),
  });
  return fc.assert(
    fc.property(fc.array(segment), (segments) => {
      const origins: ExpansionOrigin[] = [];
      let end = 0;
      for (const { gap, length, generated } of segments) {
        const start = end + gap;
        end = start + length;
        origins.push({
          start,
          end,
          generated,
          source: { documentId: "file", start: 0, end: length },
        });
      }
      const index = createProvenanceIndex(origins);
      assert(index);
      for (let i = -1; i <= end; i++)
        assert.deepEqual(
          lookupOrigin(index, i),
          origins.find((o) => o.start <= i && i < o.end),
        );
    }),
    { seed: 5102 },
  );
});
