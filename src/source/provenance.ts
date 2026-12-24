import { freezeNew } from "./common.js";
import { locateOffset, type LineIndex, type SourceRange } from "./text.js";
export interface SourceProvenance {
  readonly range: SourceRange;
  readonly generated: boolean;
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
  return { origins: Object.freeze([...origins]), lines };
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
  let i = atEnd ? index.origins.length - 1 : firstAfter(index, start);
  const first = index.origins[i];
  if (!first || first.start > start)
    return freezeNew({ range: { documentId, start, end }, generated: false });
  if (!first.generated && !first.chain && !first.logical && end <= first.end) {
    const shift = first.source.start - first.start;
    const source = { documentId: first.source.documentId, start: start + shift, end: end + shift };
    const range = Object.freeze(source);
    return Object.freeze({ range, generated: false, logical: undefined, chain: undefined });
  }
  const chain = new Map<string, SourceRange>();
  let generated = first.generated,
    last = first;
  for (; i < index.origins.length; i++) {
    const origin = index.origins[i];
    if (!origin || origin.start >= end) break;
    last = origin;
    generated ||= origin.generated;
    for (const link of origin.chain ?? [])
      chain.set(`${link.documentId}:${link.start}:${link.end}`, link);
  }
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
    chain: chain.size ? [...chain.values()] : undefined,
  });
}
