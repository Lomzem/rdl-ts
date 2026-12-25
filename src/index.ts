export { ok, err, isOk, isErr, DEFAULT_LIMITS } from "./source/index.js";
export type {
  Result,
  SourceRange,
  SourcePosition,
  SourceLocation,
  SourceProvenance,
  ExpansionOrigin,
  Diagnostic,
  DiagnosticSeverity,
  CoverageGap,
  ComponentKind,
  Limits,
} from "./source/index.js";
export type { SourceFile, IncludeBinding } from "./preprocess/index.js";
export { walkSyntax, parseDocument, parseExpression, tokenizeExpression } from "./syntax/index.js";
export type * from "./syntax/index.js";
export { evaluateExpression } from "./values/index.js";
export type { ExpressionContext, ExpressionError, Evaluation } from "./values/index.js";
export { createMap } from "./map/index.js";
export type * from "./map/index.js";
export type { Configuration, ExternalProperty } from "./elaborate/index.js";
export { open, openSource, compile } from "./project/index.js";
export type {
  Project,
  ProjectInput,
  InputError,
  SourceOptions,
  SourceDocument,
} from "./project/index.js";
export { prepare, apply, literal } from "./edit/index.js";
export type * from "./edit/index.js";
export { toJson, toCHeader, toMarkdown } from "./export/index.js";
export type * from "./export/index.js";
export { compareMaps } from "./compare/index.js";
export type * from "./compare/index.js";
