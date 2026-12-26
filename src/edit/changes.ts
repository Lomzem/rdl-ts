import {
  countLeading,
  err,
  ok,
  type ComponentKind,
  type Diagnostic,
  type Result,
  type SourceRange,
} from "../source/index.js";
import {
  hasNode,
  pathAt,
  type AssignmentNode,
  type ComponentNode,
  type SyntaxNode,
} from "../syntax/index.js";
import type { Place, Project, ReadingOrder, SourceDocument } from "../project/index.js";
import type { Analysis } from "../map/index.js";
import type { ExternalProperty } from "../elaborate/index.js";
import type { TextEdit, EditError } from "./types.js";
import type { Appended, Assignment } from "./insertion.js";
import type { InstanceList } from "./removal.js";
import type { Rename } from "./rename.js";

export type Outcome<T = void> = Result<T, EditError>;
export const failure = (code: string, message: string, ranges?: readonly SourceRange[]) =>
  err(ranges?.length ? { code, message, ranges } : { code, message });
export const sameRange = (a: SourceRange, b: SourceRange) =>
  a.documentId === b.documentId && a.start === b.start && a.end === b.end;
/** Tells where a place is after the edits, which are sorted and do not overlap. */
export class Shifts {
  private readonly moves = new Map<string, { edit: TextEdit; shift: number }[]>();
  constructor(edits: readonly TextEdit[]) {
    for (const edit of edits) {
      const known = this.moves.get(edit.documentId) ?? [];
      const shift = (known.at(-1)?.shift ?? 0) + edit.text.length - (edit.end - edit.start);
      known.push({ edit, shift });
      this.moves.set(edit.documentId, known);
    }
  }
  /** The distance that an offset moves, and the first edit that does not end before it. */
  at({ documentId, start }: SourceRange) {
    const known = this.moves.get(documentId) ?? [],
      next = countLeading(known, ({ edit }) => edit.end <= start);
    return { shift: known[next - 1]?.shift ?? 0, edit: known[next]?.edit };
  }
  /** Undefined for a text that an edit changed in part. */
  translated(range: SourceRange): SourceRange | undefined {
    const { shift, edit } = this.at(range),
      start = range.start + shift;
    if (!edit || edit.start >= range.end) return { ...range, start, end: range.end + shift };
    return sameRange(edit, range) ? { ...range, start, end: start + edit.text.length } : undefined;
  }
}
export function indentation(text: string, pos: number) {
  const line = text.slice(text.lastIndexOf("\n", pos - 1) + 1, pos);
  return /^[ \t]*/.exec(line)?.[0] ?? "";
}
export function newline(text: string, pos: number) {
  const after = text.indexOf("\n", pos);
  const near = after < 0 ? text.lastIndexOf("\n", pos - 1) : after;
  return text[near - 1] === "\r" ? "\r\n" : "\n";
}
const isBlank = (text: string) => !text.trim();
/** Whether nothing else is on the lines of a range. */
function hasOwnLines(text: string, { start, end }: SourceRange) {
  const feed = text.indexOf("\n", end);
  return (
    isBlank(text.slice(text.lastIndexOf("\n", start - 1) + 1, start)) &&
    isBlank(text.slice(end, feed < 0 ? undefined : feed))
  );
}
/** Joins removals on one line or on lines that follow. The text of a removal is its comments. */
function joined(text: string, edits: readonly TextEdit[], removals: ReadonlySet<TextEdit>) {
  const result: { edit: TextEdit; isRemoval: boolean }[] = [];
  for (const edit of edits) {
    const last = result.at(-1),
      isRemoval = removals.has(edit);
    const between = last && text.slice(last.edit.end, edit.start);
    const isNear = last && last.edit.end <= edit.start && !/\S|\n\s*\n/.test(between ?? "");
    if (isNear && last.isRemoval && isRemoval && !last.edit.text && !edit.text)
      last.edit = { ...last.edit, end: edit.end };
    else result.push({ edit, isRemoval });
  }
  return result;
}
/** Extends removals, so that they leave no empty line and no space beside another one. */
function trimmed(text: string, edits: readonly TextEdit[], removals: ReadonlySet<TextEdit>) {
  const result: TextEdit[] = [];
  const all = joined(text, edits, removals);
  for (const [i, { edit, isRemoval }] of all.entries()) {
    const previous = result.at(-1),
      next = all[i + 1]?.edit;
    if (!isRemoval) {
      result.push(edit);
      continue;
    }
    const first = Math.max(text.lastIndexOf("\n", edit.start - 1) + 1, previous?.end ?? 0),
      feed = text.indexOf("\n", edit.end) + 1 || text.length,
      stop = Math.min(feed, next?.start ?? feed);
    const start = edit.start - (/[ \t]*$/.exec(text.slice(first, edit.start))?.[0].length ?? 0),
      end = edit.end + (/^[ \t]*/.exec(text.slice(edit.end, stop))?.[0].length ?? 0);
    const endsLine = !text.slice(edit.end, feed).trim(),
      isBeforeLine = next?.start === edit.end && /^\r?\n/.test(next.text);
    const isAfterLine = previous?.end === edit.start && /\n[ \t]*$/.test(previous.text),
      startsLine = isAfterLine || start === 0 || text[start - 1] === "\n";
    if (edit.text) {
      // Another edit at the end of a line comment needs the line end.
      const isLast = endsLine && (isBeforeLine || next?.start !== edit.end);
      result.push(isLast ? { ...edit, end, text: edit.text.trimEnd() } : edit);
    } else if (startsLine && endsLine) {
      // The line goes with the line end before or after it, whichever no other edit has.
      if (isAfterLine) result[result.length - 1] = { ...previous, text: previous.text.trimEnd() };
      const before =
        start - (/\r?\n$/.exec(text.slice(Math.max(0, start - 2), start))?.[0].length ?? 0);
      if (isAfterLine) result.push({ ...edit, end });
      else if (isBeforeLine && before >= (previous?.end ?? 0))
        result.push({ ...edit, start: before });
      else result.push({ ...edit, start, end: stop === feed ? feed : end });
    } else if (startsLine) result.push({ ...edit, end });
    else if (endsLine) result.push({ ...edit, start });
    else if (text[start - 1] === "{" && text[end] === "}") result.push({ ...edit, start, end });
    else if (text[end] === "}" && end === edit.end) result.push({ ...edit, start });
    else if (start < edit.start || text[start - 1] === "{") result.push({ ...edit, end });
    else result.push(edit);
  }
  return result;
}
const assignmentKey = (property: string, target = "") => target + "->" + property;
function declaredComponents(documents: Iterable<SourceDocument>) {
  const declared = new Map<string, Set<string>>();
  for (const document of documents)
    for (const { index } of document.text.matchAll(/\bproperty\b/gu)) {
      const node = pathAt(document, index).at(-1);
      if (node?.kind !== "property" || node.range.start !== index) continue;
      const known = declared.get(node.name) ?? new Set();
      for (const component of node.components) known.add(component);
      declared.set(node.name, known);
    }
  return declared;
}
/**
 * How the comments of a removed text stay: on lines of their own, in the line, or in the line and
 * after a space.
 */
