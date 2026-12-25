import type { ComponentInstance } from "./types.js";
import type { FieldInstance, Instance, RegisterMap } from "../map/index.js";
import { none } from "../source/index.js";
import { alignNames } from "./align.js";
import type { Resolve } from "./content.js";
import { Inference, type Loose, type Side } from "./infer.js";

/** A place in the result. It holds a pair, or one instance that has no counterpart. */
export interface Slot<T extends Instance = ComponentInstance> {
  before?: T;
  after?: T;
  parents?: { readonly before: string; readonly after: string };
  /** Absent if both registers of a pair have the same field names in the same order. */
  fields?: readonly Slot<FieldInstance>[];
}
const isField = (instance: Instance): instance is FieldInstance => instance.kind === "field";
const isComponent = (instance: Instance): instance is ComponentInstance =>
  instance.kind !== "field";
/** V8 does not inline an array callback on a frozen array, and every register gets here. */
function hasOnlyFields(children: readonly Instance[]): children is readonly FieldInstance[] {
  for (const child of children) if (child.kind !== "field") return false;
  return true;
}
export function fieldsOf({ children }: Instance): readonly FieldInstance[] {
  return hasOnlyFields(children) ? children : children.filter(isField);
}
function componentsOf({ children }: ComponentInstance): readonly ComponentInstance[] {
  return hasOnlyFields(children) ? none : children.filter(isComponent);
}

const determined = new WeakMap<Instance, boolean>();
/** The maps of consecutive versions share unchanged instances, so the answer is worth keeping. */
function isDetermined(instance: Instance): boolean {
  const known = determined.get(instance);
  if (known !== undefined) return known;
  let result = instance.children.every(isDetermined);
  for (const name in instance.properties)
    if (instance.properties[name]?.state === "unavailable") result = false;
  determined.set(instance, result);
  return result;
}
/** One object is one subtree. An incomplete map can lack a value in it, which is not "no change". */
export function isShared(before: Instance, after: Instance, partial: boolean) {
  return before === after && (!partial || isDetermined(before));
}

function haveSameNames(before: readonly Instance[], after: readonly Instance[]) {
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) if (before[i]?.name !== after[i]?.name) return false;
  return true;
}
function alignFields({ before, after }: Slot<Instance>): Slot<FieldInstance>[] | undefined {
  if (!before || !after) return;
  const [a, b] = [fieldsOf(before), fieldsOf(after)];
  if (haveSameNames(a, b)) return;
  const slots: Slot<FieldInstance>[] = [];
  alignNames(a, b, (from, to) => {
    slots.push({ before: from, after: to });
  });
  return slots;
}

/** Pairs the components of two maps. Each component is in exactly one slot or shared subtree. */
class Matcher {
  readonly slots: Slot[] = [];
  readonly shared: ComponentInstance[] = [];
  private readonly loose: { before: Loose[]; after: Loose[] } = { before: [], after: [] };
  private lonePaths: Record<Side, Set<string>> | undefined;
  private byOldPath: Map<string, Slot<Instance>> | undefined;
  private scopes = 0;
  constructor(private readonly partial: boolean) {}

  align(
    before: readonly ComponentInstance[],
    after: readonly ComponentInstance[],
    parents: { readonly before?: ComponentInstance; readonly after?: ComponentInstance } = {},
  ) {
    const scope = this.scopes++;
    alignNames(before, after, (a, b) => {
      if (a && b) this.pair(a, b);
      else if (b) this.unmatched("after", b, parents.after, scope);
      else if (a) this.unmatched("before", a, parents.before, scope);
    });
  }
  pair(before: ComponentInstance, after: ComponentInstance) {
    if (isShared(before, after, this.partial)) {
      this.shared.push(before);
      return;
    }
    if (before.kind === after.kind) this.pushPair({ before, after });
    else this.slots.push({ after }, { before });
    const [a, b] = [componentsOf(before), componentsOf(after)];
    if (a.length || b.length) this.align(a, b, { before, after });
  }
  private pushPair(slot: Slot) {
    this.slots.push(slot);
    slot.fields = alignFields(slot);
    if (!slot.fields) return;
    const scope = this.scopes++;
    for (const field of slot.fields) {
      const { before, after } = field;
      if (before && !after)
        this.loose.before.push({ instance: before, slot: field, parts: [], scope });
      if (after && !before)
        this.loose.after.push({ instance: after, slot: field, parts: [], scope });
    }
  }
  private unmatched(
    side: Side,
    instance: ComponentInstance,
    parent?: ComponentInstance,
    scope?: number,
    outer?: Loose,
  ) {
    const slot: Slot = { [side]: instance };
    this.slots.push(slot);
    const item: Loose = { instance, slot, parent, parts: [], scope };
    this.loose[side].push(item);
    outer?.parts.push(item);
    for (const child of componentsOf(instance))
      this.unmatched(side, child, instance, undefined, item);
  }
  infer() {
    const inference = new Inference(this.pathAfter, (slot) => {
      slot.fields = alignFields(slot);
      if (slot.before) this.pairs.set(slot.before.path, slot);
    });
    inference.run(this.loose);
  }
  /** Built on first use, because most maps have no reference that needs it. */
  private get pairs() {
    return (this.byOldPath ??= new Map(
      this.slots.flatMap((slot) => (slot.before ? [[slot.before.path, slot]] : [])),
    ));
  }
  /** Gives the new path of a component or field of the old map, if it has a counterpart. */
  readonly pathAfter: Resolve = (path) => {
    const pair = this.pairs.get(path);
    if (pair) return pair.after?.path ?? path;
    const end = path.lastIndexOf(".");
    const owner = this.pairs.get(path.slice(0, end));
    return owner?.after ? owner.after.path + path.slice(end) : path;
  };
  /** True if the instance at this path, or the register that holds it, has no counterpart. */
  isLone(side: Side, path: string) {
    const lone = (this.lonePaths ??= this.findLone());
    return lone[side].has(path) || lone[side].has(path.slice(0, path.lastIndexOf(".")));
  }
  private findLone() {
    const lone = { before: new Set<string>(), after: new Set<string>() };
    for (const slot of this.slots)
      for (const { before, after } of [slot, ...(slot.fields ?? [])]) {
        if (before && !after) lone.before.add(before.path);
        if (after && !before) lone.after.add(after.path);
      }
    return lone;
  }
}
/** The top address map, if there is only one. The other roots are signals. */
function topOf(roots: readonly ComponentInstance[]) {
  const [top, ...others] = roots.filter((root) => root.kind === "addrmap");
  return others.length ? undefined : top;
}
export interface Matches {
  readonly slots: readonly Slot[];
  /** The roots of the subtrees that both maps contain as one object. They have no slots. */
  readonly shared: readonly ComponentInstance[];
  readonly pathAfter: Resolve;
  isLone(side: Side, path: string): boolean;
}
export function matchComponents(before: RegisterMap, after: RegisterMap): Matches {
  const complete = before.complete && after.complete;
  const matcher = new Matcher(!complete);
  const [a, b] = [before.roots.filter(isComponent), after.roots.filter(isComponent)];
  const [topBefore, topAfter] = [topOf(a), topOf(b)];
  if (complete && topBefore && topAfter && topBefore.name !== topAfter.name) {
    matcher.align(
      a.filter((root) => root !== topBefore),
      b.filter((root) => root !== topAfter),
    );
    matcher.pair(topBefore, topAfter);
  } else matcher.align(a, b);
  if (complete) matcher.infer();
  return matcher;
}
