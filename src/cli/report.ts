import type { PropertyValue, RdlValue } from "../map/index.js";
import type {
  AddressShift,
  BitRange,
  ComponentChange,
  ComponentInstance,
  Difference,
  FieldChange,
  Impact,
  MapComparison,
} from "../compare/index.js";
import { layOut, paint, type Part, type Row } from "./layout.js";

export interface ReportOptions {
  readonly width: number;
  readonly full: boolean;
}
/** The number formats of the platform take 25 ms to load. */
const count = (value: number) => String(value).replaceAll(/\B(?=(?:\d{3})+$)/gu, ",");
const plural = (value: number, noun: string) => `${count(value)} ${noun}${value === 1 ? "" : "s"}`;
const hex = (value: bigint) => `0x${value.toString(16)}`;
const bits = ({ lsb, msb }: BitRange) => (lsb === msb ? `[${lsb}]` : `[${msb}:${lsb}]`);
const array = (dimensions: readonly bigint[]) => dimensions.map((size) => `[${size}]`).join("");

function valueText(value: RdlValue): string {
  switch (value.kind) {
    case "boolean":
      return String(value.value);
    case "integer":
      return hex(value.value);
    case "string":
      return JSON.stringify(value.value);
    case "enum":
      return value.memberName;
    case "enumType":
      return value.name;
    case "array":
      return `[${value.elements.map(valueText).join(", ")}]`;
    case "struct":
      return `{${Object.entries(value.fields)
        .map(([name, field]) => `${name}: ${valueText(field)}`)
        .join(", ")}}`;
    case "reference": {
      const path = value.path.map(({ name, indices }) => name + array(indices ?? [])).join(".");
      return value.property ? `${path}->${value.property}` : path;
    }
  }
}
function propertyText(property: PropertyValue | undefined) {
  return property?.state === "known" ? valueText(property.value) : "none";
}
const changed = (label: string, before: string, after: string) => `${label} ${before} → ${after}`;
function memberText({ before, after }: Extract<Difference, { kind: "enumMember" }>) {
  const text = (member: typeof before) => (member ? `${member.name}=${hex(member.value)}` : "");
  if (!before) return `enum +${text(after)}`;
  return after ? changed("enum", text(before), text(after)) : `enum -${text(before)}`;
}
/** Bits and widths are decimal, because each data sheet and each source has them so. */
function differenceText(difference: Difference): string {
  switch (difference.kind) {
    case "property":
      return changed(
        difference.name === "name" ? "title" : difference.name,
        propertyText(difference.before),
        propertyText(difference.after),
      );
    case "folder":
      return changed("folder", propertyText(difference.before), propertyText(difference.after));
    case "bits":
    case "resized":
      return changed("bits", bits(difference.before), bits(difference.after));
    case "enumMember":
      return memberText(difference);
    case "dimensions":
      return changed("elements", array(difference.before) || "1", array(difference.after) || "1");
    case "address":
      return changed("address", hex(difference.before), hex(difference.after));
    case "stride":
      return changed("stride", hex(difference.before ?? 0n), hex(difference.after ?? 0n));
    case "regWidth":
    case "signalWidth":
      return changed("width", String(difference.before), String(difference.after));
    case "accessWidth":
      return changed("access width", String(difference.before), String(difference.after));
    case "memWidth":
      return changed("entry width", String(difference.before), String(difference.after));
    case "memEntries":
      return changed("entries", String(difference.before), String(difference.after));
    case "aliasTarget":
    case "interruptType":
    case "name":
    case "parent":
    case "external":
    case "virtual":
      return changed(
        labels[difference.kind],
        String(difference.before ?? "none"),
        String(difference.after ?? "none"),
      );
  }
}
const labels = {
  aliasTarget: "alias",
  interruptType: "interrupt",
  name: "name",
  parent: "container",
  external: "external",
  virtual: "virtual",
};
const isBreaking = ({ impact }: { readonly impact: Impact }) => impact === "breaking";
const inferredSign = (inferred: boolean) => (inferred ? " ≈" : "");
const breakingFirst = <T>(items: readonly T[], test: (item: T) => boolean) => [
  ...items.filter(test),
  ...items.filter((item) => !test(item)),
];
const longest = 80;
/** The text diff shows a long value, unless it is the reason for a breaking change. */
function shortText(difference: Difference, full: boolean) {
  const text = differenceText(difference);
  if (full || isBreaking(difference) || text.length <= longest) return text;
  return `${text.slice(0, text.indexOf(" "))} changed`;
}
function partsOf(differences: readonly Difference[], full: boolean, prefix = ""): Part[] {
  return breakingFirst(differences, isBreaking).map((difference, i) => ({
    text: (i ? "" : prefix) + shortText(difference, full),
    breaking: isBreaking(difference),
  }));
}
function fieldParts(change: FieldChange, full: boolean): Part[] {
  if (change.status === "changed")
    return partsOf(
      change.differences,
      full,
      `${change.after.name}${inferredSign(change.inferred)}: `,
    );
  const field = change.after ?? change.before;
  const mark = change.after ? "+" : "-";
  return [{ text: `${mark}${field.name}${bits(field)}`, breaking: isBreaking(change) }];
}
const isRegister = ({ kind }: ComponentInstance) => kind === "reg";
function memberCount(instances: readonly ComponentInstance[]) {
  const registers = instances.filter(isRegister).length;
  return registers ? plural(registers, "register") : plural(instances.length, "component");
}
function shiftRow({ members, delta, impact }: AddressShift): Row {
  const [first = "", last = ""] = [members[0]?.after.path, members.at(-1)?.after.path];
  const parent = first.slice(0, first.lastIndexOf(".") + 1);
  const end = last.startsWith(parent) ? last.slice(parent.length) : last;
  const inferred = members.some((pair) => pair.inferred);
  const distance = delta < 0n ? `-${hex(-delta)}` : `+${hex(delta)}`;
  const moved = memberCount(members.map(({ after }) => after));
  return {
    mark: "~",
    breaking: isBreaking({ impact }),
    subject: `${first} … ${end}${inferredSign(inferred)}`,
    groups: [[{ text: `${moved} moved by ${distance}`, breaking: isBreaking({ impact }) }]],
  };
}
/** The lone component that holds others is one row, with the number of registers inside it. */
function loneRow(
  instance: ComponentInstance,
  mark: "+" | "-",
  impact: Impact,
  inside: number,
): Row {
  const place = "address" in instance ? `at ${hex(instance.address)}` : instance.kind;
  const parts = [{ text: place, breaking: false }];
  if (!isRegister(instance) && inside)
    parts.push({ text: plural(inside, "register"), breaking: false });
  const subject = instance.path + array(instance.dimensions);
  return { mark, breaking: isBreaking({ impact }), subject, groups: [parts] };
}
const hasBreakingPart = (parts: readonly Part[]) => parts.some((part) => part.breaking);
function rowOf(change: ComponentChange, inside: number, full: boolean): Row {
  if (change.status === "shifted") return shiftRow(change);
  if (change.status !== "changed")
    return change.after
      ? loneRow(change.after, "+", change.impact, inside)
      : loneRow(change.before, "-", change.impact, inside);
  const own = partsOf(change.differences, full);
  const fields = change.fields.map((field) => fieldParts(field, full));
  return {
    mark: "~",
    breaking: isBreaking(change),
    subject: change.after.path + inferredSign(change.inferred),
    groups: [...(own.length ? [own] : []), ...breakingFirst(fields, hasBreakingPart)],
  };
}
/** Groups each added or removed component under the outermost container that shares its status. */
function topLevel(changes: readonly ComponentChange[], full: boolean) {
  const holders = new Map<string, string>();
  const inside = new Map<string, number>();
  const result: ComponentChange[] = [];
  const key = (status: string, path: string) => `${status} ${path}`;
  const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf(".")));
  const lone = changes.flatMap((change) =>
    change.status === "added" || change.status === "removed" ? [change] : [],
  );
  for (const { status, after, before } of lone) {
    const { path } = after ?? before;
    holders.set(key(status, path), path);
  }
  for (const change of changes) {
    if (change.status !== "added" && change.status !== "removed") {
      result.push(change);
      continue;
    }
    const instance = change.after ?? change.before;
    let top = instance.path;
    while (holders.has(key(change.status, parent(top)))) top = parent(top);
    if (top === instance.path) result.push(change);
    else if (isRegister(instance)) {
      const holder = key(change.status, top);
      inside.set(holder, (inside.get(holder) ?? 0) + 1);
    }
  }
  return result.map((change) => {
    const path = change.status === "shifted" ? "" : (change.after ?? change.before).path;
    return rowOf(change, inside.get(key(change.status, path)) ?? 0, full);
  });
}
const classes: readonly Impact[] = [
  "breaking",
  "unknown",
  "behaviour",
  "renamed",
  "additive",
  "documentation",
];
function totals({ counts }: MapComparison) {
  const total = classes.reduce((sum, impact) => sum + counts[impact], 0);
  const parts = classes.flatMap((impact) => {
    if (!counts[impact]) return [];
    const text = `${count(counts[impact])} ${impact}`;
    return [impact === "breaking" ? paint("breaking", text) : text];
  });
  return [`${plural(total, "component")} changed`, ...parts].join("; ");
}
const shownRows = 40;
export function reportOf(comparison: MapComparison, { width, full }: ReportOptions): string {
  if (!comparison.changes.length) return "no register changes\n";
  const rows = breakingFirst(topLevel(comparison.changes, full), (row) => row.breaking);
  const shown = full ? rows : rows.slice(0, shownRows);
  const lines = layOut(shown, { width, full });
  const hidden = rows.length - shown.length;
  const breaking = rows.slice(shown.length).filter((row) => row.breaking).length;
  const alarm = breaking ? `, ${paint("breaking", `${count(breaking)} breaking`)}` : "";
  if (hidden) lines.push(`    … ${count(hidden)} more rows${alarm}`);
  return [...lines, totals(comparison), ""].join("\n");
}
