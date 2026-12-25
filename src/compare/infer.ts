import type { Instance } from "../map/index.js";
import type { Slot } from "./match.js";
import { contentText, isReserved, placeText, type Resolve } from "./content.js";

export type Side = "before" | "after";
/** An instance without a counterpart. */
export interface Loose {
  readonly instance: Instance;
  readonly slot: Slot<Instance>;
  readonly parent?: Instance;
  readonly parts: Loose[];
  /** The number of the pair of parents, if the parents are a pair. */
  readonly scope?: number;
}
type Sides<T> = Readonly<Record<Side, T>>;
const newGroup = (): Sides<Set<Loose>> => ({ before: new Set(), after: new Set() });

/** Finds instances that are the only one on their side with their key. */
class Rule {
  private readonly groups = new Map<string, Sides<Set<Loose>>>();
  private readonly groupOf = new Map<Loose, Sides<Set<Loose>>>();
  /** The groups that changed since the last search. */
  private readonly changed = new Set<Sides<Set<Loose>>>();
  /** The instances without a key, or with one that is out of date. */
  private readonly waiting = newGroup();
  constructor(
    private readonly applies: (item: Loose) => boolean,
    private readonly keyOf: (item: Loose, side: Side) => string,
  ) {}
  add(item: Loose, side: Side) {
    if (this.applies(item)) this.waiting[side].add(item);
  }
  remove(item: Loose, side: Side) {
    this.waiting[side].delete(item);
    const group = this.groupOf.get(item);
    if (!group) return;
    group[side].delete(item);
    this.groupOf.delete(item);
    this.changed.add(group);
  }
  private sort(side: Side) {
    for (const item of this.waiting[side]) {
      this.remove(item, side);
      const key = this.keyOf(item, side);
      const group = this.groups.get(key) ?? newGroup();
      this.groups.set(key, group);
      this.groupOf.set(item, group);
      group[side].add(item);
      this.changed.add(group);
    }
  }
  pairs() {
    this.sort("before");
    this.sort("after");
    const found: Sides<Loose>[] = [];
    for (const group of this.changed) {
      const [[before], [after]] = [group.before, group.after];
      if (before && after && group.before.size === 1 && group.after.size === 1)
        found.push({ before, after });
    }
    this.changed.clear();
    return found;
  }
}
/** The contents of the two are equal, so each part has a counterpart with its name. */
function partsOf(before: Loose, after: Loose): [Loose, Loose][] {
  const parts = new Map(before.parts.map((part) => [part.instance.name, part]));
  return after.parts.flatMap((part) => {
    const counterpart = parts.get(part.instance.name);
    return counterpart ? [[counterpart, part]] : [];
  });
}
/**
 * Pairs loose instances until no rule finds another pair. A new pair can make two references equal,
 * so each old instance with a reference to a part of that pair gets a new key.
 */
export class Inference {
  private readonly users = new Map<string, Set<Loose>>();
  private readonly partners = new Map<Loose, Loose>();
  private readonly containers: readonly Rule[];
  private readonly others: readonly Rule[];
  private readonly rules: readonly Rule[];
  constructor(
    private readonly resolveBefore: Resolve,
    /** Runs for each slot that becomes a pair, before the next search. */
    private readonly onPair: (slot: Slot<Instance>) => void,
  ) {
    const content = (item: Loose, side: Side) => this.content(item, side, true);
    const place = (item: Loose, side: Side) => {
      const { instance, parent, scope } = item;
      const reserved = instance.kind === "field" && isReserved(instance);
      const key = `${scope} ${reserved} ${placeText(instance, parent)}`;
      return `${key} ${this.content(item, side, false)}`;
    };
    const isContainer = ({ instance }: Loose) => "address" in instance && instance.kind !== "reg";
    const isSignal = ({ instance }: Loose) => instance.kind === "signal";
    const hasScope = ({ scope }: Loose) => scope !== undefined;
    this.containers = [
      new Rule((item) => isContainer(item) && hasScope(item), place),
      new Rule(isContainer, content),
    ];
    this.others = [
      new Rule((item) => !isContainer(item) && !isSignal(item) && hasScope(item), place),
      // A signal has no place, so only its parent and its full content identify it.
      new Rule(
        (item) => isSignal(item) && hasScope(item),
        (item, side) => `${item.scope} ${content(item, side)}`,
      ),
      new Rule(({ instance }) => instance.kind === "reg", content),
    ];
    this.rules = [...this.containers, ...this.others];
  }
  run(loose: Sides<readonly Loose[]>) {
    for (const item of loose.before) this.add(item, "before");
    for (const item of loose.after) this.add(item, "after");
    // The text of a container is long, so its rules run again only if the other rules are done.
    while (this.exhaust(this.containers) || this.exhaust(this.others));
  }
  private exhaust(rules: readonly Rule[]) {
    let isFound = false;
    while (rules.some((rule) => this.apply(rule))) isFound = true;
    return isFound;
  }
  private add(item: Loose, side: Side) {
    for (const rule of this.rules) rule.add(item, side);
  }
  private apply(rule: Rule) {
    let isFound = false;
    for (const { before, after } of rule.pairs()) {
      // The container of the two can be in the same list.
      if (this.partners.has(before)) continue;
      this.join(before, after);
      isFound = true;
    }
    return isFound;
  }
  private content(item: Loose, side: Side, documentation: boolean) {
    const resolve: Resolve = (path) => {
      if (side === "after") return path;
      this.addUser(path, item);
      this.addUser(path.slice(0, path.lastIndexOf(".")), item);
      return this.resolveBefore(path);
    };
    return contentText(item.instance, { documentation, resolve });
  }
  private addUser(path: string, item: Loose) {
    const users = this.users.get(path);
    if (users) users.add(item);
    else this.users.set(path, new Set([item]));
  }
  private join(before: Loose, after: Loose) {
    if (before.scope === undefined || before.scope !== after.scope)
      after.slot.parents = {
        before: before.parent?.path ?? "",
        after: after.parent?.path ?? "",
      };
    this.pair(before, after);
  }
  private pair(before: Loose, after: Loose) {
    for (const [item, partner, side] of [
      [before, after, "before"],
      [after, before, "after"],
    ] as const) {
      this.partners.set(item, partner);
      for (const rule of this.rules) rule.remove(item, side);
    }
    after.slot.before = before.slot.before;
    before.slot.before = undefined;
    this.onPair(after.slot);
    for (const [a, b] of partsOf(before, after)) {
      // A part can have a pair before its container does, also one in another container.
      if (this.partners.get(a) === b) b.slot.parents = undefined;
      else if (!this.partners.has(a) && !this.partners.has(b)) this.pair(a, b);
    }
    for (const user of this.users.get(before.instance.path) ?? [])
      if (!this.partners.has(user)) this.add(user, "before");
  }
}
