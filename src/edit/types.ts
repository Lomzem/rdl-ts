import type { ComponentKind, Diagnostic, SourceRange } from "../source/index.js";
import type { SyntaxNode } from "../syntax/index.js";
import type { Instance, Analysis } from "../map/index.js";
import type { ExternalProperty } from "../elaborate/index.js";
import type { Project } from "../project/index.js";
export interface EditError {
  readonly code: string;
  readonly message: string;
  /** The places in the source that are the reason, for example the names that a rename misses. */
  readonly ranges?: readonly SourceRange[];
}
export interface TextEdit extends SourceRange {
  readonly text: string;
}
export interface ComponentSpec {
  readonly kind: ComponentKind;
  readonly name?: string;
  readonly instance?: string;
  readonly properties?: Readonly<Record<string, string>>;
  readonly children?: readonly (ComponentSpec | InstanceSpec)[];
  readonly dimensions?: readonly string[];
  readonly address?: string;
  readonly range?: { readonly msb: string; readonly lsb: string };
}
export interface InstanceSpec {
  readonly kind: "instance";
  readonly type: string;
  readonly name: string;
  readonly arguments?: Readonly<Record<string, string>>;
  readonly dimensions?: readonly string[];
  readonly address?: string;
  readonly stride?: string;
  readonly alignment?: string;
  readonly external?: boolean;
  readonly range?: { readonly msb: string; readonly lsb: string };
}
/**
 * A part after the name of an instance. Only a field has a `reset`, and only a component with an
 * address has the others. A stride also needs an array.
 */
export type InstancePart = "reset" | "address" | "stride" | "alignment";
/** The place of a new statement: beside another one, or else after the last one of the parent. */
export type InsertPlace =
  | { readonly before?: SyntaxNode; readonly after?: undefined }
  | { readonly before?: undefined; readonly after: SyntaxNode };
export type EditCommand =
  | {
      readonly kind: "replaceExpression";
      readonly target: SyntaxNode;
      readonly expression: string;
      /**
       * Absent for the value of an assignment or an enumeration member. If an instance does not have
       * an `InstancePart`, the command adds it.
       */
      readonly slot?:
        | InstancePart
        | { readonly dimension: number }
        | "msb"
        | "lsb"
        | { readonly parameter: string }
        | { readonly argument: string };
    }
  | {
      readonly kind: "removeExpression";
      readonly target: SyntaxNode;
      readonly slot: InstancePart;
    }
  | {
      /** For an instance of a field, with or without a range or a width. */
      readonly kind: "setBitRange";
      readonly target: SyntaxNode;
      readonly msb: string;
      readonly lsb: string;
    }
  | {
      readonly kind: "setProperty";
      readonly target: SyntaxNode;
      readonly property: string;
      readonly expression?: string;
    }
  | { readonly kind: "removeProperty"; readonly target: SyntaxNode; readonly property: string }
  | {
      readonly kind: "setInstanceProperty";
      readonly target: Instance;
      readonly property: string;
      readonly expression: string;
    }
  | {
      readonly kind: "removeInstanceProperty";
      readonly target: Instance;
      readonly property: string;
    }
  | { readonly kind: "delete"; readonly target: SyntaxNode }
  | { readonly kind: "duplicate"; readonly target: SyntaxNode; readonly name: string }
  | {
      readonly kind: "rename";
      readonly target: SyntaxNode;
      readonly name: string;
      readonly partial?: boolean;
    }
  | (InsertPlace & {
      readonly kind: "insertComponent";
      readonly documentId: string;
      readonly parent?: SyntaxNode;
      readonly component: ComponentSpec;
    })
  | (InsertPlace & {
      readonly kind: "insertInstance";
      readonly documentId: string;
      readonly parent?: SyntaxNode;
      readonly instance: InstanceSpec;
    })
  | {
      readonly kind: "createDocument";
      readonly documentId: string;
      readonly components?: readonly (ComponentSpec | InstanceSpec)[];
      readonly roots?: readonly string[];
    }
  | {
      readonly kind: "declareProperty";
      readonly documentId: string;
      readonly property: ExternalProperty;
    }
  | {
      readonly kind: "editPropertyDeclaration";
      readonly target: SyntaxNode;
      readonly property: ExternalProperty;
    };
export type PrepareOptions =
  | { readonly mode: "sourceOnly" }
  | { readonly mode: "configured"; readonly configurations: readonly string[] };
export type AcceptancePolicy = "checked" | "draft";
export interface Layout {
  readonly address?: bigint;
  readonly lsb?: number;
  readonly msb?: number;
  readonly dimensions: readonly bigint[];
  readonly size?: bigint;
  readonly stride?: bigint;
  readonly occupiedSize?: bigint;
}
export interface LayoutChange {
  readonly configurationId: string;
  readonly path: string;
  readonly previousPath?: string;
  readonly before?: Layout;
  readonly after?: Layout;
}
export interface EditCandidate {
  readonly base: Project;
  readonly edits: readonly TextEdit[];
  readonly diagnostics: readonly Diagnostic[];
  readonly layoutChanges: readonly LayoutChange[];
  readonly analyses: Readonly<Record<string, Analysis>>;
}
