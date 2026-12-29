import { Causes } from "./causes.js";
import { deepFreeze, type CoverageGap, type Diagnostic } from "../source/index.js";
import {
  diagnosticsOf,
  nodesAt,
  shellOf,
  withStatements,
  type Statement,
  type SyntaxNode,
} from "../syntax/index.js";
import type { Instance, RegisterMap } from "../map/index.js";
import { EnumNames } from "./enum-names.js";
import { referencesOf, reportOf } from "./findings.js";
import { Places } from "./places.js";
import { Part, partOf, typeName, type ItemCopy, type Level } from "./parts.js";
import { startOf, type Attributed, type Segment, type Selection } from "./selection.js";
import { nothing, Session, identifier, type Context, type Spent } from "./session.js";
import { externalProperties, register, audit, validateUdps } from "./declarations.js";
import { build } from "./instantiate.js";
import { inherit } from "./inherit.js";
import { firstField, layout } from "./layout.js";
import { hasManyOverlaps } from "./overlap.js";
import { outputRoot, outputTop, type MovedItems } from "./output.js";
import { placesOf } from "./tool-differences.js";
import { validate } from "./validate.js";
import type { Source } from "./source.js";
import type { Draft, ElaborateInput } from "./types.js";

/** What the next compilation can reuse. */
export interface Reusable extends Attributed {
  readonly context: Context;
  readonly spent: Spent;
}
export interface Compiled {
  readonly enumNames: EnumNames;
  readonly roots: readonly Instance[];
  readonly places: Places;
  readonly diagnostics: readonly Diagnostic[];
  readonly gaps: readonly CoverageGap[];
  /** The declaration of the top. */
  readonly selected?: SyntaxNode;
  /** Absent if one statement can change the results of others in a way that no name shows. */
  readonly reusable?: Reusable;
}
/** The statement that becomes the top if nothing in the source is wrong. */
function findTop(segments: readonly Segment[], name: string | undefined) {
  let found:
    | { readonly item: Statement; readonly segment: Segment; readonly i: number }
    | undefined;
  for (const segment of segments)
    for (const [i, item] of segment.items.entries()) {
      const shell = item.body && shellOf(item);
      if (shell?.componentKind !== "addrmap" || (name !== undefined && typeName(shell) !== name))
        continue;
      if (name === undefined || !found) found = { item, segment, i };
    }
  return found;
}
/** The statements of a source. The last segment is the body of the top, if there is one. */
export function segmentsOf(source: Source, name: string | undefined) {
  const segments: Segment[] = source.units.map((unit) => {
    const { items, starts, blocked } = unit.outline;
    return { isRoot: true, unit, base: 0, items: blocked ? [] : items, starts };
  });
  const top = findTop(segments, name);
  if (top?.item.body) {
    const { unit } = top.segment;
    segments.push({ ...top.item.body, isRoot: false, unit, base: startOf(top.segment, top.i) });
  }
  return { segments, top: top?.item };
}
interface Plan {
  readonly units: readonly Level[];
  readonly root: Level;
  readonly body?: Level;
  /** For each segment the part of each statement. */
  readonly parts: readonly (readonly Part[])[];
  readonly self: Part;
}
function planOf(
  segments: readonly Segment[],
  top: Statement | undefined,
  selection?: Selection,
): Plan {
  const shell = top && shellOf(top);
  const tops = new Set(shell && [typeName(shell) ?? "top", shell.name ?? "top"]);
  const self = new Part("", [...tops]);
  let body: Level | undefined;
  const parts: (readonly Part[])[] = [];
  function levelOf(segment: Segment, k: number): Level {
    const { isRoot, items, unit } = segment,
      kept = selection?.kept[k];
    const nodes: SyntaxNode[] = [],
      owners: Part[] = [];
    const all: (Part | undefined)[] = kept ? [...kept] : [];
    for (const i of selection?.live[k] ?? items.keys()) {
      const item = items[i];
      if (!item) continue;
      const isTop = isRoot && item === top && shell && body;
      const own = isTop
        ? [withStatements(shell, body?.nodes ?? [])]
        : nodesAt(unit.outline.text, startOf(segment, i), item);
      const part = isTop ? self : partOf(item.id, own, { isRoot, tops }, kept?.[i]);
      for (const node of own) {
        nodes.push(node);
        owners.push(part);
      }
      if (isTop || !kept?.[i]) all[i] = part;
    }
    parts[k] = all.filter((part) => part !== undefined);
    return { isRoot, tops, nodes, parts: owners };
  }
  const last = segments.length - 1,
    inner = segments[last];
  if (inner && !inner.isRoot) body = levelOf(inner, last);
  const units = segments.filter(({ isRoot }) => isRoot).map(levelOf);
  const [first] = units;
  const root =
    units.length === 1 && first
      ? first
      : {
          isRoot: true,
          tops,
          nodes: units.flatMap(({ nodes }) => nodes),
          parts: units.flatMap(({ parts }) => parts),
        };
  return { units, root, body, parts, self };
}
interface Earlier {
  readonly reusable: Reusable;
  readonly selection: Selection;
}
function start(
  input: ElaborateInput,
  source: Source,
  plan: Plan,
  { indexed = false, earlier }: { indexed?: boolean; earlier?: Earlier } = {},
) {
  const { units, root, body, self } = plan;
  const levels = body ? [body, ...units] : [...units];
  if (units.length !== 1) levels.push(root);
  const spent = earlier?.reusable.spent ?? nothing;
  const places = new Places(source.units);
  const run = new Session(!!earlier, input, places, indexed, levels, self, spent);
  run.failed = !source.expanded.complete;
  for (const { outline } of source.units)
    for (const finding of diagnosticsOf(outline.items)) {
      const gap = finding.severity === "error";
      self.findings.add({ ...finding, gap });
      if (gap) run.failed = true;
    }
  externalProperties(run);
  for (const { nodes } of units) register(run, run.root.withoutDefaults(), nodes);
  audit(run, run.root, root.nodes);
  validateUdps(run);
  return { run, ...build(run, root.nodes) };
}
function finish(run: Session, roots: readonly Draft[]) {
  inherit(run);
  for (const root of roots) layout(run, root);
  validate(run);
}
const hasField = (d: Draft) =>
  d.kind === "field" || (d.kind !== "addrmap" && firstField(d) !== undefined);
