export interface SourceRange {
  readonly documentId: string;
  readonly start: number;
  readonly end: number;
}
export interface SourcePosition {
  readonly line: number;
  readonly column: number;
}
export interface SourceLocation {
  readonly documentId: string;
  readonly start: SourcePosition;
  readonly end: SourcePosition;
}
export interface LineIndex {
  readonly starts: readonly number[];
  readonly length: number;
}
export function createLineIndex(text: string): LineIndex {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
    if (text[i] === "\r" || text[i] === "\n") starts.push(i + 1);
  }
  return Object.freeze({ starts: Object.freeze(starts), length: text.length });
}
export function locateOffset(index: LineIndex, offset: number): SourcePosition | undefined {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > index.length) return;
  let line = 0,
    high = index.starts.length;
  while (line + 1 < high) {
    const mid = Math.floor((line + high) / 2);
    if ((index.starts[mid] ?? Infinity) <= offset) line = mid;
    else high = mid;
  }
  return { line, column: offset - (index.starts[line] ?? 0) };
}
export function offsetFromPosition(
  index: LineIndex,
  { line, column }: SourcePosition,
): number | undefined {
  const start = index.starts[line];
  if (start === undefined || !Number.isSafeInteger(column) || column < 0) return;
  const offset = start + column;
  if (offset < (index.starts[line + 1] ?? index.length + 1)) return offset;
}
export function locateRange(
  index: LineIndex,
  documentId: string,
  range: Pick<SourceRange, "start" | "end">,
): SourceLocation | undefined {
  const start = locateOffset(index, range.start),
    end = locateOffset(index, range.end);
  if (start && end && range.start <= range.end) return { documentId, start, end };
}
