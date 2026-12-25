interface Named {
  readonly name: string;
}
/**
 * Pairs siblings that have the same name, in the order of `after`. Siblings that share a name keep
 * their order.
 */
export function alignNames<T extends Named>(
  before: readonly T[],
  after: readonly T[],
  visit: (before: T | undefined, after: T | undefined) => void,
) {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start]?.name === after[start]?.name) {
    visit(before[start], after[start]);
    start++;
  }
  if (start === before.length && start === after.length) return;
  let tail = 0;
  while (
    tail < shorter - start &&
    before[before.length - 1 - tail]?.name === after[after.length - 1 - tail]?.name
  )
    tail++;
  const beforeEnd = before.length - tail;
  const afterEnd = after.length - tail;
  alignMiddle(before.slice(start, beforeEnd), after.slice(start, afterEnd), visit);
  for (let i = 0; i < tail; i++) visit(before[beforeEnd + i], after[afterEnd + i]);
}
function alignMiddle<T extends Named>(
  before: readonly T[],
  after: readonly T[],
  visit: (before: T | undefined, after: T | undefined) => void,
) {
  const waiting = new Map<string, T[]>();
  for (const item of [...before].reverse()) {
    const same = waiting.get(item.name);
    if (same) same.push(item);
    else waiting.set(item.name, [item]);
  }
  const paired = new Set<T>();
  for (const item of after) {
    const match = waiting.get(item.name)?.pop();
    if (match) paired.add(match);
    visit(match, item);
  }
  for (const item of before) if (!paired.has(item)) visit(item, undefined);
}
/** Pairs two items if each is the only one on its side that has their key. */
export function pairUnique<T>(
  before: readonly T[],
  after: readonly T[],
  keyOf: (item: T) => string,
): [T, T][] {
  if (!before.length || !after.length) return [];
  const groups = new Map<string, { before: T[]; after: T[] }>();
  for (const side of ["before", "after"] as const) {
    for (const item of side === "before" ? before : after) {
      const key = keyOf(item);
      const group = groups.get(key) ?? { before: [], after: [] };
      group[side].push(item);
      groups.set(key, group);
    }
  }
  const pairs: [T, T][] = [];
  for (const group of groups.values()) {
    const [a, b] = [group.before[0], group.after[0]];
    if (a && b && group.before.length === 1 && group.after.length === 1) pairs.push([a, b]);
  }
  return pairs;
}
