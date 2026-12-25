import { countLeading, none } from "../source/index.js";
import { isInstanceName, nodesAt, type Statement } from "../syntax/index.js";
import { partOf, type Part } from "./parts.js";
import type { Unit } from "./places.js";

/** The statements of one unit, or of the body of the top. */
export interface Segment {
  readonly isRoot: boolean;
  readonly unit: Unit;
  readonly items: readonly Statement[];
  readonly starts: readonly number[];
  /** What `starts` counts from. */
  readonly base: number;
}
/** The statements of an analysis, and what each one added to it. The body of the top comes last. */
export interface Attributed {
  readonly segments: readonly Segment[];
  /** For each segment the part of each statement. */
  readonly parts: readonly (readonly Part[])[];
  readonly top: Statement;
  readonly tops: ReadonlySet<string>;
}
export interface Selection {
  /** For each segment the part of each statement that the edit does not affect. */
  readonly kept: readonly (readonly (Part | undefined)[])[];
  /** For each segment the statements to elaborate. They need no other statement. */
  readonly live: readonly (readonly number[])[];
}
export const startOf = ({ base, starts }: Segment, i: number) => base + (starts[i] ?? 0);
/** With more names than this, one scan of the text for all of them is faster. */
const FEW = 20;
const word = /[A-Za-z_]\w*/g;
/** Finds each place where a name can stand. A digit before a name does not join it. */
function* placesOf(text: string, names: ReadonlySet<string>): Generator<number> {
  if (names.size > FEW) {
    for (const { 0: name, index } of text.matchAll(word)) if (names.has(name)) yield index;
    return;
  }
  for (const name of names)
    for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1))
      if (!/[A-Za-z_]/.test(text.charAt(i - 1)) && !/\w/.test(text.charAt(i + name.length)))
        yield i;
}
/** The statement around an offset, or -1 for the text between two statements. */
function indexAt(segment: Segment, offset: number) {
  const { base, starts, items } = segment;
  const i = countLeading(starts, (start) => base + start <= offset) - 1;
  return offset < startOf(segment, i) + (items[i]?.length ?? 0) ? i : -1;
}
/**
 * Finds what an edit can affect. A statement depends on another one only through a name in its text,
 * so everything that has a changed name is affected, also if the name is only in a comment. An
 * affected statement can change the meaning of its own names, and so on.
 */
