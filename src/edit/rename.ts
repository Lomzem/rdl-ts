import { ok, type SourceRange } from "../source/index.js";
import type { SyntaxNode } from "../syntax/index.js";
import type { Analysis, SymbolReference } from "../map/index.js";
import { inputOf } from "../project/index.js";
import type { EditCommand, TextEdit } from "./types.js";
import { sameRange, translated, failure, type Changes, type Outcome } from "./changes.js";
import { canMean } from "./meaning.js";
import { Scopes } from "./scopes.js";
function identifiers(text: string, name: string): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  const pattern = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|\\?[A-Za-z_][A-Za-z_0-9]*/g;
  for (const m of text.matchAll(pattern))
    if (m[0] === name || m[0] === `\\${name}`)
      found.push({ start: m.index, end: m.index + m[0].length });
  return found;
}
const declaration = (n: SyntaxNode) => "name" in n && n.kind !== "constraint" && n.nameRange;
function external(changes: Changes, name: string, range: SourceRange) {
  for (const c of changes.configurations) {
    if (c.top === name) {
      const report = changes.project.analyze(c.id);
      const top = report.ok && report.value.topSelection?.definition;
      if (top && !top.generated && sameRange(top.range, range)) return true;
    }
    for (const expr of [...Object.values(c.parameters ?? {}), ...Object.values(c.macros ?? {})])
      if (identifiers(expr, name).length) return true;
  }
  return inputOf(changes.project)?.externalProperties?.some(
    (p) => identifiers(p.type, name).length || identifiers(p.default ?? "", name).length,
  );
}
const key = (r: SourceRange) => JSON.stringify([r.documentId, r.start, r.end]);
function unresolved(changes: Changes, target: SyntaxNode, name: string, refs: SymbolReference[]) {
  const known = new Set(refs.filter((r) => !r.generated).map((r) => key(r.range)));
  const scopes = new Scopes(changes.documents);
  for (const doc of changes.documents.values())
    for (const r of identifiers(doc.text, name)) {
      const range = { ...r, documentId: doc.id };
      if (!known.has(key(range)) && canMean(scopes, doc, range, target)) return true;
    }
  return false;
}
export function rename(changes: Changes, c: Extract<EditCommand, { kind: "rename" }>): Outcome {
  const node = c.target,
    range = declaration(node);
  if (!range || !("name" in node) || !node.name || !changes.analyses.length)
    return failure("analysis-required", "Rename requires a declaration and configured analysis.");
  const refs = changes.analyses.flatMap((r) => (r.status === "failed" ? [] : r.references));
  const uses = refs.filter((r) => sameRange(r.definition, range));
  const dependencies = external(changes, node.name, range);
  if (c.partial) {
    changes.diagnostics.push({
      code: "partial-rename",
      severity: "warning",
      phase: "semantic",
      range,
      message:
        "Renamed only resolved references to " +
        node.name +
        "." +
        (dependencies
          ? " Check configuration.top, parameter and macro values, and external properties."
          : ""),
    });
  } else if (
    dependencies ||
    changes.analyses.some(
      (r) => r.status === "failed" || (r.status === "partial" && r.gaps.length > 0),
    ) ||
    uses.some((r) => r.generated) ||
    unresolved(changes, node, node.name, refs)
  )
    return failure(
      "incomplete-rename",
      "References may be external, generated, inactive or unresolved.",
    );
  const ranges = [range, ...uses.filter((r) => !r.generated).map((r) => r.range)];
  for (const r of new Map(ranges.map((r) => [key(r), r])).values()) {
    const added = changes.add(r, c.name);
    if (!added.ok) return added;
  }
  return ok(undefined);
}
export function checkBindings(
  before: Analysis,
  after: Analysis,
  edits: readonly TextEdit[],
  complete: boolean,
): Outcome {
  if (before.status === "failed") return ok(undefined);
  const bindings = new Map<string, SourceRange[]>();
  if (after.status !== "failed")
    for (const r of after.references) {
      if (r.generated) continue;
      const k = key(r.range);
      bindings.set(k, [...(bindings.get(k) ?? []), r.definition]);
    }
  for (const r of before.references) {
    if (r.generated) continue;
    const location = translated(r.range, edits),
      definition = translated(r.definition, edits);
    if (!location || !definition) continue;
    const resolved = bindings.get(key(location));
    if (resolved?.some((d) => !sameRange(d, definition)))
      return failure("rename-capture", "Rename would bind a reference to a different declaration.");
    if (!resolved && complete)
      return failure("incomplete-rename", "Cannot verify the renamed reference.");
  }
  return ok(undefined);
}
