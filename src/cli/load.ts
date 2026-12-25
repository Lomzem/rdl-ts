import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { adoptMap, type Instance, type RegisterMap } from "../map/index.js";
import { open } from "../project/index.js";
import type { IncludeBinding, SourceFile } from "../preprocess/index.js";
import { elaborate, type Configuration } from "../elaborate/index.js";
import { err, ok, type CoverageGap, type Result } from "../source/index.js";

const main = "main";
interface Sources {
  readonly files: readonly SourceFile[];
  readonly configuration: Configuration;
}
/** A quoted include in a comment also counts. It costs a read and has no effect on the map. */
function collect(path: string, text: string, follow: boolean): Sources {
  const files = new Map([[main, text]]);
  const includes: IncludeBinding[] = [];
  const pending = follow ? [{ id: main, folder: dirname(path), text }] : [];
  for (const { id, folder, text: source } of pending)
    for (const request of new Set([...source.matchAll(/`include\s+"([^"\n]+)"/gu)].map(quoted))) {
      const target = resolve(folder, request);
      if (!existsSync(target) || !statSync(target).isFile()) continue;
      includes.push({ from: id, request, to: target });
      if (files.has(target)) continue;
      const included = readFileSync(target, "utf8");
      files.set(target, included);
      pending.push({ id: target, folder: dirname(target), text: included });
    }
  return {
    files: [...files].map(([id, body]) => ({ id, text: body })),
    configuration: { id: main, roots: [main], includes },
  };
}
const definesMap = ({ files }: Sources) => files.some(({ text }) => /\baddrmap\b/u.test(text));
const quoted = (match: RegExpMatchArray) => match[1] ?? "";

const openSources = ({ files, configuration }: Sources) =>
  open({ files, configurations: [configuration] });
function problem(sources: Sources, { code, message, range }: CoverageGap) {
  const project = openSources(sources);
  const location = range && project.ok ? project.value.locate(range) : undefined;
  const line = location?.ok ? `line ${location.value.start.line + 1}: ` : "";
  const file = range && range.documentId !== main ? `${range.documentId} ` : "";
  const text = code === "missing-include" ? message.replace(/^.* for /u, "cannot read ") : message;
  return (file + line + text).replaceAll(/\s+/gu, " ").replace(/\.$/u, "");
}
function analyze(sources: Sources): Result<RegisterMap, string> {
  const { analysis } = elaborate(sources);
  if (analysis.status === "valid") return ok(analysis.map);
  const found =
    analysis.diagnostics.find(({ severity }) => severity === "error") ?? analysis.gaps[0];
  if (found?.code === "missing-include") return err(problem(sources, found));
  if (found?.code === "top.missing" || !definesMap(sources))
    return err("it has no address map, so it needs the file that includes it");
  return err(found ? problem(sources, found) : "the register map is not complete");
}
/** The names of the address maps that the files define outside any other component. */
function definedMaps(sources: Sources) {
  const words = sources.files.flatMap(({ text }) => text.match(/\baddrmap\b/gu) ?? []);
  if (words.length < 2) return [];
  const project = openSources(sources);
  if (!project.ok) return [];
  return project.value.documents.flatMap(({ nodes }) =>
    nodes.flatMap((node) =>
      node.kind === "component" && node.componentKind === "addrmap" && node.name ? [node.name] : [],
    ),
  );
}
function addTypes(instance: Instance, types: Set<string>) {
  if (instance.kind !== "addrmap") return;
  types.add(instance.typeName ?? instance.name);
  for (const child of instance.children) addTypes(child, types);
}
/**
 * The complete map of a file, or the reason why there is none. An analysis covers one address map
 * that no other one contains. A file can define more of them, so each of these gets an analysis too.
 * Without that, a change in them would stay hidden.
 */
export function loadMap(
  path: string,
  text: string,
  includes: boolean,
): Result<RegisterMap, string> {
  const sources = collect(path, text, includes);
  const first = analyze(sources);
  if (!first.ok) return first;
  const roots = [...first.value.roots];
  const known = new Set<string>();
  for (const root of roots) addTypes(root, known);
  // A map can only contain maps before it. So the last one comes first, and the others are known then.
  for (const top of definedMaps(sources).reverse()) {
    if (known.has(top)) continue;
    const map = analyze({ ...sources, configuration: { ...sources.configuration, top } });
    if (!map.ok) return map;
    roots.push(...map.value.roots);
    for (const root of map.value.roots) addTypes(root, known);
  }
  return ok(adoptMap({ complete: true, roots: Object.freeze(roots) }));
}
