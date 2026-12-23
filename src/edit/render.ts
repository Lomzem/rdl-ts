import type { ExternalProperty } from "../elaborate/index.js";
import type { InstanceSpec, ComponentSpec } from "./types.js";
export function literal(value: string | boolean | bigint): string {
  if (typeof value === "bigint") {
    if (value < 0n) return `(${value})`;
    return `0x${value.toString(16)}`;
  }
  if (typeof value === "boolean") return String(value);
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "\\r")}"`;
}
function placement(spec: InstanceSpec | ComponentSpec) {
  const dims = (spec.dimensions ?? []).map((d) => "[" + d + "]").join("");
  const range = spec.range ? "[" + spec.range.msb + ":" + spec.range.lsb + "]" : "";
  return dims + range + (spec.address ? " @ " + spec.address : "");
}
export function render(spec: InstanceSpec | ComponentSpec, indent = ""): string {
  if (spec.kind === "instance") {
    const entries = Object.entries(spec.arguments ?? {}).map(([k, v]) => "." + k + "(" + v + ")");
    const args = entries.length ? " #(" + entries.join(", ") + ")" : "";
    const mode = spec.external ? "external " : "internal ";
    const prefix = spec.external === undefined ? "" : mode;
    const stride = spec.stride ? " += " + spec.stride : "";
    const alignment = spec.alignment ? " %= " + spec.alignment : "";
    return (
      indent +
      prefix +
      spec.type +
      args +
      " " +
      spec.name +
      placement(spec) +
      stride +
      alignment +
      ";"
    );
  }
  const name = spec.name ? " " + spec.name : "";
  const suffix = spec.instance ? " " + spec.instance + placement(spec) : "";
  const inner = indent + "    ";
  return [
    indent + spec.kind + name + " {",
    ...Object.entries(spec.properties ?? {}).map(([k, v]) => inner + k + " = " + v + ";"),
    ...(spec.children ?? []).map((child) => render(child, inner)),
    indent + "}" + suffix + ";",
  ].join("\n");
}
export function attributes(p: ExternalProperty) {
  return {
    type: p.type,
    component: p.components.join(" | "),
    default: p.default,
    constraint: p.constraint,
  };
}
export function declaration(p: ExternalProperty) {
  const body = Object.entries(attributes(p)).flatMap(([name, value]) =>
    value ? [name + " = " + value + ";"] : [],
  );
  return "property " + p.name + " { " + body.join(" ") + " };";
}
