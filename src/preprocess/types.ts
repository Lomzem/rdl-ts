import type {
  Diagnostic,
  ExpansionOrigin,
  ProvenanceIndex,
  Limits,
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
}
export interface ExpandedUnit {
  readonly root: string;
  readonly text: string;
  readonly provenance: ProvenanceIndex;
  readonly origins: readonly ExpansionOrigin[];
}
export interface PreprocessResult {
  readonly units: readonly ExpandedUnit[];
  readonly diagnostics: readonly Diagnostic[];
  readonly gaps: readonly CoverageGap[];
  readonly complete: boolean;
}