type Retained = "lines" | "inline" | "suffix";
export class Changes {
  private readonly assigned = new Map<readonly SyntaxNode[], Map<string, AssignmentNode[]>>();
  private components?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly edits: TextEdit[] = [];
  /** The new assignments of each body, whose places depend on each other. */
  readonly added = new Map<SyntaxNode, Assignment[]>();
  readonly renames: Rename[] = [];
  /** The new statements at the end of each body, or of a document. */
  readonly appended = new Map<SyntaxNode | SourceDocument, Appended>();
  /** The statement of each instance that a command deletes. */
  readonly lists = new Map<SyntaxNode, InstanceList>();
  /** One step of indentation in each document. */
  private readonly steps = new Map<string, string>();
  private readonly removals = new Set<TextEdit>();
  readonly diagnostics: Diagnostic[] = [];
  readonly documents: Map<string, SourceDocument>;
  readonly updatedText = new Map<string, string>();
  readonly declared = new Map<string, { property: ExternalProperty; place: Place }>();
  readonly uses: { readonly name: string; readonly place: Place }[] = [];
  readonly configurations;
  constructor(
    readonly project: Project,
    readonly order: ReadingOrder,
    readonly analyses: readonly Analysis[],
  ) {
    this.documents = new Map(project.documents.map((d) => [d.id, d]));
    this.configurations = project.configurations.map((c) => ({ ...c, roots: [...c.roots] }));
  }
  lookup(node: SyntaxNode): Outcome<SourceDocument> {
    const doc = this.documents.get(node?.documentId);
    if (!doc || !hasNode(doc, node))
      return failure("stale-target", "Select a node from the current project.");
    if (!doc.writable) return failure("read-only", "Read-only document: " + doc.id);
    if (node.recovered)
      return failure("uncertain-target", "Recovered syntax has unreliable edit boundaries.");
    return ok(doc);
  }
  /** Finds a node in the current source by its kind and range. */
  nodeAt<K extends SyntaxNode["kind"]>(kind: K, range: SourceRange) {
    const isMatch = (node: SyntaxNode): node is Extract<SyntaxNode, { kind: K }> =>
      node.kind === kind && !node.recovered && sameRange(node.range, range);
    let level = this.documents.get(range.documentId)?.nodes ?? [];
    while (level.length) {
      const found = level[countLeading(level, (node) => node.range.start <= range.start) - 1];
      if (found && isMatch(found)) return found;
      level = found?.children ?? [];
    }
  }
  /** The assignments of a component body to one property, or to one property of a target. */
  assignments({ body }: ComponentNode, property: string, target?: string) {
    let known = this.assigned.get(body);
    if (!known) {
      known = new Map<string, AssignmentNode[]>();
      for (const node of body) {
        if (node.kind !== "assignment" || node.default) continue;
        const key = assignmentKey(node.property, node.target);
        known.set(key, [...(known.get(key) ?? []), node]);
      }
      this.assigned.set(body, known);
    }
    return known.get(assignmentKey(property, target)) ?? [];
  }
  /** Whether the source declares a property for a kind of component. */
  isDeclared(property: string, kind: ComponentKind) {
    this.components ??= declaredComponents(this.documents.values());
    const components = this.components.get(property);
    return components?.has("all") === true || components?.has(kind) === true;
  }
  /** Refuses a range with comments, unless they stay in some form. */
  add(range: SourceRange, text: string, retain?: Retained): Outcome {
    const doc = this.documents.get(range.documentId);
    if (!doc) return failure("missing-document", "Missing document: " + range.documentId);
    if (!doc.writable) return failure("read-only", "Read-only document: " + doc.id);
    if (range.start < 0 || range.end < range.start || range.end > doc.text.length)
      return failure("invalid-range", "Invalid source range.");
    const comments = doc.comments.slice(
      countLeading(doc.comments, (c) => c.range.end <= range.start),
      countLeading(doc.comments, (c) => c.range.start < range.end),
    );
    if (comments.length && !retain)
      return failure("comment-intersection", "Replacement would remove a comment.");
    const indent = indentation(doc.text, range.start);
    let saved = retain === "suffix" ? " " : "";
    for (const [i, { text: comment, range: place }] of comments.entries()) {
      const isLast = i === comments.length - 1,
        needsLine = retain === "lines" || comment.startsWith("//");
      saved += comment;
      if (needsLine) saved += newline(doc.text, place.end);
      if (needsLine && !(isLast && retain === "lines")) saved += indent;
      else if (!isLast) saved += " ";
    }
    this.edits.push({ ...range, text: (comments.length ? saved : "") + text });
    return ok(undefined);
  }
  assign(parent: SyntaxNode, assignment: Assignment) {
    const known = this.added.get(parent);
    if (known) known.push(assignment);
    else this.added.set(parent, [assignment]);
  }
  /** The indentation of the statements in a body. */
  innerIndentation({ id, text }: SourceDocument, parent: SyntaxNode) {
    const own = indentation(text, parent.range.start),
      first = parent.children[0];
    const inner = first ? indentation(text, first.range.start) : "";
    if (inner.length > own.length) return inner;
    const step = this.steps.get(id) ?? /^[ \t]+(?=[^\s*])/mu.exec(text)?.[0] ?? "    ";
    this.steps.set(id, step);
    return own + step;
  }
  removeStatement(range: SourceRange): Outcome {
    const text = this.documents.get(range.documentId)?.text ?? "";
    const removed = this.add(range, "", hasOwnLines(text, range) ? "lines" : "inline"),
      edit = this.edits.at(-1);
    if (removed.ok && edit) this.removals.add(edit);
    return removed;
  }
  finish(): Outcome<TextEdit[]> {
    const result: TextEdit[] = [];
    for (const doc of this.documents.values()) {
      const sorted = this.edits
        .filter((e) => e.documentId === doc.id)
        .sort((a, b) => a.start - b.start || a.end - b.end);
      const local = trimmed(doc.text, sorted, this.removals);
      let offset = 0,
        text = "";
      for (const e of local) {
        const prev = result.at(-1);
        const adjoins = prev?.documentId === doc.id && prev.start === e.start;
        if (adjoins && prev.end === e.start) {
          result[result.length - 1] = { ...e, text: prev.text + e.text };
        } else if (e.start < offset || adjoins) {
          const places = [prev, e].flatMap((edit) =>
            edit ? [{ documentId: doc.id, start: edit.start, end: edit.end }] : [],
          );
          return failure("conflicting-edits", "Commands edit overlapping source ranges.", places);
        } else result.push(e);
        text += doc.text.slice(offset, e.start) + e.text;
        offset = e.end;
      }
      if (local.length) this.updatedText.set(doc.id, text + doc.text.slice(offset));
    }
    for (const [documentId, text] of this.updatedText)
      if (!this.documents.has(documentId)) result.push({ documentId, start: 0, end: 0, text });
    return ok(result);
  }
}
