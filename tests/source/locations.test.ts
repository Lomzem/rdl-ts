import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import {
  createLineIndex,
  locateOffset,
  locateRange,
  offsetFromPosition,
} from "../../src/source/index.js";
test("UTF-16 offsets round-trip through CR, LF and both halves of CRLF", () => {
  const text = "😀\r\nx\ry\n";
  const index = createLineIndex(text);
  for (let offset = 0; offset <= text.length; offset++) {
    const position = locateOffset(index, offset);
    assert(position);
    expect(offsetFromPosition(index, position)).toBe(offset);
  }
  expect(locateRange(index, "main", { start: 3, end: 8 })).toEqual({
    documentId: "main",
    start: { line: 0, column: 3 },
    end: { line: 3, column: 0 },
  });
  expect(offsetFromPosition(index, { line: 0, column: 4 })).toBeUndefined();
  expect(locateRange(index, "main", { start: 1, end: 9 })).toBeUndefined();
});
