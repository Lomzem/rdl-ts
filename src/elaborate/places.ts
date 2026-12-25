import {
  freezeNew,
  provenanceForRange,
  type SourceProvenance,
  type SourceRange,
} from "../source/index.js";
import type { ExpandedUnit } from "../preprocess/index.js";
import type { Outline, Statements } from "../syntax/index.js";

export interface Unit {
  readonly expanded: ExpandedUnit;
  readonly outline: Outline;
}
/** Later than any offset in one unit, so that one number orders the text of all units. */
const UNIT = 2 ** 32;
/** For more statements than this, one index is faster than a search for each. */
const FEW = 8;
function find({ items, starts }: Statements, base: number, name: string): number | undefined {
  for (const [i, { id, tail, body }] of items.entries()) {
    const start = base + (starts[i] ?? 0);
    if (id === name) return start;
    if (!body) continue;
    const inside = tail === name ? start + body.end : find(body, start, name);
    if (inside !== undefined) return inside;
  }
}
/** Finds the source of ranges that count from the start of a statement. */
export class Places {
  /** The start of each statement, by the name that its ranges have. */
  private known = new Map<string, number | undefined>();
  private isIndexed = false;
  constructor(private readonly units: readonly Unit[]) {}
  /** A number that grows with the reading order. */
  position({ documentId, start }: SourceRange) {
    return (this.origin(documentId) ?? -UNIT) + start;
  }
  provenance(range: SourceRange): SourceProvenance {
    const origin = this.origin(range.documentId);
    const unit = origin === undefined ? undefined : this.units[Math.floor(origin / UNIT)]?.expanded;
    if (origin === undefined || !unit) return freezeNew({ range, generated: false });
    const start = (origin % UNIT) + range.start;
    const end = start + range.end - range.start;
    return provenanceForRange(unit.provenance, unit.root, { start, end });
  }
  private origin(id: string) {
    if (this.isIndexed || this.known.has(id)) return this.known.get(id);
    if (this.known.size === FEW) {
      this.known = this.index();
      this.isIndexed = true;
    } else this.known.set(id, this.search(id));
    return this.known.get(id);
  }
  private search(id: string) {
    for (const [i, { outline }] of this.units.entries()) {
      const found = find(outline, i * UNIT, id);
      if (found !== undefined) return found;
    }
  }
  private index() {
    const known = new Map<string, number>();
    const add = ({ items, starts }: Statements, base: number) => {
      for (const [i, { id, tail, body }] of items.entries()) {
        const start = base + (starts[i] ?? 0);
        if (body) known.set(tail, start + body.end);
        // Without text after the body, the tail has the name of the statement.
        known.set(id, start);
        if (body) add(body, start);
      }
    };
    for (const [i, { outline }] of this.units.entries()) add(outline, i * UNIT);
    return known;
  }
}
