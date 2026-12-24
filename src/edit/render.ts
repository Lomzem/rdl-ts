import type { ExternalProperty } from "../elaborate/index.js";
import type { InstanceSpec, ComponentSpec } from "./types.js";
type Scalar = string | boolean | bigint;
export function literal(value: Scalar | readonly Scalar[]): string {
  if (typeof value === "object") return "'{" + value.map(literal).join(", ") + "}";
  if (typeof value === "bigint") {
    if (value < 0n) return `(${value})`;
    return `0x${value.toString(16)}`;
  }
  if (typeof value === "boolean") return String(value);
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}
function placement(spec: InstanceSpec | ComponentSpec) {
  const dims = (spec.dimensions ?? []).map((d) => "[" + d + "]").join("");
  const range = spec.range ? "[" + spec.range.msb + ":" + spec.range.lsb + "]" : "";
  return dims + range + (spec.address ? " @ " + spec.address : "");
}
/** One entry per line, because a line break inside an expression can be part of a string. */
export function render(spec: InstanceSpec | ComponentSpec): string[] {
  if (spec.kind === "instance") {
    const entries = Object.entries(spec.arguments ?? {}).map(([k, v]) => "." + k + "(" + v + ")");
    const args = entries.length ? " #(" + entries.join(", ") + ")" : "";
    const mode = spec.external ? "external " : "internal ";
    const prefix = spec.external === undefined ? "" : mode;
    const stride = spec.stride ? " += " + spec.stride : "";
    const alignment = spec.alignment ? " %= " + spec.alignment : "";
    return [
      prefix + spec.type + args + " " + spec.name + placement(spec) + stride + alignment + ";",
    ];
  }
  const name = spec.name ? " " + spec.name : "";
  const suffix = spec.instance ? " " + spec.instance + placement(spec) : "";
  const body = [
    ...Object.entries(spec.properties ?? {}).map(([k, v]) => k + " = " + v + ";"),
    ...(spec.children ?? []).flatMap((child) => render(child)),
  ];
  return [spec.kind + name + " {", ...body.map((line) => "    " + line), "}" + suffix + ";"];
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
