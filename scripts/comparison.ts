import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import type { Analysis, Instance, RegisterMap, VisibleEnum } from "../src/index.js";

type Row = Readonly<Record<string, string>>;
export type Reference =
  | { readonly accepted: true; readonly records: readonly Row[] }
  | { readonly accepted: false; readonly errors: readonly string[]; readonly crashed?: boolean };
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
    assert(result && typeof result === "object");
    if ("crash" in result)
      return { accepted: false, errors: [String(result.crash)], crashed: true };
    assert("errors" in result);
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
  // Only an array with gaps or a bridge gives its containers another size, which is not a fault.
  const containers = [...report.map.walk()].filter(isContainer);
  const others = new Set(/\+=|bridge/.test(text) ? containers.map(({ path }) => path) : []);
  // An absent component keeps its space, but it is not in the map.
  for (const container of /ispresent/.test(text) ? [] : containers)
    if (container.size !== endOf(container))
      return `${container.path} has the size ${container.size}, and not ${endOf(container)}.`;
  const lines = (rows: readonly Row[]) =>
    new Set(rows.map((row) => JSON.stringify(sorted(withoutPlace(row, others)))));
  const { own, other } = recordsOf(report.map, expected);
  const difference = firstDifference(lines(own), lines(other));
  if (difference) return difference;
  const moved = causesOf(report.map.roots, expected);
  const given = moved.find((cause) => {
    const [, name] = /^stride of (\w+),/.exec(cause) ?? [];
    return name && new RegExp(`\\b${name}\\s*\\[[^;]*\\+=`, "u").test(text);
  });
  if (given) return `The source gives another ${given}.`;
  const warned = report.diagnostics.flatMap(({ message, toolDifference }) => {
    if (toolDifference?.other === undefined) return [];
    const { path, what, own, other } = toolDifference;
    const [here, there] = [own, other].map((value) =>
      typeof value === "bigint" ? `0x${value.toString(16)}` : `[${value.msb}:${value.lsb}]`,
    );
    const name = path.slice(path.lastIndexOf(".") + 1),
      [, later = "0"] = / (\d+) later /.exec(message) ?? [];
    if (
      !message.startsWith(
        `The ${what} of '${name}' is ${here}, but systemrdl-compiler gives ${there}.`,
      )
    )
      return `another message for ${path}`;
    return `${what} of ${name}, then ${later}`;
  });
  return (
    firstDifference(new Set(warned), new Set(moved)) ??
    firstDifference(placesIn(report), placesOf(report.map.roots, expected))
  );
}
const placesIn = ({ toolPlaces }: Extract<Analysis, { status: "valid" }>) =>
  new Set(
    toolPlaces.map((place) => {
      const values = "address" in place ? [place.address, place.stride] : [place.lsb, place.msb];
      return `${place.instance.path} ${values.join(" ")}`;
    }),
  );
/** The places in the reference that differ. In an array with another stride, all elements count. */
function placesOf(roots: readonly Instance[], expected: readonly Row[]) {
  const other = new Map(expected.map((record) => [record.path, record]));
  const places = new Set<string>();
  function visit(node: Instance, isSpread: boolean) {
    const { address, stride, lsb, msb } = other.get(node.path) ?? {};
    if (node.kind === "field" && (String(node.lsb) !== lsb || String(node.msb) !== msb))
      places.add(`${node.path} ${lsb} ${msb}`);
    if (!("address" in node)) return;
    const isOther = node.dimensions.length > 0 && String(node.stride) !== stride;
    if (isSpread || isOther || String(node.address) !== address)
      places.add(`${node.path} ${address} ${stride ?? ""}`);
    for (const child of node.children) visit(child, isSpread || isOther);
  }
  for (const root of roots) visit(root, false);
  return places;
}
/** What is wrong with the result for a design in which a component can be in the space of an array. */
export function gapFault(report: Analysis, reference: Reference, text: string) {
  const warned = report.diagnostics.some(({ code }) => code === "address.tool-dependent");
  // A component that has another address can overlap one that has none in the reference.
  if (report.status !== "valid")
    return reference.accepted && !warned ? "Refused without a warning" : undefined;
  const refused = report.diagnostics.find(({ message }) =>
    message.startsWith("systemrdl-compiler refuses"),
  );
  if (reference.accepted) return refused?.message ?? mapDifference(report, reference.records, text);
  if (!refused) return `Accepted without a warning. Reference: ${reference.errors[0]}`;
}
/** What is wrong with the result for a design with unusual properties, apart from the map. */
export function refusalFault({ diagnostics }: Analysis, reference: Reference) {
  const error = diagnostics.find(({ severity }) => severity === "error"),
    refused = diagnostics.find(({ message }) =>
      /^systemrdl-compiler (?:refuse|reject)s/.test(message),
    );
  if (reference.accepted) return (error ?? refused)?.message;
  if (!error && !refused) return `Accepted without a warning. Reference: ${reference.errors[0]}`;
}
/**
 * What is wrong with the result for a design that repeats a few names. The reference also refuses
 * faults in a component without an instance, so only a design that it accepts tells something.
 */
export function nameFault(report: Analysis, reference: Reference, text: string) {
  if (!reference.accepted) return;
  if (report.status === "valid") return mapDifference(report, reference.records, text);
  return report.diagnostics.find(({ severity }) => severity === "error")?.message ?? report.status;
}
/**
 * What is wrong with the result for rivals. Two of them in one body are an error. Without them each
 * difference needs a diagnostic, and each diagnostic needs a difference.
 */
