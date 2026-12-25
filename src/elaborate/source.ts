import { preprocess, type PreprocessResult } from "../preprocess/index.js";
import { dropNodes, readOutline, updateOutline } from "../syntax/index.js";
import type { Unit } from "./places.js";
import type { ElaborateInput } from "./types.js";

/** The expanded text of a configuration, statement by statement. */
export interface Source {
  readonly expanded: PreprocessResult;
  readonly units: readonly Unit[];
}
/** Keeps each statement of an earlier source that an edit did not change. */
export function read({ configuration, files, limits }: ElaborateInput, earlier?: Source): Source {
  const expanded = preprocess({ ...configuration, files, limits });
  const units = expanded.units.map((unit, i) => {
    const old = earlier?.units[i]?.outline;
    const { text } = unit;
    return {
      expanded: unit,
      outline: old ? updateOutline(old, text, limits) : readOutline(text, limits),
    };
  });
  return { expanded, units };
}
/** Makes a source smaller that is not in use at the moment. */
export function compact({ units }: Source) {
  for (const { outline } of units) dropNodes(outline.items);
}
