import { ok, type SourceRange } from "../source/index.js";
import { pathAt, type SyntaxNode } from "../syntax/index.js";
import type { Analysis, SymbolReference } from "../map/index.js";
import { inputOf, type Project, type SourceDocument } from "../project/index.js";
import type { EditCommand } from "./types.js";
import { sameRange, failure, type Changes, type Outcome, type Shifts } from "./changes.js";
import { meaningOf } from "./meaning.js";
import { Scopes } from "./scopes.js";
/** A rename, with the places that only the source shows, because no analysis uses them. */
export interface Rename {
  readonly name: string;
  readonly definition: SourceRange;
  readonly unused: readonly SourceRange[];
}
const other = String.raw`\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"`;
/** The places of a name that are not in a comment or a string. */
function* identifiers(text: string, name: string): Generator<{ start: number; end: number }> {
  if (!text.includes(name)) return;
  const pattern = new RegExp(String.raw`${other}|\\?[A-Za-z_][A-Za-z_0-9]*`, "g");
  for (const { 0: found, index } of text.matchAll(pattern))
    if (found === name || found === `\\${name}`) yield { start: index, end: index + found.length };
}
function* placesOf(documents: ReadonlyMap<string, SourceDocument>, name: string) {
  for (const doc of documents.values())
    for (const place of identifiers(doc.text, name))
      yield { doc, range: { ...place, documentId: doc.id } };
}
const has = (text: string, name: string) => !identifiers(text, name).next().done;
const declaration = (n: SyntaxNode) => "name" in n && n.kind !== "constraint" && n.nameRange;
/** What uses a name outside the source. */
function external(changes: Changes, name: string, range: SourceRange) {
  const isTop = (id: string) => {
    const report = changes.project.analyze(id),
      selected = report.ok ? report.value.topSelection?.definition : undefined;
    return selected && !selected.generated && sameRange(selected.range, range);
  };
  const keysOf = (values: Readonly<Record<string, string>> = {}) =>
    Object.keys(values).filter((key) => has(values[key] ?? "", name));
  const uses = changes.configurations.flatMap(({ id, top, parameters, macros }) =>
    [
      ...(top === name && isTop(id) ? ["the top"] : []),
      ...keysOf(parameters).map((key) => `the parameter '${key}'`),
      ...keysOf(macros).map((key) => `the macro '${key}'`),
    ].map((use) => `${use} of configuration '${id}'`),
  );
  const properties = inputOf(changes.project)?.externalProperties ?? [];
  const named = properties.filter((p) => has(p.type, name) || has(p.default ?? "", name));
  return [...uses, ...named.map((p) => `the external property '${p.name}'`)];
}
const key = ({ documentId, start, end }: SourceRange) => `${start} ${end} ${documentId}`;
/** The places that no analysis explains: those that the source explains, and the others. */
function unusedPlaces(changes: Changes, target: SyntaxNode, name: string, known: Set<string>) {
  const scopes = new Scopes(changes.documents);
  const found: Record<"yes" | "maybe" | "no", SourceRange[]> = { yes: [], maybe: [], no: [] };
  for (const { doc, range } of placesOf(changes.documents, name))
    if (!known.has(key(range))) found[meaningOf(scopes, doc, range, target)].push(range);
  return found;
}
const unique = (ranges: readonly SourceRange[]) => [
  ...new Map(ranges.map((range) => [key(range), range])).values(),
];
/** The references that have the length of a name, because most others are not needed. */
const referencesTo = (analyses: readonly Analysis[], name: string): readonly SymbolReference[] =>
  analyses.flatMap((analysis) =>
    analysis.status === "failed"
      ? []
      : analysis.references.filter(
          ({ range, generated }) => generated || range.end - range.start <= name.length + 1,
        ),
  );
