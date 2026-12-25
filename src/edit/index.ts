import { deepFreeze, nullRecord, ok, type Result } from "../source/index.js";
import { inputOf, open, ReadingOrder, type Project } from "../project/index.js";
import type { Analysis } from "../map/index.js";
import { Changes, Shifts, failure, type Outcome } from "./changes.js";
import { checkUses } from "./declare.js";
import { execute } from "./commands.js";
import { partOrder } from "./instance.js";
import { capture, list, record } from "./validate.js";
import { checkBindings, checkNames } from "./rename.js";
import { placeAppended, placeAssignments } from "./insertion.js";
import { removeInstances } from "./removal.js";
import { compare } from "./layout-diff.js";
import type {
  AcceptancePolicy,
  EditCandidate,
  EditCommand,
  EditError,
  LayoutChange,
  PrepareOptions,
} from "./types.js";
export type * from "./types.js";
export { literal } from "./render.js";

/**
 * The order of the commands has no meaning. A use needs to know the new declarations, and new parts
 * of an instance come in the order of the grammar.
 */
function stepOf(c: EditCommand) {
  if (c.kind === "declareProperty" || c.kind === "editPropertyDeclaration") return 0;
  return c.kind === "replaceExpression" ? 2 + partOrder(c.slot) : 1;
}
const projects = new WeakMap<EditCandidate, Project>();
function selected(project: Project, options?: PrepareOptions): Outcome<Map<string, Analysis>> {
  const results = new Map<string, Analysis>();
  if (options !== undefined && !record(options))
    return failure("invalid-options", "Invalid preparation options.");
  if (options?.mode === "sourceOnly") return ok(results);
  if (
    options !== undefined &&
    (options.mode !== "configured" ||
      !list(options.configurations) ||
      !options.configurations.length)
  )
    return failure("invalid-options", "Select at least one configuration.");
  for (const id of options?.configurations ?? project.configurations.map((c) => c.id)) {
    const report = project.analyze(id);
    if (!report.ok) return report;
    results.set(id, report.value);
  }
  return ok(results);
}
export function prepare(
  project: Project,
  commands: readonly EditCommand[],
  options?: PrepareOptions,
): Result<EditCandidate, EditError> {
  const input = inputOf(project);
  if (!input) return failure("invalid-project", "Expected a project created by open.");
  if (!list(commands)) return failure("invalid-command", "Expected a command list.");
  const before = selected(project, options);
  if (!before.ok) return before;
  const order = new ReadingOrder(input, new Map(project.documents.map((d) => [d.id, d])));
  const changes = new Changes(project, order, [...before.value.values()]);
  const captured: EditCommand[] = [];
  for (const command of commands) {
    const c = capture(command);
    if (!c) return failure("invalid-command", "Malformed edit command or expression.");
    captured.push(c);
  }
  let complete = false;
  for (const c of captured.sort((a, b) => stepOf(a) - stepOf(b))) {
    const result = execute(changes, c);
    if (!result.ok) return result;
    if (c.kind === "rename") complete ||= !c.partial;
  }
  const usable = checkUses(changes);
  if (!usable.ok) return usable;
  const placed = placeAssignments(changes);
  if (!placed.ok) return placed;
  const appended = placeAppended(changes);
  if (!appended.ok) return appended;
  const removed = removeInstances(changes);
  if (!removed.ok) return removed;
  const edits = changes.finish();
  if (!edits.ok) return edits;
  const files = project
    .serialize()
    .map((f) => ({ ...f, text: changes.updatedText.get(f.id) ?? f.text }));
  for (const [id, text] of changes.updatedText)
    if (!changes.documents.has(id)) files.push({ id, text, writable: true });
  const next = open(
    { ...input, files, configurations: changes.configurations },
    { previous: project },
  );
  if (!next.ok) return next;
  const shifts = new Shifts(edits.value);
  const documents = new Map(next.value.documents.map((doc) => [doc.id, doc]));
  const named = checkNames(changes, documents, shifts);
  if (!named.ok) return named;
  const analyses = nullRecord<Analysis>();
  const layoutChanges: LayoutChange[] = [];
  const diagnostics = changes.diagnostics;
  for (const [id, old] of before.value) {
    const result = next.value.analyze(id);
    if (!result.ok) return result;
    const after = result.value;
    analyses[id] = after;
    if (changes.renames.length) {
      const bindings = checkBindings(old, after, shifts, complete);
      if (!bindings.ok) return bindings;
    }
    const from = { analysis: old, documents: changes.documents },
      to = { analysis: after, documents };
    for (const change of compare(id, from, to, shifts)) layoutChanges.push(change);
    for (const d of after.diagnostics) diagnostics.push(d);
  }
  if (!before.value.size)
    for (const doc of next.value.documents) for (const d of doc.diagnostics) diagnostics.push(d);
  const candidate = Object.freeze({
    base: project,
    edits: deepFreeze(edits.value),
    analyses: Object.freeze(analyses),
    diagnostics: deepFreeze(diagnostics),
    layoutChanges: deepFreeze(layoutChanges),
  });
  projects.set(candidate, next.value);
  return ok(candidate);
}
export function apply(
  current: Project,
  candidate: EditCandidate,
  policy: AcceptancePolicy = "checked",
): Result<Project, EditError> {
  const next = projects.get(candidate);
  if (!next || candidate.base !== current)
    return failure("stale-candidate", "Candidate is unknown or belongs to another project.");
  if (policy !== "checked" && policy !== "draft")
    return failure("invalid-policy", "Unknown acceptance policy.");
  const analyses = Object.values(candidate.analyses);
  if (policy === "checked" && (!analyses.length || analyses.some((a) => a.status !== "valid")))
    return failure("validation-required", "Checked edits require valid configured analysis.");
  return ok(next);
}
