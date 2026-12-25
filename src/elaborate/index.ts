import { deepFreeze } from "../source/index.js";
import { adoptMap, type Analysis, type SymbolReference } from "../map/index.js";
import { compile, referencesIn, segmentsOf, type Compiled, type Reusable } from "./compile.js";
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

function lazyReferences(input: ElaborateInput, source: Source) {
  let known: readonly SymbolReference[] | undefined;
  return () => {
    if (known) return known;
    known = referencesIn(input, source);
    compact(source);
    return known;
  };
}
/** Apart from `elaborate`, because the result would keep every variable of one function in memory. */
function publish(input: ElaborateInput, source: Source, compiled: Compiled): Analysis {
  const { roots, places, diagnostics, gaps, selected } = compiled,
    { top } = input.configuration;
  const topSelection =
    selected && top
      ? deepFreeze({ name: top, definition: places.provenance(identifier(selected)) })
      : undefined;
  const report = { diagnostics, topSelection };
  if (!roots.length) return Object.freeze({ status: "failed", ...report, gaps });
  const complete = !gaps.length && !diagnostics.some(({ severity }) => severity === "error");
  const map = adoptMap({ complete, roots }, (range) => places.provenance(range));
  const references = lazyReferences(input, source);
  const common = { map, ...report };
  if (complete)
    return Object.freeze({
      ...common,
      status: "valid",
      get references() {
        return references();
      },
    });
  return Object.freeze({
    ...common,
    status: "partial",
    gaps,
    get references() {
      return references();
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
  if (segments.length !== old.segments.length) return;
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
