import { deepFreeze, none } from "../source/index.js";
import { adoptMap, type Analysis, type RegisterMap } from "../map/index.js";
import {
  compile,
  referencesIn,
  segmentsOf,
  toolPlacesIn,
  type Compiled,
  type Reusable,
} from "./compile.js";
import { declaredEnums } from "./enum-names.js";
import { select } from "./selection.js";
import { identifier } from "./session.js";
import { compact, read, type Source } from "./source.js";
import type { ElaborateInput } from "./types.js";
export type { ElaborateInput, Configuration, ExternalProperty } from "./types.js";
export {
  builtinProperties,
  sideEffectOf,
  synonymsOf,
  userTypesOf,
  isDynamicallyAssignable,
  type PropertyRule,
} from "./properties.js";

function lazy<T>(compute: () => T) {
  let known: { readonly value: T } | undefined;
  return () => (known ??= { value: compute() }).value;
}
/** A part of an analysis that needs a new elaboration. */
const again = <T>(source: Source, compute: () => T) =>
  lazy(() => {
    const value = compute();
    compact(source);
    return value;
  });
/** Apart from `elaborate`, because the result would keep every variable of one function in memory. */
function publish(input: ElaborateInput, source: Source, compiled: Compiled): Analysis {
  const { roots, places, enumNames, diagnostics, gaps, selected } = compiled,
    { top } = input.configuration;
  const topSelection =
    selected && top
      ? deepFreeze({ name: top, definition: places.provenance(identifier(selected)) })
      : undefined;
  const report = { diagnostics, topSelection };
  const enums = lazy(() => declaredEnums(source));
  if (!roots.length)
    return Object.freeze({
      status: "failed",
      ...report,
      gaps,
      get enums() {
        return enums();
      },
    });
  const complete = !gaps.length && !diagnostics.some(({ severity }) => severity === "error");
  const map: RegisterMap = adoptMap(
    { complete, roots },
    (range) => places.provenance(range),
    (field, property) => enumNames.of(field, property),
  );
  const references = again(source, () => referencesIn(input, source));
  const hasPlaces = diagnostics.some(({ toolDifference }) => toolDifference);
  const toolPlaces = again(source, () => (hasPlaces ? toolPlacesIn(input, source, map) : none));
  const common = { map, ...report };
  if (complete)
    return Object.freeze({
      ...common,
      status: "valid",
      get references() {
        return references();
      },
      get toolPlaces() {
        return toolPlaces();
      },
      get enums() {
        return enums();
      },
    });
  return Object.freeze({
    ...common,
    status: "partial",
    gaps,
    get references() {
      return references();
    },
    get toolPlaces() {
      return toolPlaces();
    },
    get enums() {
      return enums();
    },
  });
}
/** An analysis, and what the analysis of a later text can reuse. */
export interface Compilation {
  readonly analysis: Analysis;
  readonly input: string;
  readonly source: Source;
  readonly reusable?: Reusable;
}
/** What an elaboration depends on, apart from the text. */
function inputOf({ configuration, limits, externalProperties }: ElaborateInput) {
  const { roots, top, parameters } = configuration;
  return JSON.stringify([roots, top, parameters, limits, externalProperties]);
}
function update(input: ElaborateInput, source: Source, old: Reusable) {
  const { configuration, externalProperties } = input;
  const { segments } = segmentsOf(source, configuration.top);
  const names = JSON.stringify([configuration.parameters, externalProperties]);
  const selection = select(old, segments, names);
  return selection && compile(input, source, { reusable: old, selection });
}
/** Reuses the earlier compilation where it gives the same result as a new one. */
export function elaborate(input: ElaborateInput, earlier?: Compilation): Compilation {
  const key = inputOf(input),
    old = earlier?.input === key ? earlier : undefined;
  const source = read(input, old?.source);
  const updated = old?.reusable && update(input, source, old.reusable);
  const compiled = updated?.reusable ? updated : compile(input, source);
  const analysis = publish(input, source, compiled);
  compact(source);
  return { analysis, input: key, source, reusable: compiled.reusable };
}
