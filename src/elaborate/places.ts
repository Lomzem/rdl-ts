import {
  freezeNew,
  provenanceForRange,
  type SourceProvenance,
  type SourceRange,
} from "../source/index.js";
import type { ExpandedUnit } from "../preprocess/index.js";

/** Later than any offset in one unit, so that one number orders the text of all units. */
const UNIT = 2 ** 32;
/** Finds the source of ranges in the expanded text. */
export class Places {
  private readonly units = new Map<
    string,
    { readonly unit: ExpandedUnit; readonly base: number }
  >();
  constructor(units: readonly ExpandedUnit[]) {
    for (const [i, unit] of units.entries()) this.units.set(unit.root, { unit, base: i * UNIT });
  }
  /** A number that grows with the reading order. */
  position({ documentId, start }: SourceRange) {
    return (this.units.get(documentId)?.base ?? -UNIT) + start;
  }
  provenance(range: SourceRange): SourceProvenance {
    const unit = this.units.get(range.documentId)?.unit;
    return unit
      ? provenanceForRange(unit.provenance, unit.root, range)
      : freezeNew({ range, generated: false });
  }
}
