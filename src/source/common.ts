import type { SourceRange } from "./text.js";
import type { SourceProvenance } from "./provenance.js";
export type ComponentKind = "addrmap" | "regfile" | "reg" | "field" | "mem" | "signal";
export interface Diagnostic {
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly phase: "syntax" | "preprocess" | "semantic" | "resource";
  readonly message: string;
  readonly range?: SourceRange;
  /**
   * More about `range` in a source with macros or includes: if a macro made the text, the calls and
   * includes that lead to it, and the place after `` `line ``. In other sources it repeats `range`.
   */
  readonly provenance?: SourceProvenance;
  /** The symbol that the parser expected at the start of `range`, such as `;`. */
  readonly expected?: string;
  /**
   * The range of a syntax error that can be the reason for this error. They are in the same
   * statement, or this error is about the content or the name of the malformed one.
   */
  readonly cause?: SourceRange;
  /** With a warning about the place of an instance. */
  readonly toolDifference?: ToolDifference;
}
/**
 * The first instance that a cause puts at another place in `systemrdl-compiler`. `own` is the value
 * here. `other` is absent if `systemrdl-compiler` refuses the design.
 */
export type ToolDifference =
  | {
      readonly path: string;
      /** An offset counts from the start of the container. */
      readonly what: "offset" | "stride";
      readonly own: bigint;
      readonly other?: bigint;
    }
  | {
      readonly path: string;
      /** The bits of a field. */
      readonly what: "position";
      readonly own: BitPosition;
      readonly other: BitPosition;
    };
export interface BitPosition {
  readonly lsb: number;
  readonly msb: number;
}
export type DiagnosticSeverity = "error" | "warning";
export interface CoverageGap {
  readonly code: string;
  readonly message: string;
  readonly range?: SourceRange;
}
export interface Limits {
  readonly includeDepth: number;
  readonly expandedCharacters: number;
  /**
   * The part of `expandedCharacters` that macros and files included more than once can use. A small
   * input can multiply such text.
   */
  readonly repeatedCharacters: number;
  readonly instances: number;
  /**
   * The number of `instances` that types can multiply a small source into. A larger source permits
   * more, and long parameter lists, defaults and expressions permit less.
   */
  readonly repeatedInstances: number;
  readonly syntaxDepth: number;
  readonly expressionWork: number;
  readonly bitWidth: number;
}
export const DEFAULT_LIMITS: Limits = Object.freeze({
  includeDepth: 64,
  expandedCharacters: 32_000_000,
  repeatedCharacters: 1_000_000,
  instances: 600_000,
  repeatedInstances: 200_000,
  syntaxDepth: 64,
  expressionWork: 8_000_000,
  bitWidth: 1_000_000,
});
export const none: readonly never[] = Object.freeze([]);
/** The number of items at the start of a sorted list that satisfy the condition. */
export function countLeading<T>(items: readonly T[], condition: (item: T) => boolean): number {
  let low = 0,
    high = items.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2),
      item = items[mid];
    if (item !== undefined && condition(item)) low = mid + 1;
    else high = mid;
  }
  return low;
}
const positions = new WeakMap<readonly { readonly name: string }[], ReadonlyMap<string, number>>();
/** Finds the first item with a name. Reads a long list once, however often a source names its items. */
export function named<T extends { readonly name: string }>(items: readonly T[], name: string) {
  if (items.length < 16) return items.find((item) => item.name === name);
  let known = positions.get(items);
  if (!known) {
    const first = new Map<string, number>();
    for (const [i, item] of items.entries()) if (!first.has(item.name)) first.set(item.name, i);
    positions.set(items, first);
    known = first;
  }
  const found = known.get(name);
  return found === undefined ? undefined : items[found];
}
export function nullRecord<V>(): Record<string, V> {
  const empty: (prototype: null) => Record<string, V> = Object.create;
  return empty(null);
}
/** Freezes a value that contains only new objects and objects that are already deeply frozen. */
export function freezeNew<T>(value: T): T {
  if (Object.isFrozen(value)) return value;
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || Object.isFrozen(current)) continue;
    Object.freeze(current);
    const children: unknown[] = Object.values(current);
    for (const child of children) pending.push(child);
  }
  return value;
}
export function deepFreeze<T>(value: T): T {
  const pending: unknown[] = [value];
  const seen = new WeakSet<object>();
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    Object.freeze(current);
    const children: unknown[] = Object.values(current);
    for (const child of children) pending.push(child);
  }
  return value;
}