const isEqual = (a: Context, b: Context) =>
  a.msb0 === b.msb0 &&
  a.inferred === b.inferred &&
  a.mode === b.mode &&
  a.alignment === b.alignment;

/** Whether the first field of the top, which can set its bit order, is in this elaboration. */
function hasFirstField({ parts }: Plan, { selection }: Earlier) {
  const first = parts.at(-1)?.findIndex((part) => part.hasField) ?? -1;
  return first < 0 || !!selection.live.at(-1)?.includes(first);
}
function allParts({ parts, body, self }: Plan) {
  const all = parts.flat();
  // Only a split top has a slot for self. Otherwise self owns the whole recovered body.
  if (!body) all.push(self);
  return all;
}
const findingsOf = (parts: readonly Part[]) => parts.map(({ findings }) => findings);
/** The items of all statements, in the order of the source. */
function merge(children: readonly Draft[], parts: readonly Part[]): readonly (Draft | ItemCopy)[] {
  const known = new Map<Part, Draft[]>();
  for (const child of children) {
    const own = known.get(child.part);
    if (own) own.push(child);
    else known.set(child.part, [child]);
  }
  return parts.flatMap(
    (from): readonly (Draft | ItemCopy)[] =>
      known.get(from) ?? from.items.map((item, index) => ({ ...item, from, index })),
  );
}
function withItems(parts: readonly Part[], moved: MovedItems) {
  if (!moved.size) return parts;
  return parts.map((part) => {
    const items = moved.get(part);
    return items ? part.withItems(items) : part;
  });
}
/**
 * Elaborates a source, or only the statements that an edit affects. If the result has nothing to
 * reuse, the edit turned out to affect others too, and the result is wrong.
 */
export function compile(input: ElaborateInput, source: Source, earlier?: Earlier): Compiled {
  const { segments, top } = segmentsOf(source, input.configuration.top);
  const plan = planOf(segments, top, earlier?.selection);
  const { run, roots, selected } = start(input, source, plan, { earlier });
  const { places, self } = run,
    parts = allParts(plan);
  const movedItems: MovedItems = new Map();
  let items: readonly (Draft | ItemCopy)[] = [],
    context: Context | undefined;
  run.mergeTop = (d, known) => {
    context = known;
    items = earlier ? merge(d.children, plan.parts.at(-1) ?? []) : d.children;
    return items;
  };
  finish(run, roots);
  for (const d of run.top?.children ?? []) d.part.hasField ||= hasField(d);
  const instances = roots
    .filter(({ present }) => present)
    .map((d) => (d === run.top ? outputTop(run, d, items, parts, movedItems) : outputRoot(run, d)));
  run.part = self;
  if (!instances.length && roots.length)
    run.report(
      "top.absent",
      "All root components have ispresent=false.",
      selected && identifier(selected),
    );
  const isSplit = selected && selected.range.documentId === top?.id;
  const tops = new Set(self.names);
  // Then the first name of a dynamic assignment does not show which statement it changes.
  const isRepeated = plan.parts.at(-1)?.some(({ names }) => names.some((name) => tops.has(name)));
  const isIndependent =
    isSplit && !isRepeated && !run.crosses && !run.exhausted && !hasManyOverlaps(run, parts);
  const isUnchanged =
    context &&
    run.top?.present &&
    (!earlier || (isEqual(context, earlier.reusable.context) && hasFirstField(plan, earlier)));
  const { expanded } = source,
    found = reportOf(places, new Causes(source.units), findingsOf(parts));
  return {
    enumNames: new EnumNames(places, parts, selected?.range),
    roots: Object.freeze(instances),
    places,
    diagnostics: deepFreeze([...expanded.diagnostics, ...found.diagnostics]),
    gaps: deepFreeze([...expanded.gaps, ...found.gaps]),
    selected,
    reusable:
      isIndependent && isUnchanged && context && top
        ? {
            segments,
            parts: plan.parts.map((all) => withItems(all, movedItems)),
            top,
            tops,
            context,
            spent: run.spent,
          }
        : undefined,
  };
}
/** Elaborates a source again, for results that few callers need. */
function repeat(input: ElaborateInput, source: Source, indexed: boolean) {
  const { segments, top } = segmentsOf(source, input.configuration.top);
  const plan = planOf(segments, top);
  const { run, roots } = start(input, source, plan, { indexed });
  if (!indexed) run.otherPlaces = new Map();
  finish(run, roots);
  return { run, plan, roots };
}
export function referencesIn(input: ElaborateInput, source: Source) {
  const { run, plan } = repeat(input, source, true);
  return referencesOf(run.places, findingsOf(allParts(plan)));
}
export function toolPlacesIn(input: ElaborateInput, source: Source, map: RegisterMap) {
  const { run, roots } = repeat(input, source, false);
  return placesOf(map, roots, run.otherPlaces ?? new Map());
}