class Finder {
  private readonly kept: (Part | undefined)[][];
  private readonly live: Set<number>[];
  /** The names that the edit can give another meaning. */
  private readonly affected = new Set<string>();
  private queue: string[] = [];
  /** The names in the text of the statements to elaborate. */
  private readonly wanted = new Set<string>();
  /** The names of the kept statements to elaborate. */
  private readonly present = new Set<string>();
  /** The types that lost an instance. */
  private readonly types = new Set<string>();
  /** The number of statements that can still join the selection. */
  private room: number;
  constructor(
    private readonly old: Attributed,
    private readonly segments: readonly Segment[],
    configuration: string,
  ) {
    this.room = segments.reduce((sum, { items }) => sum + items.length, 400) / 4;
    this.takeWords(configuration);
    for (const name of old.tops) this.wanted.add(name);
    this.live = segments.map(() => new Set());
    this.kept = old.parts.map((parts) => [...parts]);
  }
  /** Returns undefined if the edit can affect too much. */
  find(): Selection | undefined {
    if (!this.isRootSame()) return;
    this.compare();
    this.takeTop();
    this.replaceMixed();
    for (;;) {
      while (this.queue.length && this.room > 0) this.spread();
      this.select();
      if (this.room <= 0) return;
      if (!this.dropUnusedTypes()) break;
    }
    const live = this.live.map((indices) => [...indices].sort((a, b) => a - b));
    return { kept: this.kept, live };
  }
  private giveUp() {
    this.room = 0;
  }
  /** Whether the edit is in the body of the top. An edit of the source around it is rare. */
  private isRootSame() {
    const { segments, top } = this.old;
    const isSame = (a: Statement, b?: Statement) =>
      a === b || (a.id === top.id && b?.id === top.id);
    return (
      segments.length === this.segments.length &&
      segments.every(({ isRoot, items }, k) => {
        const { items: now = none } = this.segments[k] ?? {};
        return !isRoot || (items.length === now.length && items.every((a, i) => isSame(a, now[i])));
      })
    );
  }
  /** Keeps the parts of the statements before and after the edit. */
  private compare() {
    const k = this.segments.length - 1;
    const items = this.segments[k]?.items ?? none,
      before = this.old.segments[k]?.items ?? none,
      parts = this.old.parts[k] ?? none;
    const shorter = Math.min(items.length, before.length);
    let first = 0,
      last = 0;
    while (first < shorter && items[first] === before[first]) first++;
    while (last < shorter - first && items.at(-1 - last) === before.at(-1 - last)) last++;
    const end = items.length - last,
      oldEnd = before.length - last;
    const kept: (Part | undefined)[] = parts.slice(0, first);
    for (let i = first; i < end; i++) kept.push(undefined);
    for (const part of parts.slice(oldEnd)) kept.push(part);
    this.kept[k] = kept;
    if (end - first > this.room) return this.giveUp();
    for (const part of parts.slice(first, oldEnd)) this.change(k, part);
    for (let i = first; i < end; i++) this.add(k, i);
  }
  /** The top is always elaborated again. Its body is a segment of its own. */
  private takeTop() {
    const { id } = this.old.top,
      body = this.segments.at(-1);
    for (const [k, { isRoot, items }] of this.segments.entries()) {
      const i = isRoot ? items.findIndex((item) => item.id === id) : -1;
      if (i >= 0) this.live[k]?.add(i);
    }
    const top = body?.unit.outline.items.find((item) => item.id === id);
    if (!body || !top?.body) return this.giveUp();
    const { text } = body.unit.outline,
      { base } = body;
    this.takeWords(text.slice(base, base + top.body.start));
    this.takeWords(text.slice(base + top.body.end, base + top.length));
    const first = this.kept.at(-1)?.findIndex((part) => part?.hasField) ?? -1;
    if (first >= 0) this.join(this.segments.length - 1, first);
  }
  private replaceMixed() {
    for (const [k, parts] of this.kept.entries())
      for (const [i, part] of parts.entries()) if (part?.isMixed) this.replace(k, i);
  }
  private takeWords(text: string) {
    for (const name of text.match(word) ?? []) this.wanted.add(name);
  }
  private take(k: number, i: number) {
    const segment = this.segments[k],
      item = segment?.items[i];
    if (!segment || !item || this.live[k]?.has(i)) return;
    this.room--;
    this.live[k]?.add(i);
    const start = startOf(segment, i);
    this.takeWords(segment.unit.outline.text.slice(start, start + item.length));
  }
  private affect(name: string) {
    // An instance can lack its name.
    if (!name || this.affected.has(name)) return;
    this.affected.add(name);
    this.queue.push(name);
  }
  /** Notes that a statement is new, or no longer valid as it was. */
  private change(k: number, { role, names, writes, uses }: Part) {
    if (role === "fixed") return this.giveUp();
    for (const name of names) this.affect(name);
    for (const name of writes ?? []) this.affect(name);
    for (const id of uses ?? []) this.types.add(id);
    if (role !== "live") return;
    // It can repeat another assignment of the top.
    for (const [i, part] of this.kept[k]?.entries() ?? [])
      if (part?.role === "live") this.replace(k, i);
  }
  private replace(k: number, i: number) {
    const kept = this.kept[k],
      part = kept?.[i];
    if (!kept || !part || this.room <= 0) return;
    kept[i] = undefined;
    this.change(k, part);
    this.add(k, i);
  }
  private add(k: number, i: number) {
    const segment = this.segments[k],
      item = segment?.items[i];
    if (!segment || !item || this.room <= 0) return;
    this.take(k, i);
    const { tops } = this.old;
    const nodes = nodesAt(segment.unit.outline.text, startOf(segment, i), item);
    this.change(k, partOf(item.id, nodes, { isRoot: segment.isRoot, tops }));
  }
  /** Finds the statements that have an affected name. */
  private spread() {
    const names = new Set(this.queue),
      found = this.segments.map(() => new Set<number>());
    let count = 0;
    this.queue = [];
    const { top } = this.old,
      last = this.segments.length - 1,
      body = this.segments[last];
    const add = (k: number, i: number) => {
      if (!this.kept[k]?.[i] || found[k]?.has(i)) return;
      found[k]?.add(i);
      if (++count > this.room) this.giveUp();
    };
    const note = (k: number, segment: Segment, i: number, offset: number) => {
      // A statement can follow a brace that belongs to nothing.
      const isFirst = offset === startOf(segment, i);
      if (isFirst || !isInstanceName(segment.unit.outline.text, offset)) add(k, i);
    };
    for (const [k, segment] of this.segments.entries()) {
      for (const [i, part] of this.kept[k]?.entries() ?? [])
        if (part && this.isNamed(segment, i, part, names)) add(k, i);
      if (!segment.isRoot) continue;
      const { text } = segment.unit.outline;
      for (const offset of placesOf(text, names)) {
        if (this.room <= 0) return;
        const i = indexAt(segment, offset);
        const inTop = segment.items[i]?.id === top.id;
        if (!inTop) note(k, segment, i, offset);
        else if (body && this.isInBody(offset)) note(last, body, indexAt(body, offset), offset);
      }
    }
    for (const [k, indices] of found.entries()) for (const i of indices) this.replace(k, i);
  }
  /** Whether a statement declares one of the names, or is malformed and has one of them. */
  private isNamed(segment: Segment, i: number, part: Part, names: ReadonlySet<string>) {
    const { length = 0, faulty, id } = segment.items[i] ?? {};
    if (id === this.old.top.id) return false;
    if (part.names.some((name) => names.has(name))) return true;
    if (!faulty) return false;
    const start = startOf(segment, i);
    return !placesOf(segment.unit.outline.text.slice(start, start + length), names).next().done;
  }
  private isInBody(offset: number) {
    const body = this.segments.at(-1);
    const top = body?.unit.outline.items.find(({ id }) => id === this.old.top.id)?.body;
    return body && top && offset >= body.base + top.start && offset < body.base + top.end;
  }
  /** Adds the statements that the ones to elaborate need, and the ones that change these. */
  private select() {
    for (let size = -1; size !== this.room && this.room > 0;) {
      size = this.room;
      for (const k of this.kept.keys()) this.joinNeeded(k);
    }
  }
  private joinNeeded(k: number) {
    for (const [i, part] of this.kept[k]?.entries() ?? [])
      if (part && this.isNeeded(part)) this.join(k, i);
  }
  private isNeeded({ role, names, writes }: Part) {
    if (role === "fixed" || role === "live") return true;
    if (names.some((name) => this.wanted.has(name))) return true;
    if (writes) for (const name of writes) if (this.present.has(name)) return true;
    return false;
  }
  private join(k: number, i: number) {
    if (this.live[k]?.has(i)) return;
    this.take(k, i);
    for (const name of this.kept[k]?.[i]?.names ?? []) this.present.add(name);
  }
  /**
   * The statement of a type gives messages of its own only while the type has no instance. So it is
   * affected if the last instance or the first one can be in an affected statement.
   */
  private dropUnusedTypes() {
    const used = new Set<string>(),
      unused: [number, number][] = [];
    const note = (part?: Part) => part?.uses?.forEach((id) => used.add(id));
    for (const parts of this.kept) parts.forEach(note);
    for (const [k, parts] of this.kept.entries())
      for (const [i, part] of parts.entries()) {
        if (part?.role !== "type" || used.has(part.id)) continue;
        if (this.types.has(part.id) || this.live[k]?.has(i)) unused.push([k, i]);
      }
    for (const [k, i] of unused) this.replace(k, i);
    return unused.length > 0;
  }
}
export function select(old: Attributed, segments: readonly Segment[], configuration: string) {
  return new Finder(old, segments, configuration).find();
}
