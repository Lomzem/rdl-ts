import { ok, type Result } from "../source/index.js";
import type { RegisterMap, Instance, RegInstance, EnumDefinition } from "../map/index.js";
import { sorted, hex, incomplete, type ExportError } from "./common.js";
export interface MarkdownOptions {
  readonly title?: string;
}
function escape(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replace(/\r\n?|\n/gu, "<br>");
}
function property(n: Instance, name: string) {
  const p = n.properties[name];
  if (p?.state !== "known") return "";
  if (p.value.kind === "enum") return p.value.memberName;
  if (p.value.kind === "string") return escape(p.value.value);
  if (p.value.kind === "reference") return p.value.path.map((s) => s.name).join(".");
  return "";
}
function row(...cells: (string | number | bigint)[]) {
  return "| " + cells.join(" | ") + " |";
}
function register(lines: string[], reg: RegInstance) {
  lines.push(
    "",
    "## " + escape(reg.path) + " (" + hex(reg.address) + ")",
    "",
    row("MSB:LSB", "Field", "SW", "HW", "Reset", "Description"),
    "| ---: | --- | --- | --- | --- | --- |",
  );
  for (const f of reg.children) {
    if (f.kind !== "field") continue;
    const reset = f.reset === undefined ? property(f, "reset") : hex(f.reset);
    lines.push(
      row(
        f.msb + ":" + f.lsb,
        escape(f.name),
        property(f, "sw"),
        property(f, "hw"),
        reset,
        property(f, "desc"),
      ),
    );
  }
}
function enumTable(lines: string[], def: EnumDefinition) {
  lines.push("", "## Enum " + escape(def.name), "", row("Name", "Value"), "| --- | ---: |");
  for (const m of def.members) lines.push(row(escape(m.name), hex(m.value)));
}
export function toMarkdown(
  map: RegisterMap,
  options: MarkdownOptions = {},
): Result<string, ExportError> {
  if (!map.complete) return incomplete();
  const lines = [
    "# " + escape(options.title ?? "Register map"),
    "",
    row("Address", "Instance", "Kind", "Size (bytes)", "Stride", "Description"),
    "| ---: | --- | --- | ---: | ---: | --- |",
  ];
  const items = sorted(map);
  for (const n of items) {
    const dims = n.dimensions.map((x) => "[" + x + "]").join("");
    lines.push(
      row(
        hex(n.address),
        escape(n.path) + dims,
        n.kind,
        n.size,
        n.stride ?? "",
        property(n, "desc"),
      ),
    );
  }
  for (const n of items) if (n.kind === "reg") register(lines, n);
  const seen = new Set<string>();
  for (const n of map.walk()) {
    for (const def of Object.values(n.enums)) {
      const key = JSON.stringify([def.name, def.members.map((m) => [m.name, String(m.value)])]);
      if (!seen.has(key)) enumTable(lines, def);
      seen.add(key);
    }
  }
  return ok(lines.join("\n") + "\n");
}
