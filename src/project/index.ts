import {
  createLineIndex,
  deepFreeze,
  locateRange,
  ok,
  err,
  type LineIndex,
  type SourceRange,
  type Result,
  type SourceLocation,
} from "../source/index.js";
import { parseDocument, type ParsedDocument } from "../syntax/index.js";
import type { SourceFile } from "../preprocess/index.js";
import type { Analysis } from "../map/index.js";
import { elaborate, type Configuration } from "../elaborate/index.js";
import {
  capture,
  single,
  type ProjectInput,
  type InputError,
  type SourceOptions,
} from "./input.js";
export type { ProjectInput, InputError, SourceOptions } from "./input.js";
export type { Project };
export interface SourceDocument extends ParsedDocument {
  readonly writable: boolean;
  readonly parsed: ParsedDocument;
}
interface ProjectState {
  readonly input: ProjectInput;
  readonly parsed: ReadonlyMap<string, ParsedDocument>;
}
const states = new WeakMap<Project, ProjectState>();
export function readProjectState(project: Project) {
  return states.get(project);
}
class Project {
  readonly documents: readonly SourceDocument[];
  readonly configurations: readonly Configuration[];
  readonly #lines = new Map<string, LineIndex>();
  readonly #cache = new Map<string, Analysis>();
  readonly #state: ProjectState;
  private constructor(input: ProjectInput, previous?: ProjectState) {
    this.configurations = input.configurations;
    const parsed = new Map<string, ParsedDocument>();
    const reuse = previous?.input.limits?.syntaxDepth === input.limits?.syntaxDepth;
    this.documents = Object.freeze(
      input.files.map((file) => {
        const old = reuse ? previous?.parsed.get(file.id) : undefined;
        const doc = old?.text === file.text ? old : parseDocument(file.text, file.id, input.limits);
        parsed.set(file.id, doc);
        this.#lines.set(file.id, createLineIndex(file.text));
        return Object.freeze({ ...doc, parsed: doc, writable: file.writable ?? true });
      }),
    );
    this.#state = Object.freeze({ input, parsed });
    states.set(this, this.#state);
    Object.freeze(this);
  }
  static open(input: ProjectInput, previous?: ProjectState): Result<Project, InputError> {
    const captured = capture(input);
    return captured.ok ? ok(new Project(captured.value, previous)) : captured;
  }
  analyze(configurationId: string): Result<Analysis, InputError> {
    const cached = this.#cache.get(configurationId);
    if (cached) return ok(cached);
    const configuration = this.configurations.find((c) => c.id === configurationId);
    if (!configuration)
      return err({ code: "unknown-configuration", message: "Unknown configuration." });
    const { files, limits, externalProperties } = this.#state.input;
    const result = elaborate({
      files,
      configuration,
      limits,
      externalProperties,
      parsed: this.#state.parsed,
    });
    this.#cache.set(configurationId, result);
    return ok(result);
  }
  locate(range: SourceRange): Result<SourceLocation, InputError> {
    const lines = range && this.#lines.get(range.documentId);
    const location = lines && locateRange(lines, range.documentId, range);
    return location
      ? ok(deepFreeze(location))
      : err({ code: "invalid-range", message: "Expected a range within a supplied document." });
  }
  serialize(): readonly SourceFile[] {
    return this.#state.input.files;
  }
}
export function openWithCache(input: ProjectInput, previous?: ProjectState) {
  return Project.open(input, previous);
}
export function open(input: ProjectInput) {
  return Project.open(input);
}
export function openSource(text: string, options: SourceOptions = {}): Result<Project, InputError> {
  const input = single(text, options);
  return input.ok ? open(input.value) : input;
}
export function compile(text: string, options: SourceOptions = {}): Analysis {
  const project = openSource(text, options);
  const result = project.ok ? project.value.analyze("default") : project;
  if (result.ok) return result.value;
  return deepFreeze({
    status: "failed",
    diagnostics: [{ ...result.error, severity: "error", phase: "semantic" }],
    gaps: [],
  });
}
