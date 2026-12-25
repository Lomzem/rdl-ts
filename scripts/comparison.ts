import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import type { Analysis, Instance } from "../src/index.js";

type Row = Readonly<Record<string, string>>;
export type Reference =
  | { readonly accepted: true; readonly records: readonly Row[] }
  | { readonly accepted: false; readonly errors: readonly string[] };
/** The text of a design, or a file with the directories of its includes. */
type Source = string | { readonly path: string; readonly search: readonly string[] };
function listFrom(value: unknown): unknown[] {
  assert(Array.isArray(value));
  return value;
}
function recordsFrom(value: unknown) {
  return listFrom(value).map((row) => {
    assert(row && typeof row === "object" && "path" in row && typeof row.path === "string");
    const record: Record<string, string> = { path: row.path };
    const entries: [string, unknown][] = Object.entries(row);
    for (const [key, value] of entries) {
      assert(typeof value === "string");
      record[key] = value;
    }
    return record;
  });
}

export function runReference(sources: readonly Source[]): Reference[] {
  const python = process.env.RDL_REFERENCE_PYTHON ?? "python3";
  const { error, status, stderr, stdout } = spawnSync(python, ["scripts/reference.py"], {
    encoding: "utf8",
    input: JSON.stringify(sources),
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (error) throw new Error(`Reference compiler failed: ${error.message}`);
  if (status !== 0) throw new Error(`Reference compiler failed: ${stderr}`);
  const results = listFrom(JSON.parse(stdout));
  assert.equal(results.length, sources.length);
  return results.map((result) => {
    if (Array.isArray(result)) return { accepted: true, records: recordsFrom(result) };
    assert(result && typeof result === "object" && "errors" in result);
    return { accepted: false, errors: listFrom(result.errors).map(String) };
  });
}
/**
 * The first difference between a map and the reference that has no warning, or the first warning
 * without a difference.
 */
export function mapDifference(
  report: Extract<Analysis, { status: "valid" }>,
  expected: readonly Row[],
  text: string,
) {
  // Only an array with gaps or a bridge can have another size, which is not a fault.
  const sizes = !/\+=|bridge/.test(text);
  const lines = (rows: readonly Row[]) =>
    new Set(rows.map((row) => JSON.stringify(withoutPlace(row, sizes))));
  const own = lines([...report.map.walk()].map(describe)),
    other = lines(expected);
  const difference = firstDifference(own, other);
  if (difference) return difference;
  const warned = report.diagnostics.flatMap(({ code, message }) => {
    const [, what, child, later = "0"] =
      /^The (\w+) of '(\w+)' .*?gives \S+\.(?: (\d+) later .*)?$/.exec(message) ?? [];
    return code.endsWith(".tool-dependent") ? `${what} of ${child}, then ${later}` : [];
  });
  return firstDifference(new Set(warned), new Set(causesOf(report.map.roots, expected)));
}
function firstDifference(own: ReadonlySet<string>, other: ReadonlySet<string>) {
  const [here] = [...own].filter((line) => !other.has(line)),
    [there] = [...other].filter((line) => !own.has(line));
  if (here ?? there) return `Here: ${here ?? "nothing"}\nReference: ${there ?? "nothing"}`;
}
function withoutPlace(record: Row, size: boolean) {
  const kept: Record<string, string> = { ...record };
  for (const key of ["address", "stride", "lsb", "msb", ...(size ? [] : ["size"])])
    delete kept[key];
  return kept;
}
interface Cause {
  readonly place: string;
  later: number;
}
/**
 * The causes of the places that differ. In one body, components at the same distance from the
 * reference share a cause. All fields of an address map share one, which is its bit order.
 */
function causesOf(roots: readonly Instance[], expected: readonly Row[]) {
  const other = new Map(expected.map((record) => [record.path, record]));
  const causes: Cause[] = [];
  const add = (place: string) => {
    const cause = { place, later: 0 };
    causes.push(cause);
    return cause;
  };
  function visit(children: readonly Instance[], outer: bigint, map: { cause?: Cause }) {
    let shift = { distance: 0n, cause: add("") };
    for (const node of children) {
      const there = other.get(node.path) ?? {};
      if (node.kind === "field" && `${node.lsb} ${node.msb}` !== `${there.lsb} ${there.msb}`) {
        if (map.cause) map.cause.later++;
        else map.cause = add(`position of ${node.name}`);
      }
      if (!("address" in node)) continue;
      const moved = BigInt(there.address ?? 0) - node.address,
        distance = moved - outer;
      if (distance === shift.distance) shift.cause.later++;
      else shift = { distance, cause: add(distance ? `offset of ${node.name}` : "") };
      if (node.dimensions.length && String(node.stride) !== there.stride)
        add(`stride of ${node.name}`);
      visit(node.children, moved, node.kind === "addrmap" ? {} : map);
    }
  }
  visit(roots, 0n, {});
  return causes.flatMap(({ place, later }) => (place ? `${place}, then ${later}` : []));
}
function describe(node: Instance) {
  const record: Record<string, string> = { path: node.path };
  if ("address" in node) {
    record.address = String(node.address);
    record.size = String(node.size);
    if (node.dimensions.length) {
      record.dimensions = node.dimensions.join(",");
      record.stride = String(node.stride);
    }
  }
  if (node.kind === "reg") {
    record.virtual = String(node.virtual);
    if (node.aliasTarget) record.aliasTarget = node.aliasTarget;
  }
  if (node.kind === "field") {
    const encoding = node.properties.encode;
    if (encoding?.state === "known" && encoding.value.kind === "enumType")
      record.encode = encoding.value.members.map((m) => m.name + "=" + m.value).join(",");
    for (const prop of ["sw", "hw"]) {
      const access = node.properties[prop];
      if (access?.state === "known" && access.value.kind === "enum")
        record[prop] = access.value.memberName;
    }
    const signal = node.properties.resetsignal;
    if (signal?.state === "known" && signal.value.kind === "reference")
      record.resetsignal = signal.value.path.map(({ name }) => name).join(".");
    record.lsb = String(node.lsb);
    record.msb = String(node.msb);
  }
  if (node.properties.flag_p?.state === "unset") record.flag_p = "unset";
  const udp = node.properties.p;
  if (udp?.state === "known" && udp.value.kind === "enum") record.p = udp.value.memberName;
  for (const prop of ["reset", "owner", "count", "desc"]) {
    const p = node.properties[prop];
    if (p?.state === "known" && (p.value.kind === "integer" || p.value.kind === "string"))
      record[prop] = String(p.value.value);
    // The reference removes the indentation of a description.
    if (prop === "desc" && record.desc) record.desc = record.desc.trim().split(/\s+/u).join(" ");
    if (p?.state === "known" && p.value.kind === "array")
      record[prop] = JSON.stringify(p.value.elements.map((e) => e.kind === "string" && e.value));
  }
  return record;
}
