import { none, type Diagnostic, type SourceRange } from "../source/index.js";
import type { ComponentNode, InstanceNode, ParsedDocument, SyntaxNode } from "./types.js";
import type { Outline } from "./outline.js";
import type { Statement, Statements } from "./statements.js";
import { readPlaced, shellOf } from "./nodes.js";

const isRange = (value: object): value is SourceRange => "start" in value && "end" in value;
const isComponent = (value: object): value is ComponentNode =>
  "kind" in value && value.kind === "component";
/** Where the ranges of a statement start in a document. */
interface Origin {
  readonly statement: Statement;
  readonly start: number;
  /** For the ranges of the statements in its body, if its nodes have them. */
  readonly inner?: ReadonlyMap<string, number>;
}
function innerOrigins({ body }: Statement, start: number, into = new Map<string, number>()) {
  for (const [i, item] of (body?.items ?? none).entries()) {
    const at = start + (body?.starts[i] ?? 0);
    if (item.body) into.set(item.tail, at + item.body.end);
    // Without text after the body, the tail has the name of the statement.
    into.set(item.id, at);
    innerOrigins(item, at, into);
  }
  return into;
}
/**
 * A component that makes its content when something first asks for it. Most of the memory goes to
 * the contents of components, and few of them are ever read.
 */
function lazy(
  node: ComponentNode,
  readBody: () => readonly SyntaxNode[],
  readInstances: () => readonly InstanceNode[],
): ComponentNode {
  let ownBody: readonly SyntaxNode[] | undefined,
    ownInstances: readonly InstanceNode[] | undefined,
    ownChildren: readonly SyntaxNode[] | undefined;
  const body = () => (ownBody ??= readBody());
  const instances = () => (ownInstances ??= readInstances());
  return Object.freeze({
    ...node,
    get body() {
      return body();
    },
    get instances() {
      return instances();
    },
    get children() {
      return (ownChildren ??= Object.freeze([...body(), ...instances()]));
    },
  });
}
const empty = { body: none, instances: none, children: none };
/** Copies nodes that count from the start of their statement, and gives them their real place. */
class OutlineReader {
  constructor(
    private readonly outline: Outline,
    private readonly documentId: string,
  ) {}
  nodes({ items, starts }: Statements, base: number): readonly SyntaxNode[] {
    const all: SyntaxNode[] = [];
    for (const [i, item] of items.entries())
      for (const node of this.nodesOf(item, base + (starts[i] ?? 0))) all.push(node);
    return Object.freeze(all);
  }
  private nodesOf(statement: Statement, start: number): readonly SyntaxNode[] {
    const { body } = statement,
      shell = body && shellOf(statement);
    if (shell) return [this.component({ statement, start }, shell, () => this.nodes(body, start))];
    if (!statement.nodes) return this.placed(statement, start);
    const inner = body && innerOrigins(statement, start);
    return this.copies({ statement, start, inner }, statement.nodes);
  }
  /** The nodes of a statement that has none. They do not keep the content of a component. */
  private placed(statement: Statement, start: number): readonly SyntaxNode[] {
    const read = () => readPlaced(this.outline.text, start, statement, this.documentId);
    const nodes = read(),
      [node, other] = nodes;
    if (other || node?.kind !== "component") return nodes;
    const { instances } = node;
    const readBody = () => {
      const [again] = read();
      return again?.kind === "component" ? again.body : none;
    };
    return [lazy({ ...node, ...empty }, readBody, () => instances)];
  }
  private component(
    origin: Origin,
    node: ComponentNode,
    readBody = () => this.copies(origin, node.body),
  ): ComponentNode {
    const shell = this.fields(origin, { ...node, ...empty }, new Map());
    return lazy(shell, readBody, () => this.copies(origin, node.instances));
  }
  private copies<T extends SyntaxNode>(origin: Origin, nodes: readonly T[]): readonly T[] {
    return Object.freeze(nodes.map((node) => this.copy(origin, node, new Map())));
  }
  /** An object that is in two lists of a node stays one object. */
  private copy<T>(origin: Origin, value: T, known: Map<object, unknown>): T;
  private copy(origin: Origin, value: unknown, known: Map<object, unknown>): unknown {
    if (typeof value !== "object" || value === null) return value;
    if (isRange(value)) return this.range(origin, value);
    if (isComponent(value)) return this.component(origin, value);
    const earlier = known.get(value);
    if (earlier) return earlier;
    const copy = Object.freeze(
      Array.isArray(value)
        ? value.map((item: unknown) => this.copy(origin, item, known))
        : this.fields(origin, value, known),
    );
    known.set(value, copy);
    return copy;
  }
  private fields<T extends object>(origin: Origin, value: T, known: Map<object, unknown>): T;
  private fields(origin: Origin, value: object, known: Map<object, unknown>): object {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value))
      copy[key] = key === "documentId" ? this.documentId : this.copy(origin, item, known);
    return copy;
  }
  private range({ statement, start, inner }: Origin, range: SourceRange): SourceRange {
    const { id, tail, body } = statement;
    const at = tail === range.documentId && body ? start + body.end : inner?.get(range.documentId);
    const base = id === range.documentId ? start : (at ?? 0);
    return Object.freeze({
      documentId: this.documentId,
      start: base + range.start,
      end: base + range.end,
    });
  }
  /** The diagnostics in the order of the source. */
  diagnostics({ items, starts }: Statements, base: number, into: Diagnostic[] = []) {
    for (const [i, statement] of items.entries()) {
      if (!statement.faulty) continue;
      const start = base + (starts[i] ?? 0);
      if (statement.body) this.diagnostics(statement.body, start, into);
      for (const d of statement.diagnostics)
        into.push(this.copy({ statement, start }, d, new Map()));
    }
    return into;
  }
}
/** The document of an outline. It makes the nodes of a body when something first asks for them. */
export function documentOf(outline: Outline, id: string): ParsedDocument {
  const { text, blocked, comments } = outline,
    reader = new OutlineReader(outline, id);
  return Object.freeze({
    id,
    text,
    nodes: blocked ? Object.freeze([]) : reader.nodes(outline, 0),
    diagnostics: Object.freeze(reader.diagnostics(outline, 0)),
    comments: Object.freeze(
      comments.map(({ start, end }) =>
        Object.freeze({
          range: Object.freeze({ documentId: id, start, end }),
          text: text.slice(start, end),
        }),
      ),
    ),
  });
}
