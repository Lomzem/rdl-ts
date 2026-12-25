import type { SourceRange } from "../source/index.js";
import { declaredNames, type Statement, type Statements } from "../syntax/index.js";
import type { Finding } from "./findings.js";
import type { Unit } from "./places.js";

const isSyntaxError = ({ severity, phase }: Pick<Finding, "severity" | "phase">) =>
  severity === "error" && phase === "syntax";

/** The syntax errors that can be the reason for errors of the elaboration. */
export class Causes {
  /** By the name that the ranges of a malformed statement have. */
  private readonly statements = new Map<string, SourceRange>();
  /** The bodies with a malformed statement. */
  private readonly bodies = new Map<
    string,
    { readonly start: number; readonly cause: SourceRange }
  >();
  /** The text of each malformed statement, without the statements in its body. */
  private readonly texts: (readonly [text: string, cause: SourceRange])[] = [];
  private names?: ReadonlyMap<string, SourceRange>;
  constructor(units: readonly Unit[]) {
    for (const { outline } of units) this.read(outline, outline.text, 0);
  }
  private read({ items, starts }: Statements, text: string, base: number) {
    let first: SourceRange | undefined;
    for (const [i, item] of items.entries()) {
      if (!item.faulty) continue;
      const cause = this.readStatement(item, text, base + (starts[i] ?? 0));
      first ??= cause;
    }
    return first;
  }
  private readStatement(item: Statement, text: string, start: number) {
    const { id, tail, length, body } = item;
    const own = item.diagnostics.find(isSyntaxError)?.range;
    const inner = body && this.read(body, text, start);
    if (body && inner) this.bodies.set(id, { start: body.start, cause: inner });
    if (!own) return inner;
    this.statements.set(id, own).set(tail, own);
    const end = start + length;
    this.texts.push([text.slice(start, body ? start + body.start : end), own]);
    if (body) this.texts.push([text.slice(start + body.end, end), own]);
    return inner ?? own;
  }
  private named(name: string) {
    // The last entry for a name counts, and that must be the first statement.
    this.names ??= new Map(
      [...this.texts]
        .reverse()
        .flatMap(([text, cause]) =>
          [...declaredNames(text)].map((known) => [known, cause] as const),
        ),
    );
    for (const word of name.match(/\w+/gu) ?? []) {
      const cause = this.names.get(word);
      if (cause) return cause;
    }
  }
  of({ severity, phase, range, unknown }: Finding): SourceRange | undefined {
    if (severity !== "error" || phase !== "semantic") return;
    const own = range && this.statements.get(range.documentId);
    if (own) return own;
    const body = range && this.bodies.get(range.documentId);
    if (body && range.end > body.start) return body.cause;
    return unknown === undefined ? undefined : this.named(unknown);
  }
}
