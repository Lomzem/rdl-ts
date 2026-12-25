import { nullRecord } from "../source/index.js";
import type { Instance, RegisterMap } from "../map/index.js";
export interface JsonExportOptions {
  readonly radix?: 10 | 16;
}
type JsonValue = null | number | string | boolean | JsonObject | readonly JsonValue[];
interface JsonObject {
  readonly [name: string]: JsonValue;
}
export interface JsonIrInstance {
  readonly kind: Instance["kind"];
  readonly name: string;
  readonly path: string;
  readonly typeName?: string;
  readonly address?: string;
  readonly size?: string;
  readonly occupiedSize?: string;
  readonly dimensions: readonly string[];
  readonly stride?: string;
  readonly external: boolean;
  readonly virtual?: boolean;
  readonly aliasTarget?: string;
  readonly lsb?: number;
  readonly msb?: number;
  readonly width?: number;
  readonly reset?: string;
  readonly regWidth?: number;
  readonly accessWidth?: number;
  readonly memEntries?: string;
  readonly memWidth?: number;
  readonly signalWidth?: number;
  readonly interruptType?: string;
  readonly properties: JsonObject;
  readonly parameters: JsonObject;
  readonly enums: JsonObject;
  readonly children: readonly JsonIrInstance[];
}
export interface JsonIrDocument {
  readonly schemaVersion: 1;
  readonly complete: boolean;
  readonly roots: readonly JsonIrInstance[];
}
function encode(n: bigint, radix: number) {
  return radix === 16 ? "0x" + n.toString(16) : n.toString();
}
function object(input: object, radix: number): JsonObject {
  const out = nullRecord<JsonValue>();
  const entries: [string, unknown][] = Object.entries(input);
  for (const [k, v] of entries.sort(([a], [b]) => compare(a, b)))
    // A value has `sized: true` only for the library itself. A property with that name is an object.
    if (v !== undefined && !(k === "sized" && v === true)) out[k] = json(v, radix);
  return out;
}
function json(v: unknown, radix: number): JsonValue {
  if (typeof v === "bigint") return encode(v, radix);
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.map((x: unknown) => json(x, radix));
  return v && typeof v === "object" ? object(v, radix) : null;
}
function compare(a: string, b: string) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
function hierarchy(nodes: readonly Instance[], radix: number): JsonIrInstance[] {
  return [...nodes].sort((a, b) => compare(a.path, b.path)).map((n) => instance(n, radix));
}
function instance(n: Instance, radix: number): JsonIrInstance {
  const number = (v: bigint) => encode(v, radix);
  const base = {
    kind: n.kind,
    name: n.name,
    path: n.path,
    typeName: n.typeName,
    external: n.external,
    dimensions: n.dimensions.map(number),
    properties: object(n.properties, radix),
    parameters: object(n.parameters, radix),
    enums: object(n.enums, radix),
    children: hierarchy(n.children, radix),
  };
  if (n.kind === "field")
    return {
      ...base,
      lsb: n.lsb,
      msb: n.msb,
      width: n.width,
      reset: n.reset === undefined ? undefined : number(n.reset),
      interruptType: n.interruptType,
    };
  if (n.kind === "signal") return { ...base, signalWidth: n.signalWidth };
  const addressable = {
    ...base,
    address: number(n.address),
    size: number(n.size),
    occupiedSize: number(n.occupiedSize),
    stride: n.stride === undefined ? undefined : number(n.stride),
  };
  if (n.kind === "mem")
    return { ...addressable, memWidth: n.memWidth, memEntries: number(n.memEntries) };
  if (n.kind === "reg")
    return {
      ...addressable,
      regWidth: n.regWidth,
      accessWidth: n.accessWidth,
      aliasTarget: n.aliasTarget,
      virtual: n.virtual,
    };
  return addressable;
}
export function toJson(map: RegisterMap, options: JsonExportOptions = {}): JsonIrDocument {
  return {
    schemaVersion: 1,
    complete: map.complete,
    roots: hierarchy(map.roots, options.radix ?? 10),
  };
}
