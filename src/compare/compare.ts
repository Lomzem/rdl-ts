import type { FieldInstance, Instance, RegisterMap } from "../map/index.js";
import type {
  AddressShift,
  ComponentChange,
  ComponentInstance,
  Difference,
  FieldChange,
  Impact,
  MapComparison,
} from "./types.js";
import { none } from "../source/index.js";
import { isReserved } from "./content.js";
import { differencesOf, type Rules } from "./differences.js";
import { countByImpact, loneFieldImpact, reservedDifference, strictest } from "./impact.js";
import { isShared, matchComponents, fieldsOf, type Matches, type Slot } from "./match.js";
import { findShifts, type AddressablePair } from "./shifts.js";

type InstanceChange = Exclude<ComponentChange, AddressShift>;
interface Context extends Rules {
  /** False if an instance that exists only on the other side can also be in this map. */
  readonly complete: { readonly before: boolean; readonly after: boolean };
}
function single<T extends Instance>(
  { before, after }: Slot<T>,
  { complete }: Context,
  impactOf: (status: "added" | "removed", instance: T) => Impact,
) {
  if (before)
    return complete.after
      ? Object.freeze({ status: "removed" as const, before, impact: impactOf("removed", before) })
      : Object.freeze({ status: "undetermined" as const, before, impact: "unknown" as const });
  if (after)
    return complete.before
      ? Object.freeze({ status: "added" as const, after, impact: impactOf("added", after) })
      : Object.freeze({ status: "undetermined" as const, after, impact: "unknown" as const });
}
function fieldChange(
  slot: Slot<FieldInstance>,
  register: ComponentInstance,
  context: Context,
): FieldChange | undefined {
  const { before, after } = slot;
  if (!before || !after)
    return single(slot, context, (status, field) => loneFieldImpact(status, field, register));
  if (isShared(before, after, context.partial)) return;
  const found = differencesOf(before, after, context, register);
  if (!found.length) return;
  const differences = isReserved(after) ? found.map(reservedDifference) : found;
  return Object.freeze({
    status: "changed",
    before,
    after,
    inferred: before.name !== after.name,
    differences: Object.freeze(differences),
    impact: strictest(differences),
  });
}
function fieldChanges(
  before: ComponentInstance,
  after: ComponentInstance,
  aligned: Slot["fields"],
  context: Context,
) {
  let changes: FieldChange[] | undefined;
  const [old, next] = [fieldsOf(before), fieldsOf(after)];
  const count = aligned?.length ?? next.length;
  for (let i = 0; i < count; i++) {
    const slot = aligned?.[i] ?? { before: old[i], after: next[i] };
    const change = fieldChange(slot, before, context);
    if (change) (changes ??= []).push(change);
  }
  return changes ? Object.freeze(changes) : none;
}
/** The slot holds the paths of the parents only if these are not a pair. */
function parentDifference({ parents }: Slot): Difference[] {
  return parents ? [Object.freeze({ kind: "parent", ...parents, impact: "renamed" })] : [];
}
function componentChange(slot: Slot, context: Context): InstanceChange | undefined {
  const { before, after } = slot;
  if (!before || !after)
    return single(slot, context, (status) => (status === "added" ? "additive" : "breaking"));
  const own = differencesOf(before, after, context);
  const differences = slot.parents ? [...own, ...parentDifference(slot)] : own;
  const fields = fieldChanges(before, after, slot.fields, context);
  if (!differences.length && !fields.length) return;
  return Object.freeze({
    status: "changed",
    before,
    after,
    inferred: before.path !== after.path,
    differences: Object.freeze(differences),
    fields,
    impact: strictest([...differences, ...fields]),
  });
}
function isAddressable(slot: Slot): slot is AddressablePair {
  const { before, after } = slot;
  return before !== undefined && "address" in before && after !== undefined && "address" in after;
}
/** A shared subtree stays where it is, but it can be between two moved components. */
function fixedPairs(instance: Instance): AddressablePair[] {
  if (!("address" in instance)) return [];
  const own = { before: instance, after: instance };
  return [own, ...instance.children.flatMap(fixedPairs)];
}
function onlyMoved(change: InstanceChange) {
  if (change.status !== "changed" || change.fields.length) return false;
  return change.differences.length === 1 && change.differences[0]?.kind === "address";
}
function groupShifts({ slots, shared }: Matches, changes: ReadonlyMap<Slot, InstanceChange>) {
  const moved = new Set<Slot>();
  for (const [slot, change] of changes) if (onlyMoved(change)) moved.add(slot);
  if (moved.size < 2) return [...changes.values()];
  const shiftOf = new Map<Instance, AddressShift>();
  const pairs = [...slots.filter(isAddressable), ...shared.flatMap(fixedPairs)];
  for (const shift of findShifts(pairs, (pair) => moved.has(pair)))
    for (const { after } of shift.members) shiftOf.set(after, shift);
  const result = new Set<ComponentChange>();
  for (const change of changes.values())
    result.add((change.after && shiftOf.get(change.after)) ?? change);
  return [...result];
}
/**
 * Lists what changed between two maps. It connects instances by path, then by equal content if that
 * leaves only one candidate on each side.
 */
export function compareMaps(before: RegisterMap, after: RegisterMap): MapComparison {
  const complete = before.complete && after.complete;
  const matches = matchComponents(before, after);
  const context: Context = {
    complete: { before: before.complete, after: after.complete },
    partial: !complete,
    matches,
  };
  const changes = new Map<Slot, InstanceChange>();
  for (const slot of matches.slots) {
    const change = componentChange(slot, context);
    if (change) changes.set(slot, change);
  }
  return Object.freeze({
    unlisted: complete ? "unchanged" : "unknown",
    changes: Object.freeze(groupShifts(matches, changes)),
    counts: countByImpact(changes.values()),
  });
}
