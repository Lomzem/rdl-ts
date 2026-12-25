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
export { ReadingOrder, type Place } from "./reading-order.js";
export interface SourceDocument extends ParsedDocument {
  readonly writable: boolean;
  readonly parsed: ParsedDocument;
}
interface ProjectState {
  readonly input: ProjectInput;
  readonly parsed: ReadonlyMap<string, ParsedDocument>;
}
function analyzeInput(
  { files, configurations, limits, externalProperties }: ProjectInput,
  configurationId: string,
  parsed?: ReadonlyMap<string, ParsedDocument>,
): Result<Analysis, InputError> {
  const configuration = configurations.find((c) => c.id === configurationId);
  if (!configuration)
    return err({ code: "unknown-configuration", message: "Unknown configuration." });
  return ok(elaborate({ files, configuration, limits, externalProperties, parsed }));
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
    const result = analyzeInput(this.#state.input, configurationId, this.#state.parsed);
    if (result.ok) this.#cache.set(configurationId, result.value);
    return result;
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
  const source = single(text, options);
  const input = source.ok ? capture(source.value) : source;
  const result = input.ok ? analyzeInput(input.value, "default") : input;
  if (result.ok) return result.value;
  return deepFreeze({
    status: "failed",
    diagnostics: [{ ...result.error, severity: "error", phase: "semantic" }],
    gaps: [],
  });
}
