import { open, type Analysis, type Project, type ProjectInput } from "../src/index.js";
import { EditedDesign } from "./edited-designs.js";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;
/** Where two values differ first. Values that are one object need no search. */
function difference(a: unknown, b: unknown, path = ""): string | undefined {
  if (Object.is(a, b)) return;
  if (!isRecord(a) || !isRecord(b)) return `${path}: ${String(a)}, not ${String(b)}`;
  const keys = Object.keys(a),
    count = Object.keys(b).length;
  if (keys.length !== count) return `${path}: ${keys.length} entries, not ${count}`;
  for (const key of keys) {
    const [item, other] = [a[key], b[key]];
    const found = item === other ? undefined : difference(item, other, `${path}.${key}`);
    if (found) return found;
  }
}
/** All that an analysis tells, apart from `references`, which are slow and take no part in reuse. */
function contentOf(analysis: Analysis) {
  if (analysis.status === "failed") return analysis;
  const { map, status, diagnostics, topSelection } = analysis;
  const instances = [...map.walk()].map((instance) => {
    const places: unknown[] = [map.source(instance), map.definition(instance)];
    for (const name in instance.properties) {
      const property = instance.properties[name];
      if (property?.state === "known" && property.origin === "builtin") continue;
      if (property?.state !== "unset") places.push(map.propertySource(instance, name));
    }
    return places;
  });
  const gaps = status === "partial" ? analysis.gaps : [];
  return { status, diagnostics, topSelection, gaps, roots: map.roots, instances };
}
function analyze(project: Project) {
  const result = project.analyze("default");
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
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
    const found = difference(contentOf(analyze(project.value)), content);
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
function* edits(seed: number, steps: number): Generator<ProjectInput> {
  const design = new EditedDesign(seed);
  for (let step = 0; step < steps; step++) {
    if (step) design.edit();
    yield design.input;
  }
}
export const editFault = (seed: number, steps: number) => chainFault(edits(seed, steps));
