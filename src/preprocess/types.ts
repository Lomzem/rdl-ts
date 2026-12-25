import type {
  Diagnostic,
  ExpansionOrigin,
  ProvenanceIndex,
  Limits,
  SourceRange,
  CoverageGap,
} from "../source/index.js";
export interface SourceFile {
  readonly id: string;
  readonly text: string;
  readonly writable?: boolean;
}
export interface IncludeBinding {
  readonly from: string;
  readonly request: string;
  readonly to: string;
}
export interface PreprocessInput {
  readonly files: readonly SourceFile[];
  readonly roots: readonly string[];
  readonly macros?: Readonly<Record<string, string>>;
  readonly includes?: readonly IncludeBinding[];
  readonly limits?: Partial<Limits>;
  /** Whether each unit lists the source text that it reads. */
  readonly trace?: boolean;
}
/**
 * Source text that is read as it is. Text that is inserted at an offset before `end`, or at `start`
 * if the span is empty, is read at the same distance from `position` in the expanded text.
 */
export interface ReadSpan extends SourceRange {
  readonly position: number;
}
export interface ExpandedUnit {
  readonly root: string;
  readonly text: string;
  readonly provenance: ProvenanceIndex;
  readonly origins: readonly ExpansionOrigin[];
  readonly spans?: readonly ReadSpan[];
}
export interface PreprocessResult {
  readonly units: readonly ExpandedUnit[];
  readonly diagnostics: readonly Diagnostic[];
  readonly gaps: readonly CoverageGap[];
  readonly complete: boolean;
}
