import { tokenizeExpression, type InstanceNode, type SyntaxNode } from "../syntax/index.js";
import type { SourceDocument } from "../project/index.js";
import { failure, type Changes, type Outcome } from "./changes.js";
import { Scopes } from "./scopes.js";
import type { InstancePart } from "./types.js";

/** The parts that can follow the name of an instance, in the order of the grammar. */
const operators: readonly (readonly [InstancePart, string])[] = [
  ["reset", "="],
  ["address", "@"],
  ["stride", "+="],
  ["alignment", "%="],
];
export const partOrder = (part: unknown) => operators.findIndex(([name]) => name === part);
export const isPart = (slot: unknown): slot is InstancePart => partOrder(slot) >= 0;
/** The kind of an instance, if the source has its type. */
const kindOf = (changes: Changes, node: InstanceNode) =>
  node.componentKind ?? new Scopes(changes.documents).componentOf(node)?.component.componentKind;
interface Span {
  readonly start: number;
  end: number;
}
/** Finds each part with its operator. The first span has the dimensions or the bit range. */
function spansOf({ text }: SourceDocument, { nameRange, range }: InstanceNode) {
  const origin = nameRange?.end ?? range.end;
  let current: Span = { start: origin, end: origin };
  const spans = new Map<string, Span>([["", current]]);
  for (const { text: image, start, end } of tokenizeExpression(text.slice(origin, range.end))) {
    if (image === ";") break;
    const part = operators.find(([, operator]) => operator === image);
    if (part) spans.set(part[0], (current = { start: origin + start, end: origin + end }));
    else current.end = origin + end;
  }
  return spans;
}
/** Where a part goes, after the last one that comes before it. */
function placeOf(spans: ReadonlyMap<string, Span>, part: InstancePart) {
  const before = ["", ...operators.slice(0, partOrder(part)).map(([name]) => name)];
  return Math.max(...before.map((name) => spans.get(name)?.end ?? 0));
}
export function setPart(
  changes: Changes,
  doc: SourceDocument,
  node: InstanceNode,
  part: InstancePart,
  expression: string,
): Outcome {
  const kind = kindOf(changes, node);
  const isUsable = part === "reset" ? kind === "field" : kind !== "field" && kind !== "signal";
  if (kind && !isUsable)
    return failure("invalid-target", `An instance of a ${kind} cannot have this part: ${part}.`);
  if (part === "stride" && !node.dimensions.length)
    return failure("invalid-target", "Only an array can have a stride.");
  const known = node[part];
  if (known) return changes.add(known.range, expression);
  const at = placeOf(spansOf(doc, node), part);
  const operator = operators[partOrder(part)]?.[1];
  return changes.add({ ...node.range, start: at, end: at }, ` ${operator} ${expression}`);
}
export function removePart(
  changes: Changes,
  doc: SourceDocument,
  node: SyntaxNode,
  part: InstancePart,
): Outcome {
  const spans = node.kind === "instance" ? spansOf(doc, node) : undefined;
  const span = spans?.get(part);
  if (!spans || !span) return failure("missing-target", "No such expression here.");
  return changes.add({ ...node.range, start: placeOf(spans, part), end: span.end }, "", "inline");
}
export function setBitRange(
  changes: Changes,
  doc: SourceDocument,
  node: SyntaxNode,
  { msb, lsb }: { readonly msb: string; readonly lsb: string },
): Outcome {
  if (node.kind !== "instance" || !node.nameRange || kindOf(changes, node) !== "field")
    return failure("invalid-target", "Select an instance of a field.");
  const { bitRange, dimensions, nameRange } = node;
  if (bitRange) {
    const first = changes.add(bitRange.msb.range, msb);
    return first.ok ? changes.add(bitRange.lsb.range, lsb) : first;
  }
  const [width] = dimensions;
  if (width) return changes.add(width.range, `${msb}:${lsb}`);
  return changes.add({ ...nameRange, start: nameRange.end }, `[${msb}:${lsb}]`);
}
