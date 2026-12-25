import { pathAt } from "../syntax/index.js";
import type { SourceRange } from "../source/index.js";
import type { SourceDocument } from "../project/index.js";
import type { Instance, Analysis, RegisterMap } from "../map/index.js";
import { sameRange, type Shifts } from "./changes.js";
import type { Layout, LayoutChange } from "./types.js";
function layout(i: Instance): Layout {
  const { dimensions } = i;
  if (i.kind === "field") return { dimensions, lsb: i.lsb, msb: i.msb };
  if (i.kind === "signal") return { dimensions };
  const { address, stride, size, occupiedSize } = i;
  return { dimensions, address, stride, size, occupiedSize };
}
function equal(a: Layout, b: Layout) {
  return (
    a.address === b.address &&
    a.stride === b.stride &&
    a.size === b.size &&
    a.occupiedSize === b.occupiedSize &&
    a.lsb === b.lsb &&
    a.msb === b.msb &&
    a.dimensions.length === b.dimensions.length &&
    a.dimensions.every((v, i) => b.dimensions[i] === v)
  );
}
/** An analysis with the documents that it comes from. */
interface Side {
  readonly analysis: Analysis;
  readonly documents: ReadonlyMap<string, SourceDocument>;
}
type Find = (
  map: RegisterMap,
  instance: Instance,
  documents: Side["documents"],
) => SourceRange | undefined;
const rangeOf: Find = (map, instance) => map.source(instance)?.range;
/** An instance has the range of its statement if it is the only one there, and else its own. */
const nameOf: Find = (map, instance, documents) => {
  const range = rangeOf(map, instance, documents),
    document = range && documents.get(range.documentId);
  if (!document) return;
  const node = pathAt(document, range.start).find((n) => sameRange(n.range, range));
  return node?.nameRange;
};
const locate = ({ kind }: Instance, { documentId, start }: SourceRange) =>
  JSON.stringify([kind, documentId, start]);
/** Where an instance is after the edits. */
function relocate(shifts: Shifts, instance: Instance, range: SourceRange) {
  const { shift, edit } = shifts.at(range);
  const kept = !edit || edit.start > range.start;
  const renamed = edit?.start === range.start && /^\\?\w+$/.test(edit.text);
  if (kept || renamed) return locate(instance, { ...range, start: range.start + shift });
}
export function compare(configurationId: string, from: Side, to: Side, shifts: Shifts) {
  const changes: LayoutChange[] = [];
  const old = from.analysis,
    next = to.analysis;
  if (old.status === "failed" || next.status === "failed") return changes;
  const { map: before } = old,
    { map: after } = next;
  function subtree(node: Instance, action: "before" | "after") {
    changes.push({ configurationId, path: node.path, [action]: layout(node) });
    for (const child of node.children) subtree(child, action);
  }
  /** Takes the instances out of `unmatched` that others have become. */
  function match(previous: readonly Instance[], unmatched: Set<Instance>) {
    const found = new Map<Instance, Instance>();
    // The search for a name is slow, and most instances have the same range as before.
    for (const find of [rangeOf, nameOf]) {
      if (!unmatched.size || found.size === previous.length) break;
      const byLocation = new Map<string, Map<string, Instance>>();
      for (const i of unmatched) {
        const range = find(after, i, to.documents);
        if (!range) continue;
        const key = locate(i, range);
        const names = byLocation.get(key) ?? new Map<string, Instance>();
        byLocation.set(key, names.set(i.name, i));
      }
      for (const a of previous) {
        const range = found.has(a) ? undefined : find(before, a, from.documents);
        const matches = byLocation.get((range && relocate(shifts, a, range)) ?? "");
        const b = matches?.size === 1 ? [...matches.values()][0] : matches?.get(a.name);
        if (b && unmatched.delete(b)) found.set(a, b);
      }
    }
    return found;
  }
  function siblings(previous: readonly Instance[], current: readonly Instance[]) {
    const unmatched = new Set(current);
    // An analysis that reuses another one keeps the instances that did not change.
    const changed = previous.filter((i) => !unmatched.delete(i));
    const matches = match(changed, unmatched);
    for (const a of changed) {
      const b = matches.get(a);
      if (!b) {
        subtree(a, "before");
        continue;
      }
      const [was, is] = [layout(a), layout(b)];
      if (a.path !== b.path || !equal(was, is))
        changes.push({
          configurationId,
          path: b.path,
          ...(a.path !== b.path ? { previousPath: a.path } : {}),
          before: was,
          after: is,
        });
      siblings(a.children, b.children);
    }
    for (const i of unmatched) subtree(i, "after");
  }
  siblings(old.map.roots, next.map.roots);
  return changes;
}
