import { KEYWORDS, Kind, kindOf, tokenize } from "./lexer.js";
import { CLOSE, LPAREN, OPEN, RPAREN, components, definitions } from "./reader.js";

const keywords: ReadonlySet<string> = new Set(KEYWORDS);
/** The keywords that are also properties (B.8). */
const properties = new Set(["sw", "hw", "rclr", "rset", "woclr", "woset", "encode"]);
/** Whether a text can be the name of a new declaration without an escape. */
export const isName = (text: string) => /^[A-Za-z_]\w*$/.test(text) && !keywords.has(text);
export const isPropertyName = (text: string) => isName(text) || properties.has(text);
/** The offset after the last character before an offset that does not match. */
function skip(text: string, offset: number, pattern: RegExp) {
  let end = offset;
  while (pattern.test(text.charAt(end - 1))) end--;
  return end;
}
/** Whether a statement begins at an offset. The text before it can be a comment. */
function isFirst(text: string, offset: number) {
  const end = skip(text, offset, /\s/);
  if (!end) return true;
  if (!";{}".includes(text.charAt(end - 1))) return false;
  return !text.slice(text.lastIndexOf("\n", end - 1) + 1, end).includes("//");
}
/**
 * Whether a name in a well-formed statement can only be the name of an instance. Such a name follows
 * a `}`, the arguments of a type, or the name of a type on the same line.
 */
export function isInstanceName(text: string, offset: number) {
  const end = skip(text, offset, /[ \t]/),
    last = text.charAt(end - 1);
  if (last === "}" || last === ")") return true;
  const start = skip(text, end, /\w/),
    word = text.slice(start, end);
  if (end === offset || !/^[A-Za-z_]/.test(word) || keywords.has(word)) return false;
  return isFirst(text, start);
}

const COMMA = kindOf(",");
/** The kinds of token that a declared name can follow. */
const leading = new Set([
  ...components.keys(),
  ...definitions,
  Kind.Identifier,
  CLOSE,
  RPAREN,
  COMMA,
]);
/**
 * The names that the text of a malformed statement seems to declare. Names between braces or
 * parentheses belong to its content. A string without an end can hide the rest of the statement.
 */
export function* declaredNames(text: string): Generator<string> {
  const tokens = tokenize(text),
    { kinds, length } = tokens;
  let depth = 0;
  for (let i = 0; i < length; i++) {
    const kind = kinds[i];
    if (kind === OPEN || kind === LPAREN) depth++;
    else if (kind === CLOSE || kind === RPAREN) depth = Math.max(0, depth - 1);
    if (depth || kind !== Kind.Identifier) continue;
    if (kinds[i + 1] === OPEN || (i > 0 && leading.has(kinds[i - 1] ?? 0)))
      yield tokens.image(i).replace("\\", "");
  }
  for (const { start, end } of tokens.invalid)
    if (end - start > 1) yield* declaredNames(text.slice(start + 1, end));
}
