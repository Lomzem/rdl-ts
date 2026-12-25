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
import {
  alarm,
  count,
  isBreaking,
  layOut,
  paint,
  plural,
  type Group,
  type Part,
  type Row,
} from "./layout.js";

interface ReportOptions {
  readonly width: number;
  readonly full: boolean;
}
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
const inferredSign = (inferred: boolean) => (inferred ? " ≈" : "");
/** The class `unknown` is only for incomplete maps, and this command compares no such map. */
const severity: readonly Impact[] = [
  "breaking",
  "behaviour",
  "renamed",
  "additive",
  "documentation",
];
/** Items with the same impact stay in their order. */
const bySeverity = <T extends { readonly impact: Impact }>(items: readonly T[]) =>
  [...items].sort((a, b) => severity.indexOf(a.impact) - severity.indexOf(b.impact));
const longest = 80;
/** The text diff shows a long value, unless it is the reason for a breaking change. */
function shortText(difference: Difference, full: boolean) {
  const text = differenceText(difference);
  if (full || isBreaking(difference) || text.length <= longest) return text;
  return `${text.slice(0, text.indexOf(" "))} changed`;
}
const partOf = (difference: Difference, full: boolean): Part => ({
  text: shortText(difference, full),
  breaking: isBreaking(difference),
});
/** The own changes of a component with the same impact are one group, so that fields can be between them. */
function ownGroups(differences: readonly Difference[], full: boolean): Group[] {
  const impacts = new Set(bySeverity(differences).map((difference) => difference.impact));
  return Array.from(impacts, (impact) => {
    const same = differences.filter((difference) => difference.impact === impact);
    return { isField: false, impact, parts: same.map((difference) => partOf(difference, full)) };
  });
}
function fieldGroup(change: FieldChange, full: boolean): Group {
  const { impact } = change;
  if (change.status !== "changed") {
    const field = change.after ?? change.before;
    const text = `${change.after ? "+" : "-"}${field.name}${bits(field)}`;
    return { isField: true, impact, parts: [{ text, breaking: isBreaking(change) }] };
  }
  const name = `${change.after.name}${inferredSign(change.inferred)}: `;
  const parts = bySeverity(change.differences).map((difference, i) => {
    const part = partOf(difference, full);
    return i ? part : { ...part, text: name + part.text };
  });
  return { isField: true, impact, parts };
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
  const part = { text: `${moved} moved by ${distance}`, breaking: isBreaking({ impact }) };
  return {
    mark: "~",
    impact,
    subject: `${first} … ${end}${inferredSign(inferred)}`,
    groups: [{ isField: false, impact, parts: [part] }],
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
  const texts = !isRegister(instance) && inside ? [place, plural(inside, "register")] : [place];
  const parts = texts.map((text): Part => ({ text, breaking: false }));
  const subject = instance.path + array(instance.dimensions);
  return { mark, impact, subject, groups: [{ isField: false, impact, parts }] };
}
function rowOf(change: ComponentChange, inside: number, full: boolean): Row {
  if (change.status === "shifted") return shiftRow(change);
  if (change.status !== "changed")
    return change.after
      ? loneRow(change.after, "+", change.impact, inside)
      : loneRow(change.before, "-", change.impact, inside);
  const fields = change.fields.map((field) => fieldGroup(field, full));
  return {
    mark: "~",
    impact: change.impact,
    subject: change.after.path + inferredSign(change.inferred),
    groups: bySeverity([...ownGroups(change.differences, full), ...fields]),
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
function totals({ counts }: MapComparison) {
  const total = severity.reduce((sum, impact) => sum + counts[impact], 0);
  const parts = severity.flatMap((impact) => {
    if (!counts[impact]) return [];
    const text = `${count(counts[impact])} ${impact}`;
    return [impact === "breaking" ? paint("breaking", text) : text];
  });
  return [`${plural(total, "component")} changed`, ...parts].join("; ");
}
const shownRows = 40;
export function reportOf(comparison: MapComparison, { width, full }: ReportOptions): string {
  if (!comparison.changes.length) return "no register changes\n";
  const rows = bySeverity(topLevel(comparison.changes, full));
  const shown = full ? rows : rows.slice(0, shownRows);
  const lines = layOut(shown, { width, full });
  const hidden = rows.slice(shown.length);
  if (hidden.length) lines.push(`    … ${plural(hidden.length, "more row")}${alarm(hidden)}`);
  return [...lines, totals(comparison), ""].join("\n");
}
