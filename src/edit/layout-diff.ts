import { countLeading, type SourceRange } from "../source/index.js";
import type { Instance, Analysis, RegisterMap } from "../map/index.js";
import type { Layout, LayoutChange, TextEdit } from "./types.js";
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
const locate = ({ kind }: Instance, { documentId, start }: SourceRange) =>
  JSON.stringify([kind, documentId, start]);
/** Finds where an instance starts after the edits, which are sorted and do not overlap. */
function relocate(edits: readonly TextEdit[]) {
  const moves = new Map<string, { edit: TextEdit; shift: number }[]>();
  for (const edit of edits) {
    const known = moves.get(edit.documentId) ?? [];
    const shift = (known.at(-1)?.shift ?? 0) + edit.text.length - (edit.end - edit.start);
    known.push({ edit, shift });
    moves.set(edit.documentId, known);
  }
  return (map: RegisterMap, instance: Instance) => {
    const range = map.source(instance)?.range;
    if (!range) return;
    const known = moves.get(range.documentId) ?? [];
    const next = countLeading(known, ({ edit }) => edit.end <= range.start);
    const start = range.start + (known[next - 1]?.shift ?? 0),
      edit = known[next]?.edit;
    const kept = !edit || edit.start > range.start;
    const renamed = edit?.start === range.start && /^\w+$/.test(edit.text);
    if (kept || renamed) return locate(instance, { ...range, start });
  };
}
export function compare(
  configurationId: string,
  old: Analysis,
  next: Analysis,
  edits: readonly TextEdit[],
) {
  const changes: LayoutChange[] = [];
  if (old.status === "failed" || next.status === "failed") return changes;
  const { map: before } = old,
    { map: after } = next;
  const moved = relocate(edits);
  function subtree(node: Instance, action: "before" | "after") {
    changes.push({ configurationId, path: node.path, [action]: layout(node) });
    for (const child of node.children) subtree(child, action);
  }
  function siblings(previous: readonly Instance[], current: readonly Instance[]) {
    const unmatched = new Set(current);
    // An analysis that reuses another one keeps the instances that did not change.
    const changed = previous.filter((i) => !unmatched.delete(i));
    const byLocation = new Map<string, Map<string, Instance>>();
    for (const i of unmatched) {
      const range = after.source(i)?.range;
      if (!range) continue;
      const key = locate(i, range);
      const names = byLocation.get(key) ?? new Map<string, Instance>();
      byLocation.set(key, names.set(i.name, i));
    }
    for (const a of changed) {
      const matches = byLocation.get(moved(before, a) ?? "");
      const b = matches?.size === 1 ? [...matches.values()][0] : matches?.get(a.name);
      if (!b || !unmatched.delete(b)) {
        subtree(a, "before");
        continue;
      }
      const [from, to] = [layout(a), layout(b)];
      if (a.path !== b.path || !equal(from, to))
        changes.push({
          configurationId,
          path: b.path,
          ...(a.path !== b.path ? { previousPath: a.path } : {}),
          before: from,
          after: to,
        });
      siblings(a.children, b.children);
    }
    for (const i of unmatched) subtree(i, "after");
  }
  siblings(old.map.roots, next.map.roots);
  return changes;
}
