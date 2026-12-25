import {
  createLineIndex,
  locateRange,
  type LineIndex,
  type Limits,
  type SourceRange,
} from "../source/index.js";
import {
  documentOf as read,
  dropNodes,
  readOutline,
  updateOutline,
  type Outline,
  type ParsedDocument,
} from "../syntax/index.js";
import type { SourceFile } from "../preprocess/index.js";

/** Its nodes, comments and diagnostics are read when something first asks for them. */
export interface SourceDocument extends ParsedDocument {
  readonly writable: boolean;
}
/** A text that several projects can share, and what is known about it so far. */
export class Source {
  private known?: ParsedDocument;
  private outline?: Outline;
  private lines?: LineIndex;
  constructor(
    readonly id: string,
    readonly text: string,
    private readonly limits?: Partial<Limits>,
    earlier?: Source,
  ) {
    // Not the source itself, because each one would keep all texts before it in memory.
    this.outline = earlier?.outline;
  }
  isFor({ id, text }: SourceFile, limits?: Partial<Limits>) {
    return id === this.id && text === this.text && limits?.syntaxDepth === this.limits?.syntaxDepth;
  }
  get parsed() {
    if (!this.known) {
      const { outline, text, limits } = this;
      this.outline = outline ? updateOutline(outline, text, limits) : readOutline(text, limits);
      this.known = read(this.outline, this.id);
      dropNodes(this.outline.items);
    }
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
