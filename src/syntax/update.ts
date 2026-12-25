import { countLeading, type Limits } from "../source/index.js";
import type { ComponentNode } from "./types.js";
import { Kind, findClose, tokenize, type Open, type TokenList } from "./lexer.js";
import { marksOf } from "./marks.js";
import {
  balanceOf,
  depthLimit,
  diagnosticsOf,
  readOutline,
  rename,
  type Outline,
} from "./outline.js";
import { MOST_ERRORS } from "./definition.js";
import { CLOSE, SEMI } from "./reader.js";
import {
  LONGEST_INDENTATION,
  StatementReader,
  indentation,
  linesUp,
  nodesOf,
  type Body,
  type Statement,
  type Statements,
} from "./statements.js";

/** The part of a text that differs from an earlier text. */
interface Damage {
  readonly start: number;
  readonly oldEnd: number;
  readonly newEnd: number;
}
const CHUNK = 8192;
/** The length of the longest common start, or end, of two texts. */
function common(a: string, b: string, limit: number, atEnd: boolean) {
  const part = (text: string, from: number, size: number) =>
    atEnd
      ? text.slice(text.length - from - size, text.length - from)
      : text.slice(from, from + size);
  let same = 0;
  for (let size = CHUNK; size; size = Math.floor(size / 2))
    while (same + size <= limit && part(a, same, size) === part(b, same, size)) same += size;
  return same;
}
function damageOf(old: string, text: string): Damage {
  const shorter = Math.min(old.length, text.length);
  const start = common(old, text, shorter, false);
  const kept = common(old, text, shorter - start, true);
  return { start, oldEnd: old.length - kept, newEnd: text.length - kept };
}
/** Makes a copy that does not keep the whole text in memory, as a slice does. */
function detached(text: string, start: number, end: number) {
  const parts: string[] = [];
  for (let i = start; i < end; i += CHUNK) {
    const codes = Array.from({ length: Math.min(CHUNK, end - i) }, (_, k) =>
      text.charCodeAt(i + k),
    );
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join("");
}

/** A list of statements around the damage. Offsets count from the start of the old text. */
interface Level {
  readonly statements: Statements;
  /** What `starts` counts from. */
  readonly base: number;
  readonly start: number;
  readonly end: number;
  /** The place in the outer list of the statement that has this body. */
  readonly index: number;
}
function levelsAround(outline: Outline, { start, oldEnd }: Damage) {
  const levels: Level[] = [
    { statements: outline, base: 0, start: 0, end: outline.text.length, index: -1 },
  ];
  for (let level = levels[0]; level;) {
    const { statements, base }: Level = level;
    const index = countLeading(statements.starts, (offset) => base + offset <= start) - 1;
    const item = statements.items[index],
      body = item?.body;
    const origin = base + (statements.starts[index] ?? 0);
    if (!item || !body || !item.settled) break;
    if (start < origin + body.start || oldEnd > origin + body.end) break;
    level = {
      statements: body,
      base: origin,
      start: origin + body.start,
      end: origin + body.end,
      index,
    };
    levels.push(level);
  }
  return levels;
}
/** The statements from `first` up to `last` in one list, and the text to read in their place. */
interface Window {
  readonly first: number;
  readonly last: number;
  readonly start: number;
  readonly oldEnd: number;
  readonly newEnd: number;
}
function windowAt({ statements, base, start, end }: Level, damage: Damage, margin: number): Window {
  const { items, starts } = statements;
  const endOf = (i: number) => base + (starts[i] ?? 0) + (items[i]?.length ?? 0);
  let first = countLeading(starts, (offset) => base + offset < damage.start);
  while (first > 0 && (endOf(first - 1) > damage.start || !items[first - 1]?.settled)) first--;
  const after = countLeading(starts, (offset) => base + offset < damage.oldEnd);
  const last = Math.min(items.length, Math.max(after, first) + margin);
  const oldEnd = last < items.length ? base + (starts[last] ?? 0) : end;
  return {
    first,
    last,
    start: first > 0 ? endOf(first - 1) : start,
    oldEnd,
    newEnd: oldEnd + damage.newEnd - damage.oldEnd,
  };
}
/** False if the last token or comment could go on in the text after it. */
function endsCleanly({ kinds, ends, length, comments, invalid, text }: TokenList) {
  const kind = kinds[length - 1];
  if (ends[length - 1] === text.length && kind !== SEMI && kind !== CLOSE) return false;
  if (invalid.at(-1)?.end === text.length) return false;
  const comment = comments.at(-1);
  return comment?.end !== text.length || text.startsWith("/*", comment.start);
}
function sum(
  items: readonly Statement[],
  key: "balance" | "skipped",
  first = 0,
  last = items.length,
) {
  let total = 0;
  for (let i = first; i < last; i++) total += items[i]?.[key] ?? 0;
  return total;
}
/** False if a body ends at a `}` that a source with too many of them would skip. */
function closesLineUp(text: string, { items, starts }: Statements, base: number): boolean {
  return items.every(({ body }, i) => {
    if (!body) return true;
    const start = base + (starts[i] ?? 0);
    const inside = closesLineUp(text, body, start);
    return inside && linesUp(text, start + body.end, indentation(text, start));
  });
}

type Attempt = Outline | "more" | "outer" | "all";
class Update {
  constructor(
    private readonly old: Outline,
    private readonly text: string,
    private readonly levels: readonly Level[],
    private readonly damage: Damage,
  ) {}
  /** Reads a window again. Returns what else to read if the window is too small. */
  attempt(depth: number, window: Window): Attempt {
    const { old, text } = this,
      level = this.levels[depth];
    if (!level) return "all";
    const { items } = level.statements;
    // The `}` after the body shows whether the window has the whole rest of it.
    const closes = depth > 0 && window.last === items.length;
    const context = Math.max(0, window.start - LONGEST_INDENTATION - 1);
    const local = detached(text, context, window.newEnd + (closes ? 1 : 0));
    const tokens = tokenize(local, window.start - context, this.quoteLimit(window) - context);
    const open = this.openAfter(tokens, window, context);
    if (!open) return "all";
    const atEnd = depth === 0 && window.last === items.length;
    if (closes && tokens.kinds[tokens.length - 1] !== CLOSE) return "outer";
    if (!closes && !atEnd && !endsCleanly(tokens)) return "more";

    const read = balanceOf(tokens) + (closes ? 1 : 0);
    const balance = old.balance + read - sum(items, "balance", window.first, window.last);
    const place = { documentId: rename(), origin: 0 };
    const reader = new StatementReader(tokens, place, marksOf(tokens), {
      balance,
      rename,
      depthLimit: old.depthLimit,
      frozen: false,
      level: depth,
      skipped: this.skippedBefore(depth, window.first),
    });
    const indent = depth > 0 ? indentation(text, level.base) : undefined;
    const statements = reader.statements(depth > 0, indent);
    if (reader.blocked || reader.stopped) return "all";
    if (reader.position < tokens.length - (closes ? 1 : 0)) return "outer";
    if (reader.exhausted && !atEnd) return closes ? "outer" : "more";
    if (this.isStale(depth, window, balance, statements.items)) return "all";
    return this.replace(depth, window, statements, context - level.base, {
      balance,
      open,
    });
  }
  private moved(offset: number) {
    const { start, oldEnd, newEnd } = this.damage;
    return offset < start ? offset : offset + newEnd - oldEnd;
  }
  /** Where the search for the end of a string before the window stopped. */
  private quoteLimit({ start }: Window) {
    let limit = -1;
    for (const { start: from, close, until } of this.old.open)
      if (from < start && close === '"') limit = until;
    return this.moved(limit);
  }
  /**
   * The strings and comments without an end in the new text. Returns undefined if the edit can change
   * one of them outside the window, or the tokens after the window.
   */
  private openAfter(tokens: TokenList, window: Window, context: number): Open[] | undefined {
    const { old, text } = this,
      { start, oldEnd, newEnd } = window;
    const move = (open: Open) => ({
      ...open,
      start: this.moved(open.start),
      until: this.moved(open.until),
    });
    for (let i = 0; i < tokens.length; i++) if (tokens.kinds[i] === Kind.BrokenPerl) return;
    const before: Open[] = [];
    for (const open of old.open) {
      if (open.start >= start) break;
      if (this.touches(open)) return;
      before.push(move(open));
    }
    const inside: Open[] = [];
    for (const open of tokens.open) {
      const absolute = { start: open.start + context, close: open.close };
      if (open.until < tokens.text.length) {
        inside.push({ ...absolute, until: open.until + context });
        continue;
      }
      const { closed, until } = findClose(text, absolute);
      if (closed) return;
      inside.push({ ...absolute, until });
    }
    const after = old.open.filter((open) => open.start >= oldEnd).map(move);
    const limits = [...old.open.filter((open) => open.start < oldEnd).map(move), ...inside];
    // A quote between the window and such a limit would be read in another way than before.
    for (const { close, until } of limits)
      if (close === '"' && until > newEnd && text.slice(newEnd, until).includes(close)) return;
    return [...before, ...inside, ...after];
  }
  /** Whether the edit can change where the search for the end of a string or comment stops. */
  private touches({ until, close }: Open) {
    const { old, text, damage } = this;
    // The character after a quote tells if it ends a string.
    if (until + 1 < damage.start) return false;
    if (until <= damage.oldEnd + 1 && until < old.text.length) return true;
    const changed =
      old.text.slice(damage.start - 1, damage.oldEnd + 1) +
      text.slice(damage.start - 1, damage.newEnd + 1);
    return close === "*/" ? /[*/]/.test(changed) : /["\\\r\n]/.test(changed);
  }
  private skippedBefore(depth: number, first: number) {
    if (this.old.balance >= 0) return 0;
    let total = 0;
    for (const [i, { statements }] of this.levels.entries()) {
      const last = i === depth ? first : (this.levels[i + 1]?.index ?? 0);
      if (i <= depth) total += sum(statements.items, "skipped", 0, last);
    }
    return total;
  }
  /** Whether a statement outside the window was read for another number of `{` and `}`. */
  private isStale(depth: number, window: Window, balance: number, read: readonly Statement[]) {
    const { old, text, levels } = this;
    const items = levels[depth]?.statements.items ?? [];
    if (
      balance > 0 === old.balance > 0 &&
      Math.max(0, -balance) === Math.max(0, -old.balance) &&
      sum(read, "skipped") === sum(items, "skipped", window.first, window.last)
    )
      return false;
    const shift = window.newEnd - window.oldEnd;
    for (const [i, level] of levels.slice(0, depth + 1).entries()) {
      const from = i === depth ? window.first : (levels[i + 1]?.index ?? 0),
        to = i === depth ? window.last : from + 1;
      const { items, starts } = level.statements;
      if (items.some((item, k) => item.dependent && (k < from || k >= to))) return true;
      if (balance >= 0) continue;
      const before = { items: items.slice(0, from), starts };
      const after = { items: items.slice(to), starts: starts.slice(to) };
      if (!closesLineUp(text, before, level.base)) return true;
      if (!closesLineUp(text, after, level.base + shift)) return true;
      if (i > 0 && !linesUp(text, level.end + shift, indentation(text, level.base))) return true;
    }
    return false;
  }
  private replace(
    depth: number,
    window: Window,
    read: Statements,
    offset: number,
    state: Pick<Outline, "balance" | "open">,
  ): Outline {
    const { old, text, levels } = this;
    const shift = window.newEnd - window.oldEnd;
    let { first, last } = window,
      items = read.items,
      starts: readonly number[] = read.starts.map((start) => start + offset);
    for (let i = depth; ; i--) {
      const { statements, index } = levels[i] ?? { statements: old, index: -1 };
      const list: Statements = {
        items: [...statements.items.slice(0, first), ...items, ...statements.items.slice(last)],
        starts: [
          ...statements.starts.slice(0, first),
          ...starts,
          ...statements.starts.slice(last).map((start) => start + shift),
        ],
      };
      const outer = levels[i - 1]?.statements,
        owner = outer?.items[index];
      if (!outer || !owner?.body) return { ...old, ...state, ...list, text, blocked: false };
      const body = { ...list, start: owner.body.start, end: owner.body.end + shift };
      items = [withBody(owner, body, shift)];
      starts = [outer.starts[index] ?? 0];
      first = index;
      last = index + 1;
    }
  }
}
function withBody(owner: Statement, body: Body, shift: number): Statement {
  const { items } = body,
    before = owner.body?.items ?? [];
  const faulty = owner.diagnostics.length > 0 || items.some((item) => item.faulty);
  const nodes = nodesOf(items);
  const resize = (node: ComponentNode): ComponentNode => ({
    ...node,
    range: { ...node.range, end: node.range.end + shift },
    bodyRange: node.bodyRange && { ...node.bodyRange, end: node.bodyRange.end + shift },
    body: nodes,
    children: node.instances.length ? nodes.concat(node.instances) : nodes,
    recovered: faulty,
  });
  return {
    ...owner,
    length: owner.length + shift,
    nodes: owner.nodes.map((node) => (node.kind === "component" ? resize(node) : node)),
    body,
    faulty,
    balance: owner.balance + sum(items, "balance") - sum(before, "balance"),
    skipped: owner.skipped + sum(items, "skipped") - sum(before, "skipped"),
    dependent: items.some((item) => item.dependent),
  };
}
function countErrors(items: readonly Statement[]) {
  return diagnosticsOf(items).filter(({ code }) => code === "syntax.parse").length;
}
/** Reads a new text. Each statement that an edit cannot change stays the same object. */
export function updateOutline(old: Outline, text: string, limits: Partial<Limits> = {}): Outline {
  if (text === old.text && old.depthLimit === depthLimit(limits)) return old;
  if (old.blocked || old.stopped || old.depthLimit !== depthLimit(limits))
    return readOutline(text, limits);
  const damage = damageOf(old.text, text);
  const levels = levelsAround(old, damage);
  const update = new Update(old, text, levels, damage);
  for (const [i, level] of [...levels.entries()].reverse()) {
    for (let margin = 0; ; margin = margin * 2 + 1) {
      const window = windowAt(level, damage, margin);
      const result = update.attempt(i, window);
      if (typeof result === "object")
        return countErrors(result.items) < MOST_ERRORS ? result : readOutline(text, limits);
      if (result === "all") return readOutline(text, limits);
      if (result === "outer" || window.last === level.statements.items.length) break;
    }
  }
  return readOutline(text, limits);
}
