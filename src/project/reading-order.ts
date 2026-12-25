import { countLeading } from "../source/index.js";
import { preprocess, type ReadSpan } from "../preprocess/index.js";
import { parseDocument, type ParsedDocument, type SyntaxNode } from "../syntax/index.js";
import type { Configuration } from "../elaborate/index.js";
import type { ProjectInput } from "./input.js";

export interface Place {
  readonly documentId: string;
  readonly offset: number;
}
interface Statement {
  readonly start: number;
  end: number;
  readonly type?: string;
}
/** The expanded roots of one configuration, joined in the order that it reads them. */
interface Reading {
  readonly statements: readonly Statement[];
  /** For each document, the spans of each time that it is read. */
  readonly visits: ReadonlyMap<string, readonly (readonly ReadSpan[])[]>;
}
/** An include guard keeps its `define next to its `ifndef, and a file its first comment on top. */
const boundary = /(?!`define\b|\/[/*])\S/y;
/** Where a configuration reads a place. Stops after the second position. */
function positionsOf({ visits }: Reading, { documentId, offset }: Place) {
  const positions: number[] = [];
  for (const spans of visits.get(documentId) ?? []) {
    const span = spans[countLeading(spans, ({ start }) => start <= offset) - 1];
    if (span && (offset < span.end || offset === span.start))
      positions.push(span.position + offset - span.start);
    if (positions.length > 1) break;
  }
  return positions;
}
const firstPosition = (reading: Reading, place: Place) => positionsOf(reading, place)[0];
const endOf = (statements: readonly Statement[], type: string) =>
  statements.find((statement) => statement.type === type)?.end ?? Infinity;
function isUsable(reading: Reading, ready: number, place: Place) {
  const [position, repeated] = positionsOf(reading, place);
  if (position === undefined || repeated !== undefined || position < ready) return false;
  const { statements } = reading;
  const before = statements[countLeading(statements, ({ start }) => start < position) - 1];
  return (before?.end ?? 0) <= position;
}
function visitsOf(spans: readonly ReadSpan[]) {
  const visits = new Map<string, ReadSpan[][]>();
  for (const span of spans) {
    const known = visits.get(span.documentId) ?? [];
    const last = known.at(-1);
    if (last && (last.at(-1)?.start ?? 0) < span.start) last.push(span);
    else known.push([span]);
    visits.set(span.documentId, known);
  }
  return visits;
}
function statementsOf(nodes: readonly SyntaxNode[]) {
  const statements: Statement[] = [];
  let shared: number | undefined;
  for (const node of nodes) {
    const { start, end } = node.range;
    const type = node.kind === "enum" || node.kind === "struct" ? node.name : undefined;
    const typeStart = node.kind === "instance" ? node.typeRange?.start : undefined;
    const previous = statements.at(-1);
    // Each instance of one statement has its own node, which does not cover the type or the commas.
    if (previous && typeStart !== undefined && typeStart === shared) previous.end = end;
    else if (typeStart === undefined || start <= typeStart) statements.push({ start, end, type });
    else {
      const prefixed = node.kind === "instance" && (node.storage ?? node.alias) !== undefined;
      statements.push({ start: prefixed ? (previous?.end ?? 0) : typeStart, end });
    }
    shared = typeStart;
  }
  return statements;
}
/** Answers in what order the configurations of a project read its source. */
export class ReadingOrder {
  private readonly readings = new Map<Configuration, Reading>();
  private readonly alone = new Map<string, Configuration>();
  constructor(
    private readonly input: ProjectInput,
    private readonly parsed: ReadonlyMap<string, ParsedDocument>,
  ) {}
  /**
   * The first offset between two root statements of a document that every configuration that reads
   * the document reads exactly once, and after a declaration of each type.
   */
  firstBoundary(documentId: string, types: ReadonlySet<string>): number | undefined {
    const readings = this.readers(documentId).map((reading) => {
      const ends = Array.from(types, (type) => endOf(reading.statements, type));
      return { reading, ready: Math.max(0, ...ends) };
    });
    return this.boundaries(documentId).find((offset) =>
      readings.every(({ reading, ready }) => isUsable(reading, ready, { documentId, offset })),
    );
  }
  /** Whether each configuration that reads the second place has already read the first place. */
  precedes(first: Place, second: Place): boolean {
    return this.readers(second.documentId).every((reading) => {
      const position = firstPosition(reading, second);
      return position === undefined || (firstPosition(reading, first) ?? Infinity) <= position;
    });
  }
  /** Whether each of these configurations reads a place. */
  isRead(place: Place, configurations: readonly string[]): boolean {
    return this.input.configurations
      .filter(({ id }) => configurations.includes(id))
      .every((configuration) => firstPosition(this.read(configuration), place) !== undefined);
  }
  /** Reads a document that no configuration reads as a root. */
  private readers(documentId: string): readonly Reading[] {
    const { configurations } = this.input;
    const readers = configurations
      .map((configuration) => this.read(configuration))
      .filter(({ visits }) => visits.has(documentId));
    const [first] = configurations;
    if (readers.length || !first) return readers;
    const alone = this.alone.get(documentId) ?? { ...first, roots: [documentId] };
    this.alone.set(documentId, alone);
    return [this.read(alone)];
  }
  private read(configuration: Configuration): Reading {
    const known = this.readings.get(configuration);
    if (known) return known;
    const { files, limits } = this.input;
    const { units } = preprocess({ ...configuration, files, limits, trace: true });
    const statements: Statement[] = [];
    const spans: ReadSpan[] = [];
    let base = 0;
    for (const unit of units) {
      const parsed = this.parsed.get(unit.root);
      const { nodes } =
        parsed?.text === unit.text ? parsed : parseDocument(unit.text, unit.root, limits);
      for (const statement of statementsOf(nodes))
        statements.push({
          ...statement,
          start: base + statement.start,
          end: base + statement.end,
        });
      for (const span of unit.spans ?? []) spans.push({ ...span, position: base + span.position });
      base += unit.text.length + 1;
    }
    const reading = { statements, visits: visitsOf(spans) };
    this.readings.set(configuration, reading);
    return reading;
  }
  /** The offsets of a document where a root statement, a directive or a macro call can start. */
  private boundaries(documentId: string) {
    const text = this.input.files.find((file) => file.id === documentId)?.text ?? "";
    const offsets = new Set<number>();
    for (const { statements, visits } of this.readers(documentId))
      for (const span of visits.get(documentId)?.flat() ?? []) {
        offsets.add(span.start);
        const { position, start } = span,
          stop = position + span.end - start;
        let next = countLeading(statements, (statement) => statement.start < position);
        for (; (statements[next]?.start ?? Infinity) < stop; next++)
          offsets.add(start + (statements[next]?.start ?? 0) - position);
      }
    const starts = [...offsets].filter((offset) => {
      boundary.lastIndex = offset;
      return offset < text.length && boundary.test(text);
    });
    return [...starts, text.length].sort((a, b) => a - b);
  }
}
