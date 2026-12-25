import { test, expect } from "bun:test";
import { Random } from "../../scripts/random.js";
import type { Limits } from "../../src/index.js";
import {
  dropNodes,
  nodesAt,
  readOutline,
  shellOf,
  updateOutline,
  type Outline,
  type Statement,
  type Statements,
} from "../../src/syntax/index.js";

const PIECES = [
  ..."; { } } { } }; \" // /* */ ' ( ) ` = 1 x <% %> external alias [2]".split(" "),
  "\n",
  "\r",
  "\n    ",
  "  ",
  '"x"',
  '"a\nb"',
  '\\"',
  '// "\n',
  "/* z */",
  "<% a %>",
  "} x;",
  "a.b->c=1;",
  "reg {",
  "regfile {",
  "addrmap {",
  "mem {",
  "field {",
  "property p {",
  "reg #(longint P=1) {",
];
const WHOLE = [
  "field {} g;",
  "default sw=r;",
  'desc="q";',
  "reg A {field {} f;};",
  "reg {field {} f;} a;",
  "enum E {x;};",
  "signal {} s;",
  "A y;",
];
const HEADS = ["addrmap", "regfile", "reg", "addrmap top"];
/** Pieces that change the meaning of each other. */
const THEMES: readonly (readonly string[])[] = [
  PIECES,
  ["}", "} x;", "};", "}\n", "\n  }", " ", "  ", "\n"],
  ["{", "}", "};", "reg {", "regfile {", "\n"],
  ['"', '"', '"x"', '"a\nb"', '\\"', '\n\\"', 'x\\"y;\n', "\n", ";"],
  ["/*", "*/", "//", "/* z */", "\n", "<%", "%>"],
];
class Text extends Random {
  readonly errors: number;
  readonly pieces: readonly string[];
  constructor(seed: number) {
    super(seed);
    this.errors = this.pick([3, 6, 12, 36]) ?? 3;
    this.pieces = THEMES[seed % THEMES.length] ?? PIECES;
  }
  block(level = 0): string {
    const indent = "  ".repeat(level) + (this.chance(12) ? " " : "");
    let text = "";
    for (let i = this.below(4) + 1; i > 0; i--) {
      if (this.chance(this.errors)) text += indent + this.pick(this.pieces) + "\n";
      else if (level < 4 && this.chance(3))
        text += `${indent}${this.pick(HEADS)} {\n${this.block(level + 1)}${this.chance(8) ? "" : indent}}${this.pick([" x;", ";"])}\n`;
      else text += indent + this.pick(WHOLE) + "\n";
    }
    return text;
  }
  /** Changes a few characters, mostly at a place where a statement can begin or end. */
  edit(text: string) {
    const borders = [...text.matchAll(/[{};"\n]|\/\*|\*\//g)].map(({ index }) => index);
    const border = this.chance(2) ? this.pick(borders) : undefined;
    const at = border === undefined ? this.below(text.length + 1) : border + this.below(2);
    const removed = this.chance(2) ? (this.pick([1, 1, 2, 3, 6, 20]) ?? 0) : 0;
    const added = removed && this.chance(2) ? "" : this.pick(this.chance(3) ? WHOLE : this.pieces);
    return (text.slice(0, at) + added + text.slice(at + removed)).slice(0, 1500);
  }
}
/** Gives the ranges of a statement the same names in each reading. */
function named(value: unknown, { id, tail }: Statement) {
  return JSON.stringify(value, (key, item: unknown) => {
    if (key !== "documentId") return item;
    if (item === id) return "own";
    return item === tail ? "tail" : "other";
  });
}
function describe({ items, starts }: Statements, text: string, base = 0): unknown[] {
  return items.map((item, i) => {
    const start = base + (starts[i] ?? 0);
    const { body, length, faulty, settled, balance, skipped, dependent } = item;
    return {
      start,
      length,
      faulty,
      settled,
      balance,
      skipped,
      dependent,
      diagnostics: named(item.diagnostics, item),
      nodes: named(body ? (shellOf(item) ?? null) : nodesAt(text, start, item), item),
      body: body && [body.start, body.end, describe(body, text, start)],
    };
  });
}
const contentOf = ({ balance, blocked, stopped, text, ...outline }: Outline) =>
  JSON.stringify({ balance, blocked, stopped, items: describe(outline, text) });
function firstFault(seeds: readonly number[]) {
  for (const seed of seeds) {
    const random = new Text(seed);
    const limits: Partial<Limits> = random.chance(4) ? { syntaxDepth: 2 + random.below(5) } : {};
    let text = random.block() + random.block(),
      outline = readOutline(text, limits);
    const texts = [text];
    for (let step = 0; step < 40; step++) {
      if (random.chance(2)) dropNodes(outline.items);
      const before = text;
      text = random.chance(6) ? (random.pick(texts.slice(-4)) ?? text) : random.edit(text);
      outline = updateOutline(outline, text, limits);
      const [updated, fresh] = [outline, readOutline(text, limits)].map(contentOf);
      if (updated !== fresh) return { seed, before, text, updated, fresh };
      texts.push(text);
    }
  }
}
test("an outline after an edit is equal to a new one", () => {
  // A quote, an indentation or a `}` in another statement decides the result in the later seeds.
  const seeds = [1, 2, 3, 5, 9, 12, 46, 89, 20430, 50048];
  expect(firstFault(seeds)).toBeUndefined();
}, 60_000);
