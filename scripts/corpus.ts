import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { open } from "../src/index.js";
import { mapDifference, runReference, type Reference } from "./comparison.js";

const [, , ...directories] = process.argv;
if (!directories.length) throw new Error("Usage: bun run test:corpus <directory>...");

interface Design {
  readonly root: string;
  readonly files: { readonly id: string; readonly text: string }[];
  readonly includes: { readonly from: string; readonly request: string; readonly to: string }[];
}
/** Finds the file of an include as a build would: next to its source, or else in the nearest directory. */
function findInclude(from: string, request: string, byName: ReadonlyMap<string, string[]>) {
  const near = resolve(dirname(from), request);
  const named = byName.get(basename(request)) ?? [];
  if (named.includes(near)) return near;
  const shared = (path: string) => {
    let i = 0;
    while (path[i] !== undefined && path[i] === from[i]) i++;
    return i;
  };
  return named
    .filter((path) => path.endsWith(sep + request))
    .sort((a, b) => shared(b) - shared(a))[0];
}
function readDesign(root: string, byName: ReadonlyMap<string, string[]>): Design {
  const files = new Map<string, string>();
  const includes: Design["includes"] = [];
  const queue = [root];
  for (const from of queue) {
    if (files.has(from)) continue;
    const text = readFileSync(from, "utf8");
    files.set(from, text);
    for (const [, request = ""] of text.matchAll(/`include\s+["<]([^">]+)[">]/g)) {
      const to = findInclude(from, request, byName);
      if (!to || includes.some((other) => other.from === from && other.request === request))
        continue;
      includes.push({ from, request, to });
      queue.push(to);
    }
  }
  return { root, files: [...files].map(([id, text]) => ({ id, text })), includes };
}
/** Every design under a directory that has an address map. Leaves out copies of the same text. */
function* designs() {
  const seen = new Set<string>();
  for (const directory of directories.map((path) => resolve(path))) {
    const all = readdirSync(directory, { recursive: true, encoding: "utf8" })
      .map((path) => join(directory, path))
      .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile())
      .sort();
    const byName = new Map<string, string[]>();
    for (const path of all)
      byName.set(basename(path), [...(byName.get(basename(path)) ?? []), path]);
    for (const root of all.filter((path) => path.endsWith(".rdl"))) {
      const design = readDesign(root, byName);
      const text = design.files.map((file) => file.text).join("\0");
      if (seen.has(text) || !/\baddrmap\b/.test(text)) continue;
      seen.add(text);
      yield design;
    }
  }
}
function analyze({ root, files, includes }: Design) {
  const project = open({ files, configurations: [{ id: "corpus", roots: [root], includes }] });
  if (!project.ok) throw new Error(`${root}: ${project.error.message}`);
  const report = project.value.analyze("corpus");
  if (!report.ok) throw new Error(`${root}: ${report.error.message}`);
  return report.value;
}
const all = [...designs()];
const references = runReference(
  all.map(({ root, includes }) => ({
    path: root,
    search: [
      ...new Set(
        includes.map(({ request, to }) =>
          to.endsWith(sep + request) ? to.slice(0, -request.length) : dirname(to),
        ),
      ),
    ],
  })),
);
const groups = new Map<string, string[]>();
for (const [i, design] of all.entries()) {
  const reference = references[i];
  if (!reference) continue;
  const { result, detail } = compareDesign(design, reference);
  const group = `${result}, and the reference ${reference.accepted ? "accepts" : "rejects"} it`;
  groups.set(group, [...(groups.get(group) ?? []), `  ${design.root}\n    ${detail}`]);
}
console.log(`${all.length} designs`);
for (const [group, { length }] of groups) console.log(`${String(length).padStart(5)} ${group}`);
for (const [group, members] of groups)
  if (group !== "complete, and the reference accepts it")
    console.log(`\n${group}:\n${members.join("\n")}`);

function compareDesign(design: Design, reference: Reference) {
  const report = analyze(design);
  if (report.status !== "valid") {
    const first = report.diagnostics.find(({ severity }) => severity === "error");
    const detail = first ? `${first.code}: ${first.message}` : report.gaps[0]?.message;
    return { result: report.status, detail };
  }
  if (!reference.accepted) return { result: "complete", detail: reference.errors[0] };
  const text = design.files.map((file) => file.text).join("\n");
  const detail = mapDifference(report, reference.records, text);
  return { result: detail ? "complete with another map" : "complete", detail };
}
