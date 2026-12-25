const ignored = new Set([
  "begin_keywords",
  "end_keywords",
  "celldefine",
  "endcelldefine",
  "default_nettype",
  "nounconnected_drive",
  "nounconnecteddrive",
  "pragma",
  "resetall",
  "timescale",
  "unconnected_drive",
  "unconnecteded_drive",
]);
export const directives = new Set([
  "define",
  "undef",
  "ifdef",
  "ifndef",
  "if",
  "elsif",
  "else",
  "endif",
  "include",
  "line",
  ...ignored,
]);
const identifier = /[a-zA-Z_][a-zA-Z_0-9$]*/y;
const plainIdentifier = /[a-zA-Z_][a-zA-Z_0-9]*/y;
const space = /\s*/y;
function matchAt(pattern: RegExp, text: string, start: number): string {
  pattern.lastIndex = start;
  return pattern.exec(text)?.[0] ?? "";
}
/** Returns an empty string if no macro name starts there. */
export const identifierAt = (text: string, start: number) => matchAt(identifier, text, start);
export const afterSpace = (text: string, start: number) =>
  start + matchAt(space, text, start).length;
export const escapedEnd = (text: string, start: number) =>
  start + 1 + matchAt(plainIdentifier, text, start + 1).length;

const newline = /[\r\n]/g;
export function newlineAt(text: string, start: number): number {
  newline.lastIndex = start;
  return newline.exec(text)?.index ?? -1;
}
export function afterNewline(text: string, position: number): number {
  return position >= text.length
    ? position
    : position + (text.startsWith("\r\n", position) ? 2 : 1);
}

const closers = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
export function scanMacroArguments(
  text: string,
  start: number,
): { values?: string[]; end: number } {
  const values: string[] = [];
  const stack = [")"];
  let from = start + 1;
  for (let i = from; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"') {
      i = quotedEnd(text, i) - 1;
      continue;
    }
    if (text.startsWith("//", i)) {
      const end = newlineAt(text, i);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    const closer = closers.get(char);
    if (closer) stack.push(closer);
    else if (")]}".includes(char)) {
      if (stack.pop() !== char) return { end: i };
      if (stack.length === 0) {
        values.push(text.slice(from, i).trim());
        return { values, end: i + 1 };
      }
    } else if (char === "," && stack.length === 1) {
      values.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  return { end: text.length };
}
export function quotedEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') return i + 1;
  }
  return text.length;
}
export function withoutLineComments(text: string, removeBlock = false): string {
  let output = "";
  for (let i = 0; i < text.length;) {
    if (text[i] === '"') {
      const end = quotedEnd(text, i);
      output += text.slice(i, end);
      i = end;
    } else if (text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2);
      const end = close < 0 ? text.length : close + 2;
      output += removeBlock && close >= 0 ? " " : text.slice(i, end);
      i = end;
    } else if (text.startsWith("//", i)) {
      const end = newlineAt(text, i);
      if (end < 0) break;
      output += "\n";
      i = end + 1;
    } else output += text.charAt(i++);
  }
  return output;
}
const argumentName = /[ \t]*[a-zA-Z_][a-zA-Z_0-9$]*/y;
const named = new Set(["ifdef", "ifndef", "elsif", "undef"]);
const bare = new Set(["else", "endif", "resetall", "celldefine", "endcelldefine", "end_keywords"]);
export function directiveEnd(text: string, start: number, name: string): number {
  if (named.has(name)) return start + matchAt(argumentName, text, start).length;
  if (bare.has(name)) return start;
  let end = newlineAt(text, start);
  while (name === "define" && end > start && text[end - 1] === "\\")
    end = newlineAt(text, afterNewline(text, end));
  return end < 0 ? text.length : end;
}
export function directiveText(text: string, start: number, end: number, name: string) {
  if (named.has(name) || bare.has(name))
    return { raw: "", argument: text.slice(start, end).trim() };
  const raw = text
    .slice(start, end)
    .replace(/\\(?:\r\n|\r|\n)/g, "\n")
    .replace(/\r$/, "");
  const argument = withoutLineComments(raw, true).trim();
  return { raw, argument };
}
