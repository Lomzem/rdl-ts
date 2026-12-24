import { lookupOrigin } from "../source/index.js";
import { preprocess, type ExpandedUnit } from "../preprocess/index.js";
import { readSyntax, type ParsedDocument } from "../syntax/index.js";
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
  readonly units: readonly ExpandedUnit[];
  readonly statements: readonly Statement[];
}
/** An include guard keeps its `define next to its `ifndef, and a file its first comment on top. */
const boundary = /(?!`define\b|\/[/*])\S/y;
/** The last statement that starts before a position. */
function before(statements: readonly Statement[], position: number) {
  let low = 0,
    high = statements.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if ((statements[mid]?.start ?? Infinity) < position) low = mid + 1;
    else high = mid;
  }
  return statements[low - 1];
}
const endOf = (statements: readonly Statement[], type: string) =>
  statements.find((statement) => statement.type === type)?.end ?? Infinity;
function isUsable(statements: readonly Statement[], ready: number, positions: readonly number[]) {
  const [position, repeated] = positions;
  if (position === undefined || repeated !== undefined || position < ready) return false;
  return (before(statements, position)?.end ?? 0) <= position;
}
function startsIn(documentId: string, { units, statements }: Reading) {
  const offsets: number[] = [];
  let base = 0;
  for (const { provenance, origins, text } of units) {
    for (const { source } of origins)
      if (source.documentId === documentId) offsets.push(source.end);
    for (const { start } of statements) {
      const origin = lookupOrigin(provenance, start - base);
      if (!origin || origin.generated || origin.source.documentId !== documentId) continue;
      offsets.push(origin.source.start + start - base - origin.start);
    }
    base += text.length + 1;
  }
  return offsets;
}
/** Answers in what order the configurations of a project read its source. */
export class ReadingOrder {
  private readonly readings = new Map<Configuration, Reading>();
  constructor(
    private readonly input: ProjectInput,
    private readonly parsed: ReadonlyMap<string, ParsedDocument>,
  ) {}
  /**
   * The first offset between two root statements of a document that every configuration that reads
   * the document reads exactly once, and after a declaration of each type.
   */
  firstBoundary(documentId: string, types: ReadonlySet<string>): number | undefined {
    const configurations = this.readers(documentId);
    const offsets = this.boundaries(documentId, configurations);
    const places = offsets.map((offset) => ({ documentId, offset }));
    const usable = configurations.map((configuration) => {
      const { statements } = this.read(configuration);
      const ready = Math.max(0, ...Array.from(types, (type) => endOf(statements, type)));
      const found = this.locate(configuration, places);
      return found.map((positions) => isUsable(statements, ready, positions));
    });
    return offsets.find((_, i) => usable.every((results) => results[i]));
  }
  /** Whether each configuration that reads the second place has already read the first place. */
  precedes(first: Place, second: Place) {
    return this.readers(second.documentId).every((configuration) => {
      const [a, b] = this.locate(configuration, [first, second]);
      return b?.[0] === undefined || (a?.[0] ?? Infinity) <= b[0];
    });
  }
  /** Reads a document that no configuration reads as a root. */
  private readers(documentId: string): readonly Configuration[] {
    const { configurations } = this.input;
    const start = [{ documentId, offset: 0 }];
    const readers = configurations.filter((c) => this.locate(c, start)[0]?.length);
    return readers.length
      ? readers
      : configurations.slice(0, 1).map((c) => ({ ...c, roots: [documentId] }));
  }
  private expand(configuration: Configuration, files = this.input.files) {
    return preprocess({ ...configuration, files, limits: this.input.limits }).units;
  }
  private read(configuration: Configuration): Reading {
    const known = this.readings.get(configuration);
    if (known) return known;
    const units = this.expand(configuration);
    const statements: Statement[] = [];
    let base = 0;
    for (const unit of units) {
      const parsed = this.parsed.get(unit.root);
      const { nodes } =
        parsed?.text === unit.text ? parsed : readSyntax(unit.text, unit.root, this.input.limits);
      for (const node of nodes) {
        const list = node.kind === "instance" ? node.typeRange : undefined;
        const start = base + (list ?? node.range).start,
          end = base + node.range.end;
        const type = node.kind === "enum" || node.kind === "struct" ? node.name : undefined;
        const previous = statements.at(-1);
        if (list && previous?.start === start) previous.end = end;
        else statements.push({ start, end, type });
      }
      base += unit.text.length + 1;
    }
    const reading = { units, statements };
    this.readings.set(configuration, reading);
    return reading;
  }
  /** The offsets of a document where a root statement, a directive or a macro call can start. */
  private boundaries(documentId: string, configurations: readonly Configuration[]) {
    const text = this.input.files.find((file) => file.id === documentId)?.text ?? "";
    const readings = configurations.map((configuration) => this.read(configuration));
    const offsets = new Set([0, ...readings.flatMap((reading) => startsIn(documentId, reading))]);
    const starts = [...offsets].filter((offset) => {
      boundary.lastIndex = offset;
      return boundary.test(text);
    });
    return [...starts, text.length].sort((a, b) => a - b);
  }
  /** Finds where a configuration reads each place, by marking the places in the source. */
  private locate(configuration: Configuration, places: readonly Place[]) {
    let quote = "\0";
    while (this.input.files.some((file) => file.text.includes(quote))) quote += "\0";
    const files = this.input.files.map((file) => {
      const marks = places
        .map(({ documentId, offset }, i) => ({ documentId, offset, mark: quote + i + quote }))
        .filter((place) => place.documentId === file.id)
        .sort((a, b) => a.offset - b.offset);
      const parts = marks.map(({ offset, mark }, i) => {
        return file.text.slice(marks[i - 1]?.offset ?? 0, offset) + mark;
      });
      return { ...file, text: parts.join("") + file.text.slice(marks.at(-1)?.offset ?? 0) };
    });
    const found = places.map((): number[] => []);
    let base = 0;
    for (const { text } of this.expand(configuration, files)) {
      let removed = 0;
      for (const mark of text.matchAll(new RegExp(`${quote}(\\d+)${quote}`, "g"))) {
        found[Number(mark[1])]?.push(base + mark.index - removed);
        removed += mark[0].length;
      }
      base += text.length - removed + 1;
    }
    return found;
  }
}
