import { freezeNew } from "./common.js";
import { locateOffset, type LineIndex, type SourceRange } from "./text.js";
export interface SourceProvenance {
  readonly range: SourceRange;
  /** True if a macro produced some part of the range. */
  readonly generated: boolean;
  /** The macro calls, macro definitions and includes that the start of the range comes from. */
  readonly chain?: readonly SourceRange[];
  readonly logical?: { readonly file: string; readonly line: number };
}
export interface ExpansionOrigin {
  readonly start: number;
  readonly end: number;
  readonly source: SourceRange;
  readonly generated: boolean;
  readonly chain?: readonly SourceRange[];
  readonly logical?: { readonly file: string; readonly line: number };
}
export interface ProvenanceIndex {
  readonly origins: readonly ExpansionOrigin[];
  readonly lines?: LineIndex;
  /** For each origin, the first origin from there on that a macro produced. */
  readonly nextGenerated: readonly number[];
}
export function createProvenanceIndex(
  origins: readonly ExpansionOrigin[],
  lines?: LineIndex,
): ProvenanceIndex | undefined {
  let end = 0;
  for (const o of origins) {
    if (
      !Number.isSafeInteger(o.start) ||
      !Number.isSafeInteger(o.end) ||
      o.start < end ||
      o.end <= o.start
    )
      return;
    end = o.end;
  }
  const nextGenerated = origins.map(() => origins.length);
  let next = origins.length;
  for (let i = origins.length - 1; i >= 0; i--) {
    if (origins[i]?.generated) next = i;
    nextGenerated[i] = next;
  }
  return { origins: Object.freeze([...origins]), lines, nextGenerated };
}
function firstAfter({ origins }: ProvenanceIndex, offset: number) {
  let low = 0,
    high = origins.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((origins[mid]?.end ?? Infinity) <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}
export function lookupOrigin(index: ProvenanceIndex, offset: number): ExpansionOrigin | undefined {
  const origin = index.origins[firstAfter(index, offset)];
  if (origin && Number.isSafeInteger(offset) && origin.start <= offset) return origin;
}
export function provenanceForRange(
  index: ProvenanceIndex,
  documentId: string,
  range: Pick<SourceRange, "start" | "end">,
): SourceProvenance {
  const { start, end } = range;
  const atEnd = start === index.origins.at(-1)?.end;
  const i = atEnd ? index.origins.length - 1 : firstAfter(index, start);
  const first = index.origins[i];
  if (!first || first.start > start)
    return freezeNew({ range: { documentId, start, end }, generated: false });
  if (!first.generated && !first.chain && !first.logical && end <= first.end) {
    const shift = first.source.start - first.start;
    const source = { documentId: first.source.documentId, start: start + shift, end: end + shift };
    const range = Object.freeze(source);
    return Object.freeze({ range, generated: false, logical: undefined, chain: undefined });
  }
  const last = index.origins[Math.max(i, firstAfter(index, end - 1))] ?? first;
  const generated =
    first.generated || (index.origins[index.nextGenerated[i] ?? 0]?.start ?? end) < end;
  const physicalStart = first.source.start + start - first.start;
  const physicalEnd = last.source.start + Math.min(end, last.end) - last.start;
  const sameFile =
    !last.generated &&
    first.source.documentId === last.source.documentId &&
    physicalEnd >= physicalStart;
  const generatedRange = atEnd ? { ...first.source, start: first.source.end } : first.source;
  const physical = first.generated
    ? generatedRange
    : {
        documentId: first.source.documentId,
        start: physicalStart,
        end: sameFile ? physicalEnd : first.source.end,
      };
  let logical = first.logical;
  if (logical && index.lines && !first.generated) {
    const delta =
      (locateOffset(index.lines, start)?.line ?? 0) -
      (locateOffset(index.lines, first.start)?.line ?? 0);
    logical = { file: logical.file, line: logical.line + delta };
  }
  return freezeNew({
    range: physical,
    generated,
    logical,
    chain: first.chain,
  });
}
