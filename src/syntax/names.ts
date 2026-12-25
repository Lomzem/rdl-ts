import { KEYWORDS } from "./lexer.js";

const keywords: ReadonlySet<string> = new Set(KEYWORDS);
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
