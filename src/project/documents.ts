import {
  createLineIndex,
  locateRange,
  type LineIndex,
  type Limits,
  type SourceRange,
} from "../source/index.js";
import { parseDocument, type ParsedDocument } from "../syntax/index.js";
import type { SourceFile } from "../preprocess/index.js";

/** Its nodes, comments and diagnostics are read when something first asks for them. */
export interface SourceDocument extends ParsedDocument {
  readonly writable: boolean;
}
/** A text that several projects can share, and what is known about it so far. */
export class Source {
  private known?: ParsedDocument;
  private lines?: LineIndex;
  constructor(
    readonly id: string,
    readonly text: string,
    private readonly limits?: Partial<Limits>,
  ) {}
  isFor({ id, text }: SourceFile, limits?: Partial<Limits>) {
    return id === this.id && text === this.text && limits?.syntaxDepth === this.limits?.syntaxDepth;
  }
  get parsed() {
    this.known ??= parseDocument(this.text, this.id, this.limits);
    return this.known;
  }
  locate(range: SourceRange) {
    this.lines ??= createLineIndex(this.text);
    return locateRange(this.lines, this.id, range);
  }
}
export function documentOf(source: Source, writable: boolean): SourceDocument {
  const { id, text } = source;
  return Object.freeze({
    id,
    text,
    writable,
    get nodes() {
      return source.parsed.nodes;
    },
    get comments() {
      return source.parsed.comments;
    },
    get diagnostics() {
      return source.parsed.diagnostics;
    },
  });
}
