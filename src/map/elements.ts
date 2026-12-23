import { deepFreeze, nullRecord } from "../source/index.js";
import type { RdlValue, ReferenceSegment } from "../values/index.js";
import type { Instance, AddressableInstance, PropertyValue } from "./types.js";

export function indicesOf(suffix: string): bigint[] | undefined {
  const result: bigint[] = [];
  for (const match of suffix.matchAll(/\[(\d+)\]/gu)) {
    const digits = match[1];
    if (!digits || digits.length > 1_000_000) return;
    result.push(BigInt(digits));
  }
  return result;
}
function linearIndex(dimensions: readonly bigint[], indices: readonly bigint[]) {
  if (indices.length !== dimensions.length) return;
  let linear = 0n;
  for (const [i, n] of dimensions.entries()) {
    const index = indices[i];
    if (index === undefined || index < 0n || index >= n) return;
    linear = linear * n + index;
  }
  return linear;
}
function coordinates(dimensions: readonly bigint[], linear: bigint) {
  const indices: bigint[] = [];
  for (let i = dimensions.length - 1; i >= 0; i--) {
    const n = dimensions[i];
    if (!n || n < 0n) return;
    indices.push(linear % n);
    linear /= n;
  }
  if (!linear) return indices.reverse();
}
export function* hitsAt(node: AddressableInstance, address: bigint) {
  const distance = address - node.address;
  if (distance < 0n || distance >= node.occupiedSize || node.size <= 0n) return;
  if (!node.dimensions.length) {
    if (distance < node.size) yield [];
    return;
  }
  const stride = node.stride ?? node.size;
  if (stride <= 0n) return;
  const last = distance / stride;
  const first = distance < node.size ? 0n : (distance - node.size) / stride + 1n;
  for (let i = first; i <= last; i++) {
    const indices = coordinates(node.dimensions, i);
    if (!indices) return;
    yield indices;
  }
}
function transform<T>(record: Readonly<Record<string, T>>, convert: (v: T) => T) {
  const result = nullRecord<T>();
  for (const [key, value] of Object.entries(record)) result[key] = convert(value);
  return result;
}
function segmentName(segment: ReferenceSegment) {
  return segment.name + (segment.indices ?? []).map((i) => `[${i}]`).join("");
}
export function elementOf(array: Instance, indices: readonly bigint[]): Instance | undefined {
  const linear = linearIndex(array.dimensions, indices);
  if (linear === undefined || !("address" in array)) return;
  const stride = array.stride ?? array.size;
  if (stride <= 0n) return;
  const offset = linear * stride;
  const prefix = array.path;
  const elementPath = prefix + indices.map((i) => `[${i}]`).join("");
  const remap = (path: string) =>
    path === prefix || path.startsWith(prefix + ".")
      ? elementPath + path.slice(prefix.length)
      : path;
  const depth = prefix.split(".").length;
  function value(v: RdlValue): RdlValue {
    if (v.kind === "array") return { ...v, elements: v.elements.map(value) };
    if (v.kind === "struct") return { ...v, fields: transform(v.fields, value) };
    if (v.kind !== "reference") return v;
    if (v.path.slice(0, depth).map(segmentName).join(".") !== prefix) return v;
    return {
      ...v,
      path: v.path.map((segment, i) => (i === depth - 1 ? { ...segment, indices } : segment)),
    };
  }
  function property(p: PropertyValue): PropertyValue {
    return p.state === "known" ? { ...p, value: value(p.value) } : p;
  }
  function copy(node: Instance): Instance {
    const fields = {
      path: remap(node.path),
      dimensions: node === array ? [] : node.dimensions,
      children: node.children.map(copy),
      properties: transform(node.properties, property),
      parameters: transform(node.parameters, value),
    };
    if (!("address" in node)) return { ...node, ...fields };
    const address = node.address + offset;
    const layout = {
      address,
      occupiedSize: node === array ? node.size : node.occupiedSize,
      stride: node === array ? undefined : node.stride,
    };
    if (node.kind === "reg" && node.aliasTarget)
      return { ...node, ...fields, ...layout, aliasTarget: remap(node.aliasTarget) };
    return { ...node, ...fields, ...layout };
  }
  return deepFreeze(copy(array));
}
