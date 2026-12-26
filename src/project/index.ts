import {
  deepFreeze,
  ok,
  err,
  type SourceRange,
  type Result,
  type SourceLocation,
} from "../source/index.js";
import type { SourceFile } from "../preprocess/index.js";
import type { Analysis } from "../map/index.js";
import { elaborate, type Compilation, type Configuration } from "../elaborate/index.js";
import {
  capture,
  invalid,
  single,
  type ProjectInput,
  type InputError,
  type SourceOptions,
} from "./input.js";
import { documentOf, Source, type SourceDocument } from "./documents.js";
export type { ProjectInput, InputError, SourceOptions } from "./input.js";
export type { SourceDocument } from "./documents.js";
export type { Project };
export { ReadingOrder, type Place } from "./reading-order.js";

function analyzeInput(
  { files, configurations, limits, externalProperties }: ProjectInput,
  configurationId: string,
  previous?: Compilation,
): Result<Compilation, InputError> {
  const configuration = configurations.find((c) => c.id === configurationId);
  if (!configuration)
    return err({ code: "unknown-configuration", message: "Unknown configuration." });
  return ok(elaborate({ files, configuration, limits, externalProperties }, previous));
}
class Project {
  readonly documents: readonly SourceDocument[];
  readonly configurations: readonly Configuration[];
  readonly #input: ProjectInput;
  readonly #sources: ReadonlyMap<string, Source>;
  readonly #analyses = new Map<string, Analysis>();
  /** For each configuration the latest compilation, which can be of an earlier project. */
  readonly #compilations = new Map<string, Compilation>();
  private constructor(input: ProjectInput, previous?: Project) {
    this.configurations = input.configurations;
    this.#input = input;
    for (const { id } of input.configurations) {
      const compilation = previous ? previous.#compilations.get(id) : undefined;
      if (compilation) this.#compilations.set(id, compilation);
    }
    const sources = new Map<string, Source>();
    this.documents = Object.freeze(
      input.files.map((file) => {
        const old = previous ? previous.#sources.get(file.id) : undefined;
        const source = old?.isFor(file, input.limits)
          ? old
          : new Source(file.id, file.text, input.limits, old);
        sources.set(file.id, source);
        return documentOf(source, file.writable ?? true);
      }),
    );
    this.#sources = sources;
    Object.freeze(this);
  }
  static open(input: ProjectInput, options: OpenOptions): Result<Project, InputError> {
    const previous = options?.previous ?? undefined;
    if (previous !== undefined && !Project.inputOf(previous))
      return invalid("Expected a project created by open.");
    const captured = capture(input);
    return captured.ok ? ok(new Project(captured.value, previous)) : captured;
  }
  /** Returns undefined for any other object. */
  static inputOf(project: Project): ProjectInput | undefined {
    const known = project !== null && typeof project === "object" && #input in project;
    return known ? project.#input : undefined;
  }
  analyze(configurationId: string): Result<Analysis, InputError> {
    const cached = this.#analyses.get(configurationId);
    if (cached) return ok(cached);
    const previous = this.#compilations.get(configurationId);
    const result = analyzeInput(this.#input, configurationId, previous);
    if (!result.ok) return result;
    const { analysis } = result.value;
    this.#analyses.set(configurationId, analysis);
    this.#compilations.set(configurationId, result.value);
    return ok(analysis);
  }
  locate(range: SourceRange): Result<SourceLocation, InputError> {
    const location = range && this.#sources.get(range.documentId)?.locate(range);
    return location
      ? ok(deepFreeze(location))
      : err({ code: "invalid-range", message: "Expected a range within a supplied document." });
  }
  serialize(): readonly SourceFile[] {
    return this.#input.files;
  }
}
export const inputOf = (project: Project) => Project.inputOf(project);
export interface OpenOptions {
  /** Analyses reuse the parts of the analyses of this project that did not change. */
  readonly previous?: Project | null;
}
export function open(input: ProjectInput, options: OpenOptions = {}) {
  return Project.open(input, options);
}
export function openSource(
  text: string,
  options: SourceOptions & OpenOptions = {},
): Result<Project, InputError> {
  const input = single(text, options);
  return input.ok ? open(input.value, options) : input;
}
export function compile(text: string, options: SourceOptions = {}): Analysis {
  const source = single(text, options);
  const input = source.ok ? capture(source.value) : source;
  const result = input.ok ? analyzeInput(input.value, "default") : input;
  if (result.ok) return result.value.analysis;
  return deepFreeze({
    status: "failed",
    diagnostics: [{ ...result.error, severity: "error", phase: "semantic" }],
    gaps: [],
    enums: [],
  });
}
