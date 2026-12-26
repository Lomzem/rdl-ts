import { countLeading, type SourceRange } from "../source/index.js";
import type { Outline } from "./outline.js";
import type { Statement, Statements } from "./statements.js";
import { nodesAt } from "./nodes.js";
import { walkSyntax } from "./parse.js";

type Span = Pick<SourceRange, "start" | "end">;
/** An enum with its offsets. */
export interface PlacedEnum extends Span {
  readonly name: string;
  readonly nameAt: Span;
}
interface Found {
  readonly item: Statement;
  readonly start: number;
}
/** The statement without a body of its own at an offset, and where it starts. */
function statementAt({ items, starts }: Statements, offset: number, base = 0): Found | undefined {
  const i = countLeading(starts, (start) => base + start <= offset) - 1;
  const item = items[i],
    start = base + (starts[i] ?? 0);
  if (!item || offset >= start + item.length) return;
  return item.body ? statementAt(item.body, offset, start) : { item, start };
}
/** The enums of each statement that had the word, because most statements are in the next text too. */
const known = new WeakMap<Statement, readonly PlacedEnum[]>();
/** The offsets count from the start of the statement. */
function enumsOf(item: Statement, text: string, start: number) {
  let enums = known.get(item);
  if (!enums) {
    const found: PlacedEnum[] = [];
    for (const node of walkSyntax(nodesAt(text, start, item)))
      if (node.kind === "enum" && node.nameRange)
        found.push({ name: node.name, nameAt: node.nameRange, ...node.range });
    enums = found;
    known.set(item, enums);
  }
  return enums;
}
/**
 * All enums of a source, in its order. Reads only the statements that contain the word, because to
 * read every statement again takes much longer.
 */
export function enumsIn(outline: Outline): readonly PlacedEnum[] {
  const { text, blocked } = outline,
    found: PlacedEnum[] = [];
  let end = 0;
  for (const { index } of blocked ? [] : text.matchAll(/\benum\b/g)) {
    const statement = index < end ? undefined : statementAt(outline, index);
    if (!statement) continue;
    const { item, start } = statement;
    end = start + item.length;
    const placed = (range: Span) => ({ start: start + range.start, end: start + range.end });
    for (const { name, nameAt, ...range } of enumsOf(item, text, start))
      found.push({ name, nameAt: placed(nameAt), ...placed(range) });
  }
  return found;
}
