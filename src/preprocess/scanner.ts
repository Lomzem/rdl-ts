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
export const identifier = /^[a-zA-Z_][a-zA-Z_0-9$]*/;

export function newlineAt(text: string, start: number): number {
  for (let i = start; i < text.length; i++) if (text[i] === "\r" || text[i] === "\n") return i;
  return -1;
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
): { values: string[]; end: number } | undefined {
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
      if (end < 0) return undefined;
      i = end;
      continue;
    }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return undefined;
      i = end + 1;
      continue;
    }
    const closer = closers.get(char);
    if (closer) stack.push(closer);
    else if (")]}".includes(char)) {
      if (stack.pop() !== char) return undefined;
      if (stack.length === 0) {
        values.push(text.slice(from, i).trim());
        return { values, end: i + 1 };
      }
    } else if (char === "," && stack.length === 1) {
      values.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  return undefined;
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
export function directiveText(text: string, i: number, name: string) {
  let end = newlineAt(text, i);
  if (end < 0) end = text.length;
  if (name === "define")
    while (end < text.length && /\\\r?$/.test(text.slice(i, end))) {
      const next = newlineAt(text, afterNewline(text, end));
      end = next < 0 ? text.length : next;
    }
  if (["ifdef", "ifndef", "elsif", "undef"].includes(name)) {
    const argumentToken = /^[ \t]*[a-zA-Z_][a-zA-Z_0-9$]*/.exec(text.slice(i, end));
    end = i + (argumentToken?.[0].length ?? 0);
  } else if (
    ["else", "endif", "resetall", "celldefine", "endcelldefine", "end_keywords"].includes(name)
  )
    end = i;
  const raw = text
    .slice(i, end)
    .replace(/\\(?:\r\n|\r|\n)/g, "\n")
    .replace(/\r$/, "");
  const argument = withoutLineComments(raw, true).trim();
  return { end, raw, argument };
}
