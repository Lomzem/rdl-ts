import {
  deepFreeze,
  type CoverageGap,
  type Diagnostic,
  type DiagnosticSeverity,
  type SourceRange,
  type ToolDifference,
} from "../source/index.js";
import type { SymbolReference } from "../map/index.js";
import type { Causes } from "./causes.js";
import type { Places } from "./places.js";

export interface Finding {
  readonly code: string;
  readonly message: string;
  /** Absent if this is only a gap. */
  readonly severity?: DiagnosticSeverity;
  readonly phase: Diagnostic["phase"];
  readonly range?: SourceRange;
  readonly expected?: string;
  readonly toolDifference?: ToolDifference;
  /** A name that has no declaration. */
  readonly unknown?: string;
  /** Whether the analysis is incomplete because of it. */
  readonly gap: boolean;
}
interface Use {
  readonly name: string;
  readonly definition: SourceRange;
  readonly range: SourceRange;
}
const keyOf = ({ documentId, start, end }: SourceRange) => `${documentId} ${start} ${end}`;
/** What a part of the source adds to an analysis. Ranges point into the expanded text. */
export class Findings {
  private known?: Map<string, Finding>;
  private uses?: Map<string, Use>;
  /** Keeps one of the findings that say the same about the same place. */
  add(finding: Finding) {
    const { code, message, range } = finding;
    (this.known ??= new Map()).set(`${code} ${range ? keyOf(range) : ""} ${message}`, finding);
  }
  reference(use: Use) {
    const key = `${keyOf(use.range)} ${keyOf(use.definition)} ${use.name}`;
    (this.uses ??= new Map()).set(key, use);
  }
  findings(): Iterable<Finding> {
    return this.known?.values() ?? [];
  }
  references(): Iterable<Use> {
    return this.uses?.values() ?? [];
  }
}
/** Sorts by several numbers or strings, the first one first. */
function byKeys<T>(items: readonly (readonly [T, ...(number | string)[]])[]) {
  return [...items]
    .sort((a, b) => {
      for (let i = 1; i < a.length; i++) {
        const [x, y] = [a[i] ?? 0, b[i] ?? 0];
        if (x < y) return -1;
        if (x > y) return 1;
      }
      return 0;
    })
    .map(([item]) => item);
}
/** Gives each history a number, because one can be long. */
class Ids {
  private readonly known = new Map<unknown, number>();
  of(item: unknown) {
    const id = this.known.get(item) ?? this.known.size;
    this.known.set(item, id);
    return id;
  }
}
/** The diagnostics and gaps in the order of the source. A limit that ended the analysis is last. */
export function reportOf(places: Places, causes: Causes, parts: readonly Findings[]) {
  const found: [Finding, ...(number | string)[]][] = [];
  for (const part of parts)
    for (const finding of part.findings()) {
      const { range, code, message } = finding;
      const place = range ? places.position(range) : -Infinity;
      const last = Number(code === "resource.instances");
      found.push([finding, last, place, (range?.end ?? 0) - (range?.start ?? 0), code, message]);
    }
  const ids = new Ids();
  const diagnostics = new Map<string, Diagnostic>(),
    gaps = new Map<string, CoverageGap>();
  for (const item of byKeys(found)) {
    const { gap, severity, unknown: _, ...finding } = item;
    const provenance = finding.range && places.provenance(finding.range),
      range = provenance?.range;
    const place = range && `${ids.of(range.documentId)} ${range.start} ${range.end}`;
    const key = `${finding.code} ${place} ${finding.message}`;
    const { code, message } = finding;
    if (severity && !diagnostics.has(key)) {
      const source = causes.of(item);
      const cause = source && places.provenance(source).range;
      diagnostics.set(key, { ...finding, severity, range, provenance, ...(cause && { cause }) });
    }
    if (gap && !gaps.has(key)) gaps.set(key, { code, message, range });
  }
  return { diagnostics: [...diagnostics.values()], gaps: [...gaps.values()] };
}
export function referencesOf(places: Places, parts: readonly Findings[]) {
  const found: [Use, ...(number | string)[]][] = [];
  for (const part of parts)
    for (const use of part.references()) {
      const { range, definition, name } = use;
      const target = [places.position(definition), definition.end - definition.start];
      found.push([use, places.position(range), range.end - range.start, ...target, name]);
    }
  const ids = new Ids();
  const references = new Map<string, SymbolReference>();
  for (const { name, definition, range } of byKeys(found)) {
    const provenance = places.provenance(range);
    const { chain, logical, generated } = provenance;
    const reference = {
      name,
      definition: places.provenance(definition).range,
      range: provenance.range,
      generated,
      provenance,
    };
    const ranges = [reference.definition, reference.range].map(
      (r) => `${ids.of(r.documentId)} ${r.start} ${r.end}`,
    );
    const history = `${generated} ${ids.of(chain)} ${ids.of(logical?.file)} ${logical?.line}`;
    const key = `${ids.of(name)} ${ranges.join(" ")} ${history}`;
    if (!references.has(key)) references.set(key, reference);
  }
  return deepFreeze([...references.values()]);
}
