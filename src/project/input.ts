import {
  DEFAULT_LIMITS,
  deepFreeze,
  nullRecord,
  err,
  ok,
  type Result,
  type Limits,
} from "../source/index.js";
import type { SourceFile, IncludeBinding } from "../preprocess/index.js";
import type { ExternalProperty, Configuration } from "../elaborate/index.js";
export interface ProjectInput {
  readonly files: readonly SourceFile[];
  readonly configurations: readonly Configuration[];
  readonly limits?: Partial<Limits>;
  readonly externalProperties?: readonly ExternalProperty[];
}
export interface SourceOptions {
  readonly includes?: Readonly<Record<string, string>>;
  readonly macros?: Configuration["macros"];
  readonly parameters?: Configuration["parameters"];
  readonly top?: string;
  readonly limits?: Partial<Limits>;
  readonly externalProperties?: readonly ExternalProperty[];
}
export interface InputError {
  readonly code: "invalid-input" | "unknown-configuration" | "invalid-range";
  readonly message: string;
}
export const invalid = (message: string) => err({ code: "invalid-input", message } as const);
function record(x: unknown) {
  return (
    x !== null &&
    typeof x === "object" &&
    !Array.isArray(x) &&
    (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)
  );
}
function list(x: unknown): boolean {
  return Array.isArray(x);
}
function strings(x: Readonly<Record<string, string>> | undefined) {
  return x === undefined || (record(x) && Object.values(x).every((v) => typeof v === "string"));
}
function copy(x: Readonly<Record<string, string>> | undefined) {
  return Object.assign(nullRecord<string>(), x);
}
function configIssue(c: Configuration, ids: Set<string>) {
  if (!c || typeof c.id !== "string" || !c.id || !list(c.roots) || !c.roots.length)
    return "Expected a configuration with roots.";
  if (c.top !== undefined && (typeof c.top !== "string" || !c.top)) return "Invalid top name.";
  const roots = new Set<string>();
  for (const root of c.roots) {
    if (!ids.has(root) || roots.has(root)) return "Unknown or duplicate root.";
    roots.add(root);
  }
  if (!strings(c.macros) || !strings(c.parameters))
    return "Expected string macro and parameter expressions.";
  if (c.includes !== undefined && !list(c.includes)) return "Expected an array of includes.";
  const seen = new Set<string>();
  for (const b of c.includes ?? []) {
    if (!b || !ids.has(b.from) || !ids.has(b.to) || typeof b.request !== "string" || !b.request)
      return "Invalid include binding.";
    const key = JSON.stringify([b.from, b.request]);
    if (seen.has(key)) return "Duplicate include binding.";
    seen.add(key);
  }
}
function validProperty(p: ExternalProperty) {
  return (
    p &&
    typeof p.name === "string" &&
    p.name &&
    typeof p.type === "string" &&
    p.type &&
    typeof p.origin === "string" &&
    list(p.components) &&
    p.components.length &&
    p.components.every((k) =>
      ["all", "constraint", "reg", "regfile", "field", "addrmap", "signal", "mem"].includes(k),
    ) &&
    (p.default === undefined || typeof p.default === "string") &&
    (p.constraint === undefined || p.constraint === "componentwidth")
  );
}
export function capture(input: ProjectInput): Result<ProjectInput, InputError> {
  if (!input || !list(input.files) || !list(input.configurations) || !input.configurations.length)
    return invalid("Expected files and configurations.");
  const ids = new Set<string>(),
    configs = new Set<string>();
  for (const f of input.files) {
    if (
      !f ||
      !f.id ||
      typeof f.id !== "string" ||
      typeof f.text !== "string" ||
      (f.writable !== undefined && typeof f.writable !== "boolean") ||
      ids.has(f.id)
    )
      return invalid("Invalid or duplicate file.");
    ids.add(f.id);
  }
  for (const c of input.configurations) {
    const issue = configIssue(c, ids);
    if (issue) return invalid(issue);
    if (configs.has(c.id)) return invalid("Duplicate configuration.");
    configs.add(c.id);
  }
  if (input.externalProperties !== undefined && !list(input.externalProperties))
    return invalid("Expected external properties.");
  for (const p of input.externalProperties ?? [])
    if (!validProperty(p)) return invalid("Invalid external property.");
  if (input.limits !== undefined && !record(input.limits)) return invalid("Invalid limits.");
  for (const [key, n] of Object.entries(input.limits ?? {})) {
    if (
      !Object.hasOwn(DEFAULT_LIMITS, key) ||
      !Number.isSafeInteger(n) ||
      n <= 0 ||
      (key === "includeDepth" && n < 15)
    )
      return invalid("Invalid resource limit '" + key + "'.");
  }
  return ok(
    deepFreeze({
      files: input.files.map(({ id, text, writable }) => ({
        id,
        text,
        writable: writable ?? true,
      })),
      configurations: input.configurations.map((c) => ({
        id: c.id,
        top: c.top,
        roots: [...c.roots],
        parameters: copy(c.parameters),
        macros: copy(c.macros),
        includes: (c.includes ?? []).map(({ from, to, request }) => ({ from, to, request })),
      })),
      limits: { ...input.limits },
      externalProperties: (input.externalProperties ?? []).map(
        ({ name, type, components, origin, constraint, default: initial }) => ({
          name,
          type,
          components: [...components],
          origin,
          constraint,
          default: initial,
        }),
      ),
    }),
  );
}
export function single(text: string, options: SourceOptions): Result<ProjectInput, InputError> {
  if (typeof text !== "string" || !record(options) || !strings(options.includes))
    return invalid("Invalid source or options.");
  const root = "main.rdl";
  const files: SourceFile[] = [{ id: root, text }];
  for (const [id, body] of Object.entries(options.includes ?? {})) files.push({ id, text: body });
  const includes: IncludeBinding[] = [];
  const requests = Object.keys(options.includes ?? {});
  for (const file of files) {
    if (file.id !== root && !file.text.includes("`")) continue;
    for (const request of requests) includes.push({ from: file.id, request, to: request });
  }
  const { top, parameters, macros, limits, externalProperties } = options;
  return ok({
    files,
    configurations: [{ id: "default", roots: [root], includes, top, parameters, macros }],
    limits,
    externalProperties,
  });
}