export function rename(changes: Changes, c: Extract<EditCommand, { kind: "rename" }>): Outcome {
  const node = c.target,
    range = declaration(node),
    { analyses } = changes;
  if (!range || !("name" in node) || !node.name || !analyses.length)
    return failure("analysis-required", "Rename requires a declaration and configured analysis.");
  const { name } = node;
  const refs = referencesTo(analyses, name),
    uses = refs.filter((r) => sameRange(r.definition, range));
  const known = new Set(refs.filter((r) => !r.generated).map((r) => key(r.range)));
  const unused = unusedPlaces(changes, node, name, known);
  const missed = unique([...unused.maybe, ...uses.filter((r) => r.generated).map((r) => r.range)]);
  const outside = external(changes, name, range);
  const gaps = analyses.flatMap((r) => (r.status === "partial" ? r.gaps : []));
  const isIncomplete = gaps.length > 0 || analyses.some(({ status }) => status === "failed");
  const reasons = [
    ...(missed.length ? [`Places in the source that can mean it: ${missed.length}.`] : []),
    ...outside.map((use) => `Its name is in ${use}.`),
    ...(isIncomplete ? ["An analysis is not complete."] : []),
  ].join(" ");
  const isPartial = c.partial === true;
  if (reasons && !isPartial) {
    const places = missed.length ? missed : gaps.flatMap((gap) => gap.range ?? []);
    return failure("incomplete-rename", `Cannot rename every use of '${name}'. ${reasons}`, places);
  }
  const report = (message: string, place: SourceRange) =>
    changes.diagnostics.push({
      code: "partial-rename",
      severity: "warning",
      phase: "semantic",
      range: place,
      message,
    });
  if (outside.length || isIncomplete)
    report(`Renamed only the known uses of '${name}'. ${reasons}`, range);
  for (const place of missed) report(`This name can mean '${name}', which has a new name.`, place);
  const ranges = [range, ...unused.yes, ...uses.filter((r) => !r.generated).map((r) => r.range)];
  for (const place of unique(ranges)) {
    const added = changes.add(place, c.name);
    if (!added.ok) return added;
  }
  changes.renames.push({ name: c.name, definition: range, unused: unused.yes });
  return ok(undefined);
}
const captured = (range: SourceRange) =>
  failure("rename-capture", "Rename would bind a reference to a different declaration.", [range]);
const nodeAt = (doc: SourceDocument, start: number) =>
  pathAt(doc, start).find((node) => "nameRange" in node && node.nameRange?.start === start);
/** Checks the names that no analysis uses. */
export function checkNames(changes: Changes, next: Project, shifts: Shifts): Outcome {
  const documents = new Map(next.documents.map((doc) => [doc.id, doc]));
  const scopes = new Scopes(documents);
  for (const { name, definition, unused } of changes.renames) {
    const place = shifts.translated(definition),
      home = place && documents.get(place.documentId);
    const target = home && nodeAt(home, place.start);
    if (!target)
      return failure("rename-capture", `The source has no readable declaration of '${name}'.`, [
        definition,
      ]);
    const meaningAfter = (range: SourceRange) => {
      const after = shifts.translated(range),
        doc = after && documents.get(after.documentId);
      const isKept = doc?.text.slice(after?.start, after?.end).endsWith(name);
      return doc && after && isKept ? meaningOf(scopes, doc, after, target) : undefined;
    };
    if (scopes.isRepeated(target))
      return failure("rename-capture", `Another declaration beside it has the name '${name}'.`, [
        definition,
      ]);
    const lost = unused.find((range) => meaningAfter(range) !== "yes");
    if (lost) return captured(lost);
    for (const { range } of placesOf(changes.documents, name))
      if (meaningAfter(range) === "yes") return captured(range);
  }
  return ok(undefined);
}
export function checkBindings(
  before: Analysis,
  after: Analysis,
  shifts: Shifts,
  complete: boolean,
): Outcome {
  if (before.status === "failed") return ok(undefined);
  const bindings = new Map<string, SourceRange[]>();
  if (after.status !== "failed")
    for (const { generated, range, definition } of after.references) {
      if (generated) continue;
      const known = bindings.get(key(range));
      if (known) known.push(definition);
      else bindings.set(key(range), [definition]);
    }
  for (const r of before.references) {
    if (r.generated) continue;
    const location = shifts.translated(r.range),
      definition = shifts.translated(r.definition);
    if (!location || !definition) continue;
    const resolved = bindings.get(key(location));
    if (resolved?.some((d) => !sameRange(d, definition))) return captured(r.range);
    if (!resolved && complete)
      return failure("incomplete-rename", "Cannot verify the renamed reference.", [r.range]);
  }
  return ok(undefined);
}
