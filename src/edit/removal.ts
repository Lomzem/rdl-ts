import { ok, type SourceRange } from "../source/index.js";
import { pathAt, type InstanceNode, type SyntaxNode } from "../syntax/index.js";
import type { SourceDocument } from "../project/index.js";
import { failure, sameRange, type Changes, type Outcome } from "./changes.js";
import { bodyOf, statementOf } from "./insertion.js";

/** The instances of one statement. */
export interface InstanceList {
  readonly instances: readonly InstanceNode[];
  readonly deleted: Set<InstanceNode>;
  /** Removes what stays of the statement without an instance. */
  readonly removeRest: () => Outcome;
}
const isInstance = (node: SyntaxNode): node is InstanceNode => node.kind === "instance";
function listOf(
  changes: Changes,
  doc: SourceDocument,
  node: InstanceNode,
): InstanceList | undefined {
  const path = pathAt(doc, node.range.start),
    parent = path[path.indexOf(node) - 1],
    deleted = new Set<InstanceNode>();
  const { id: documentId, text } = doc;
  if (parent?.kind === "component" && parent.instances.includes(node)) {
    const { instances, range, bodyRange } = parent;
    if (parent.recovered) return;
    const removeRest = () => {
      if (parent.anonymous || !bodyRange) return changes.removeStatement(range);
      const storage = /^(?:external|internal)\s+/.exec(text.slice(range.start, bodyRange.start));
      if (storage) changes.add({ ...range, end: range.start + storage[0].length }, "", "inline");
      const end = instances.at(-1)?.range.end ?? range.end;
      return changes.add({ documentId, start: bodyRange.end + 1, end }, "", "suffix");
    };
    return { instances, deleted, removeRest };
  }
  const body = bodyOf(doc, parent),
    type = node.typeRange;
  const removeRest = () => changes.removeStatement({ documentId, ...statementOf(doc, body, node) });
  const instances = type
    ? body.nodes.filter(isInstance).filter((n) => n.typeRange && sameRange(n.typeRange, type))
    : [node];
  return instances.some(({ recovered }) => recovered)
    ? undefined
    : { instances, deleted, removeRest };
}
/** Notes an instance to delete. Its place in the text depends on the others of its statement. */
export function deleteInstance(changes: Changes, doc: SourceDocument, node: InstanceNode): Outcome {
  const list = changes.lists.get(node) ?? listOf(changes, doc, node);
  if (!list) return failure("uncertain-target", "Unreliable instance list boundaries.");
  for (const instance of list.instances) changes.lists.set(instance, list);
  if (list.deleted.has(node))
    return failure("conflicting-edits", "Two commands delete one instance.", [node.range]);
  list.deleted.add(node);
  return ok(undefined);
}
/** The deleted instances that follow each other, with the comma after or before them. */
function runsOf({ instances, deleted }: InstanceList) {
  const runs: (SourceRange & { readonly isLast: boolean })[] = [];
  let first: InstanceNode | undefined;
  for (const [i, instance] of instances.entries()) {
    const next = instances[i + 1];
    if (!deleted.has(instance)) first = undefined;
    else if (next && deleted.has(next)) first ??= instance;
    else {
      const { range } = (first ??= instance);
      const start = next ? range.start : instances[instances.indexOf(first) - 1]?.range.end;
      runs.push({
        ...range,
        start: start ?? range.start,
        end: next?.range.start ?? instance.range.end,
        isLast: !next,
      });
    }
  }
  return runs;
}
/** Removes the instances that the commands deleted. */
export function removeInstances(changes: Changes): Outcome {
  for (const list of new Set(changes.lists.values())) {
    const isEmpty = list.deleted.size === list.instances.length;
    const removed = isEmpty
      ? [list.removeRest()]
      : runsOf(list).map(({ isLast, ...range }) =>
          changes.add(range, "", isLast ? "suffix" : "inline"),
        );
    for (const result of removed) if (!result.ok) return result;
  }
  return ok(undefined);
}
