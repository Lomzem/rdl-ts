import type { AddressableInstance } from "../map/index.js";
import type { AddressShift } from "./types.js";

export interface AddressablePair {
  readonly before: AddressableInstance;
  readonly after: AddressableInstance;
}
type Pair = AddressablePair;
function rankAddresses(pairs: readonly Pair[], side: "before" | "after") {
  const addresses = [...new Set(pairs.map((pair) => pair[side].address))];
  addresses.sort(compare);
  return new Map(addresses.map((address, i) => [address, i]));
}
function compare(a: bigint, b: bigint) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
/**
 * Finds the runs of pairs that moved by the same distance. In a run, each pair follows the one
 * before it in both maps, with no other pair between them. A pair that also changed in another way
 * connects a run but is not a member.
 */
export function findShifts(
  pairs: readonly Pair[],
  onlyMoved: (pair: Pair) => boolean,
): readonly AddressShift[] {
  const [before, after] = [rankAddresses(pairs, "before"), rankAddresses(pairs, "after")];
  const runs: { readonly delta: bigint; last: Pair; readonly members: Pair[] }[] = [];
  const open = new Map<bigint, (typeof runs)[number]>();
  const follows = (last: Pair, next: Pair) =>
    (before.get(next.before.address) ?? 0) - (before.get(last.before.address) ?? 0) <= 1 &&
    (after.get(next.after.address) ?? 0) - (after.get(last.after.address) ?? 0) <= 1;
  const moved = pairs.filter((pair) => pair.before.address !== pair.after.address);
  for (const pair of moved.sort((a, b) => compare(a.before.address, b.before.address))) {
    const delta = pair.after.address - pair.before.address;
    let run = open.get(delta);
    if (!run || !follows(run.last, pair)) {
      run = { delta, last: pair, members: [] };
      runs.push(run);
      open.set(delta, run);
    }
    run.last = pair;
    if (onlyMoved(pair)) run.members.push(pair);
  }
  return runs
    .filter(({ members }) => members.length > 1)
    .map(({ delta, members }) => shift(delta, members));
}
function shift(delta: bigint, pairs: readonly Pair[]): AddressShift {
  const members = pairs.map(({ before, after }) =>
    Object.freeze({ before, after, inferred: before.path !== after.path }),
  );
  return Object.freeze({
    status: "shifted",
    delta,
    members: Object.freeze(members),
    impact: "breaking",
  });
}