export function rivalFault(report: Analysis, reference: Reference, exclusive: boolean) {
  const warning = report.diagnostics.find(({ code }) => code === "property.tool-dependent");
  const error = report.diagnostics.find(({ severity }) => severity === "error");
  if (exclusive)
    return report.diagnostics.some((d) => d.code === "property.exclusive" && d.severity === "error")
      ? undefined
      : { kind: "rivals in one body without an error" };
  if (!reference.accepted)
    return error || warning
      ? undefined
      : { kind: "accepted without a diagnostic", detail: reference.errors[0] };
  if (error) return { kind: "false error", detail: error.message };
  if (report.status !== "valid") return { kind: "no result", detail: report.status };
  const lines = (rows: readonly Row[]) => new Set(rows.map((row) => JSON.stringify(sorted(row))));
  const { own, other } = recordsOf(report.map, reference.records);
  const detail = firstDifference(lines(own), lines(other));
  if (detail && !warning) return { kind: "difference without a diagnostic", detail };
  if (!detail && warning) return { kind: "false warning", detail: warning.message };
}
function firstDifference(own: ReadonlySet<string>, other: ReadonlySet<string>) {
  const [here] = [...own].filter((line) => !other.has(line)),
    [there] = [...other].filter((line) => !own.has(line));
  if (here ?? there) return `Here: ${here ?? "nothing"}\nReference: ${there ?? "nothing"}`;
}
const sorted = (row: Row) => Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1));
type Container = Extract<Instance, { kind: "addrmap" | "regfile" }>;
const isContainer = (node: Instance): node is Container =>
  node.kind === "addrmap" || node.kind === "regfile";
/** The end of the last byte in a container, counted from its start. */
function endOf(container: Container) {
  let end = 0n;
  for (const child of container.children) {
    if (!("address" in child)) continue;
    const count = child.dimensions.reduce((a, b) => a * b, 1n);
    const last = child.address - container.address + (count - 1n) * (child.stride ?? 0n);
    if (last + child.size > end) end = last + child.size;
  }
  return end;
}
function withoutPlace(record: Row, others: ReadonlySet<string | undefined>) {
  const kept: Record<string, string> = { ...record };
  for (const key of ["address", "stride", "lsb", "msb", "lsb0", "msb0"]) delete kept[key];
  if (others.has(kept.path)) delete kept.size;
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
const rivals: Partial<Record<Instance["kind"], readonly string[]>> = {
  field: (
    "onread onwrite counter intr sticky stickybit we wel swwe swwel incrsaturate incrthreshold " +
    "incrvalue incrwidth decrvalue decrwidth hwenable hwmask enable mask haltenable haltmask"
  ).split(" "),
  signal: ["sync", "async", "activehigh", "activelow"],
  addrmap: ["bigendian", "littleendian", "msb0", "lsb0", "rsvdset", "rsvdsetX"],
};
/** Other names that give a property its value. */
const synonyms: Readonly<Record<string, readonly string[]>> = {
  onread: ["rclr", "rset"],
  onwrite: ["woclr", "woset"],
  incrsaturate: ["saturate"],
  incrthreshold: ["threshold"],
};
function assignedText(node: Instance, name: string) {
  const property = node.properties[name];
  if (property?.state !== "known") return;
  const { value } = property;
  if (value.kind === "reference") {
    const path = value.path.map((part) => part.name).join(".");
    return value.property ? `${path}->${value.property}` : path;
  }
  if (value.kind === "enum") return value.memberName;
  // Each side has its own builtin width.
  if (value.kind === "integer")
    return property.origin === "builtin" ? undefined : String(value.value);
  return value.kind === "boolean" && value.value ? "true" : undefined;
}
function describeRivals(node: Instance) {
  const record: Record<string, string> = {};
  for (const name of rivals[node.kind] ?? []) {
    const texts = [name, ...(synonyms[name] ?? [])].flatMap((own) => {
      const text = assignedText(node, own);
      if (text === undefined) return [];
      return text === "true" && own !== name && name.startsWith("on") ? own : text;
    });
    // More than one value means that a rival is still there.
    if (texts.length) record[name] = texts.join(" and ");
  }
  if (node.kind === "field" && record.intr) record.intr = node.interruptType ?? "";
  return record;
}
/** The enums that a field can name, as `Mode:off=0,on=1`. */
const enumsText = (enums: readonly VisibleEnum[] = []) =>
  enums
    .map(({ definition: { name, members } }) => {
      const values = members.map((member) => `${member.name}=${member.value}`);
      return `${name}:${values.join(",")}`;
    })
    .join(" ");
/** The rows of a map and of the reference, which has no enums for the place of an assignment. */
function recordsOf(map: RegisterMap, expected: readonly Row[]) {
  const outside = new Set<string>();
  const own = [...map.walk()].map((node) => {
    const row = describe(node);
    if (node.kind !== "field") return row;
    const encode = node.properties.encode;
    if (encode?.state !== "known" || encode.origin !== "dynamic")
      return { ...row, enums: enumsText(map.enumsFor(node)) };
    outside.add(node.path);
    return row;
  });
  const other = expected.map((row) => {
    if (!outside.has(row.path ?? "")) return row;
    const { enums: _, ...kept } = row;
    return kept;
  });
  return { own, other };
}
function describe(node: Instance): Record<string, string> {
  const record: Record<string, string> = { path: node.path, ...describeRivals(node) };
  if ("address" in node) {
    record.address = String(node.address);
    record.size = String(node.size);
    record.explicitAddress = String(node.explicitAddress);
    record.explicitStride = String(node.explicitStride);
    if ("defaultRegWidth" in node) record.defaultRegWidth = String(node.defaultRegWidth);
    if (node.alignment !== undefined) record.alignment = String(node.alignment);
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
