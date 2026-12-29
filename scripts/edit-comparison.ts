import {
  open,
  parseDocument,
  type Analysis,
  type Project,
  type ProjectInput,
} from "../src/index.js";
import { EditedDesign, sharedNames } from "./edited-designs.js";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;
/** Where two values differ first. Values that are one object need no search. */
function difference(
  a: unknown,
  b: unknown,
  path = "",
  // A syntax node is in its parent more than once, so a deep one would take a very long time.
  equal = new WeakMap<object, unknown>(),
): string | undefined {
  if (Object.is(a, b)) return;
  if (!isRecord(a) || !isRecord(b)) return `${path}: ${String(a)}, not ${String(b)}`;
  if (equal.get(a) === b) return;
  const keys = Object.keys(a),
    count = Object.keys(b).length;
  if (keys.length !== count) return `${path}: ${keys.length} entries, not ${count}`;
  for (const key of keys) {
    const [item, other] = [a[key], b[key]];
    const found = item === other ? undefined : difference(item, other, `${path}.${key}`, equal);
    if (found) return found;
  }
  equal.set(a, b);
}
/** All that an analysis tells, apart from `references`, which are slow and take no part in reuse. */
function contentOf(analysis: Analysis) {
  if (analysis.status === "failed") return analysis;
  const { map, status, diagnostics, topSelection, enums } = analysis;
  const instances = [...map.walk()].map((instance) => {
    const places: unknown[] = [map.source(instance), map.definition(instance)];
    for (const name in instance.properties) {
      const property = instance.properties[name];
      if (property?.state === "known" && property.origin === "builtin") continue;
      if (property?.state !== "unset") places.push(map.propertySource(instance, name));
    }
    if (instance.kind === "field")
      places.push(
        map.enumsFor(instance),
        map.enumsFor(instance, "reset"),
        map.resetMember(instance),
      );
    return places;
  });
  const gaps = status === "partial" ? analysis.gaps : [];
  return { status, diagnostics, topSelection, enums, gaps, roots: map.roots, instances };
}
function analyze(project: Project) {
  const result = project.analyze("default");
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
/** The first difference between the documents of a project and their texts read again. */
function documentFault({ documents }: Project, { limits }: ProjectInput) {
  for (const { id, text, nodes, comments, diagnostics } of documents) {
    const read = parseDocument(text, id, limits);
    const found = difference({ id, text, nodes, comments, diagnostics }, read);
    if (found) return `document ${id}${found}`;
  }
}
export interface EditFault {
  readonly step: number;
  readonly difference: string;
  readonly before: string;
  readonly after: string;
}
interface Edited {
  readonly project: Project;
  readonly content: unknown;
  readonly text: string;
}
const textOf = ({ files }: ProjectInput) => files.map((file) => file.text).join("\n");
/**
 * Analyzes each input twice, with and without the projects before it. Gives the first difference, or
 * the first project that a later edit changed. Now and then an edit starts from an older project.
 */
export function chainFault(inputs: Iterable<ProjectInput>): EditFault | undefined {
  const known: Edited[] = [];
  let step = 0;
  for (const input of inputs) {
    const previous = known.at(step % 5 ? -1 : -3) ?? known.at(-1);
    const fresh = open(input),
      project = open(input, { previous: previous?.project });
    if (!fresh.ok || !project.ok) throw new Error("Expected a valid input.");
    const content = contentOf(analyze(fresh.value));
    // Most of the documents are not read, so a later one starts from an older one.
    const found =
      difference(contentOf(analyze(project.value)), content) ??
      (step % 3 ? undefined : documentFault(project.value, input));
    const text = textOf(input);
    if (found) return { step, difference: found, before: previous?.text ?? "", after: text };
    known.push({ project: project.value, content, text });
    step++;
  }
  for (const [step, { project, content, text }] of known.entries()) {
    const found = difference(contentOf(analyze(project)), content);
    if (found) return { step, difference: found, before: text, after: text };
  }
}
function* edits(design: EditedDesign, steps: number): Generator<ProjectInput> {
  for (let step = 0; step < steps; step++) {
    if (step) design.edit();
    yield design.input;
  }
}
export const editFault = (seed: number, steps: number) =>
  chainFault(edits(new EditedDesign(seed), steps));
/** Like `editFault`, for designs where several declarations have one name. */
export const sharedNameFault = (seed: number, steps: number) =>
  chainFault(edits(new EditedDesign(seed, sharedNames), steps));
