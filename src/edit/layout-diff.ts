import type { Instance, Analysis } from "../map/index.js";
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
function identity(instance: Instance, edits: readonly TextEdit[]) {
  const range = instance.source?.range;
  if (!range) return;
  let start = range.start;
  for (const e of edits) {
    if (e.documentId !== range.documentId || e.start > range.start) continue;
    if (e.end <= range.start) start += e.text.length - (e.end - e.start);
    else if (e.start !== range.start || !/^\w+$/.test(e.text)) return;
  }
  return JSON.stringify([instance.kind, range.documentId, start]);
}
export function compare(
  configurationId: string,
  old: Analysis,
  next: Analysis,
  edits: readonly TextEdit[],
) {
  const changes: LayoutChange[] = [];
  if (old.status === "failed" || next.status === "failed") return changes;
  function subtree(node: Instance, action: "before" | "after") {
    changes.push({ configurationId, path: node.path, [action]: layout(node) });
    for (const child of node.children) subtree(child, action);
  }
  function siblings(previous: readonly Instance[], current: readonly Instance[]) {
    const unmatched = new Set(current);
    const byLocation = new Map<string, Instance[]>();
    for (const i of current) {
      const key = identity(i, []);
      if (key) byLocation.set(key, [...(byLocation.get(key) ?? []), i]);
    }
    for (const a of previous) {
      const matches = byLocation.get(identity(a, edits) ?? "") ?? [];
      const b =
        matches.length === 1
          ? matches[0]
          : matches.find((i) => i.name === a.name && unmatched.has(i));
      if (!b || !unmatched.delete(b)) {
        subtree(a, "before");
        continue;
      }
      const before = layout(a),
        after = layout(b);
      if (a.path !== b.path || !equal(before, after))
        changes.push({
          configurationId,
          path: b.path,
          ...(a.path !== b.path ? { previousPath: a.path } : {}),
          before,
          after,
        });
      siblings(a.children, b.children);
    }
    for (const i of unmatched) subtree(i, "after");
  }
  siblings(old.map.roots, next.map.roots);
  return changes;
}
