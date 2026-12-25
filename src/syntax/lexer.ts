/** The kinds from 0 up to the first symbol have no fixed image. */
export const Kind = {
  Identifier: 0,
  Number: 1,
  String: 2,
  Perl: 3,
  BrokenPerl: 4,
  Directive: 5,
  Macro: 6,
} as const;
const symbols =
  "-> :: += %= ** << >> <= >= == != && || ~& ~| ~^ ^~ { } ( ) [ ] ; , . : ? ' # @ = + - * / % < > & | ^ ! ~";
const keywords =
  "addrmap regfile reg field mem signal property enum struct abstract constraint external internal alias " +
  "default unsigned posedge negedge bothedge level nonsticky all component type boolean bit longint number " +
  "string ref accesstype addressingtype onreadtype onwritetype precedencetype encode true false hw sw this " +
  "inside alternate byte int real shortint shortreal signed with r w na compact fullalign";
export const KEYWORDS = keywords.split(" ");
export const SYMBOLS = symbols.split(" ");
/** The fixed image of each kind, or an empty string. */
export const IMAGES: readonly string[] = [
  ...Object.keys(Kind).map(() => ""),
  ...SYMBOLS,
  ...KEYWORDS,
];
export const kindOf = (image: string) => IMAGES.indexOf(image);
const FIRST_KEYWORD = kindOf("addrmap");
export const isWord = (kind: number) => kind === Kind.Identifier || kind >= FIRST_KEYWORD;

const IDENTIFIER = 1,
  DIGIT = 2,
  SPACE = 3;
const classes = new Uint8Array(128);
for (const [pattern, value] of [
  [/[A-Za-z_]/, IDENTIFIER],
  [/[0-9]/, DIGIT],
  [/\s/, SPACE],
] as const)
  for (let c = 0; c < 128; c++) if (pattern.test(String.fromCharCode(c))) classes[c] = value;

const HASH = 1024;
const buckets: { image: string; kind: number }[][] = Array.from({ length: HASH }, () => []);
const step = (hash: number, c: number) => (hash * 31 + c) & (HASH - 1);
for (const image of KEYWORDS) {
  let hash = 0;
  for (let i = 0; i < image.length; i++) hash = step(hash, image.charCodeAt(i));
  buckets[hash]?.push({ image, kind: kindOf(image) });
}
const single = new Uint8Array(128),
  double = new Uint8Array(128 * 128);
for (const image of SYMBOLS) {
  const c = image.charCodeAt(0);
  if (image.length === 1) single[c] = kindOf(image);
  else double[c * 128 + image.charCodeAt(1)] = kindOf(image);
}

const number =
  /[0-9]+'(?:[bB][01][01_]*|[dD][0-9][0-9_]*|[hH][0-9a-fA-F][0-9a-fA-F_]*)|0[xX][0-9a-fA-F][0-9a-fA-F_]*|0[bB][01][01_]*|[0-9][0-9_]*/y;
const directive =
  /`(?:define|undef|ifdef|ifndef|elsif|else|endif|include|line|if|begin_keywords|celldefine|default_nettype|end_keywords|endcelldefine|nounconnected_drive|pragma|resetall|timescale|unconnected_drive)\b(?:\\\r?\n|[^\r\n])*/y;
const macro = /`[a-zA-Z_][a-zA-Z_0-9]*/y;
const invalidOperator = /<<<|>>>|===|!==|==\?|!=\?|\+\+|--/y;
const lineEnd = /[\r\n]|$/g;
function matchEnd(pattern: RegExp, text: string, start: number) {
  pattern.lastIndex = start;
  return pattern.test(text) ? pattern.lastIndex : start;
}

export class TokenList {
  readonly kinds: Uint8Array;
  readonly starts: Int32Array;
  readonly ends: Int32Array;
  length = 0;
  readonly comments: { readonly start: number; readonly end: number }[] = [];
  readonly invalid: { readonly start: number; readonly end: number }[] = [];
  /** Where a string or a block comment starts that never ends. Each has its own closing text. */
  readonly open = new Map<string, number>();
  constructor(readonly text: string) {
    this.kinds = new Uint8Array(text.length);
    this.starts = new Int32Array(text.length);
    this.ends = new Int32Array(text.length);
  }
  image(index: number): string {
    return (
      IMAGES[this.kinds[index] ?? 0] || this.text.slice(this.starts[index] ?? 0, this.ends[index])
    );
  }
  push(kind: number, start: number, end: number) {
    this.kinds[this.length] = kind;
    this.starts[this.length] = start;
    this.ends[this.length++] = end;
  }
}

export function tokenize(text: string, from = 0): TokenList {
  const list = new TokenList(text);
  const { length } = text;
  for (let i = from; i < length;) {
    const start = i;
    const c = text.charCodeAt(i);
    const group = c < 128 ? classes[c] : 0;
    if (group === SPACE) i++;
    else if (group === IDENTIFIER) i = word(list, start, start);
    else if (group === DIGIT) {
      do i++;
      while (classes[text.charCodeAt(i)] === DIGIT);
      if (i < length && "'xXbB_".includes(text.charAt(i))) i = matchEnd(number, text, start);
      list.push(Kind.Number, start, i);
    } else i = c < 128 ? symbol(list, start, c) : other(list, start);
  }
  return list;
}
function word(list: TokenList, start: number, from: number) {
  const { text } = list;
  let i = from,
    hash = 0,
    c = text.charCodeAt(i);
  do {
    hash = step(hash, c);
    c = text.charCodeAt(++i);
  } while (c < 128 && (classes[c] === IDENTIFIER || classes[c] === DIGIT));
  let kind: number = Kind.Identifier;
  if (start === from)
    for (const entry of buckets[hash] ?? [])
      if (entry.image.length === i - start && text.startsWith(entry.image, start))
        kind = entry.kind;
  list.push(kind, start, i);
  return i;
}
function other(list: TokenList, start: number) {
  if (!/\s/.test(list.text.charAt(start))) list.invalid.push({ start, end: start + 1 });
  return start + 1;
}
function symbol(list: TokenList, start: number, c: number) {
  const { text } = list;
  const next = start + 1 < text.length ? text.charCodeAt(start + 1) : 0;
  const pair = next < 128 ? (double[c * 128 + next] ?? 0) : 0;
  const kind = pair || (single[c] ?? 0);
  let end = start + (pair ? 2 : 1);
  switch (text.charAt(start)) {
    case "/":
      if (next === 47 || next === 42) return comment(list, start, next === 47);
      break;
    case '"':
      return quoted(list, start);
    case "`":
      return backtick(list, start);
    case "\\":
      if (next < 128 && classes[next] === IDENTIFIER) return word(list, start, start + 1);
      return other(list, start);
    case "<":
      if (next === 37) return perl(list, start);
    // falls through
    case ">":
    case "=":
    case "!":
    case "+":
    case "-":
      if (next !== c && next !== 61) break;
      end = matchEnd(invalidOperator, text, start);
      if (end > start) {
        list.invalid.push({ start, end });
        return end;
      }
      end = start + (pair ? 2 : 1);
  }
  if (!kind) return other(list, start);
  list.push(kind, start, end);
  return end;
}
function comment(list: TokenList, start: number, line: boolean) {
  const { text } = list;
  const close = line || list.open.has("*/") ? -1 : text.indexOf("*/", start + 2);
  if (!line && close < 0) return unterminated(list, start, "*/");
  const end = line ? endOfLine(text, start) : close + 2;
  list.comments.push({ start, end });
  return end;
}
function endOfLine(text: string, start: number) {
  lineEnd.lastIndex = start;
  return lineEnd.exec(text)?.index ?? text.length;
}
/** Limits the damage to one line, so that the statements after it stay as they were. */
function unterminated(list: TokenList, start: number, close: string) {
  const end = endOfLine(list.text, start);
  if (!list.open.has(close)) list.open.set(close, start);
  list.invalid.push({ start, end });
  return end;
}
function quoted(list: TokenList, start: number) {
  const { text } = list;
  if (list.open.has('"')) return unterminated(list, start, '"');
  let i = start + 1;
  for (; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 34) {
      list.push(Kind.String, start, i + 1);
      return i + 1;
    }
    if (c !== 92) continue;
    if (i + 1 === text.length) break;
    i++;
  }
  return unterminated(list, start, '"');
}
function perl(list: TokenList, start: number) {
  const close = list.text.indexOf("%>", start + 2);
  const end = close < 0 ? list.text.length : close + 2;
  list.push(close < 0 ? Kind.BrokenPerl : Kind.Perl, start, end);
  return end;
}
function backtick(list: TokenList, start: number) {
  let end = matchEnd(directive, list.text, start);
  if (end > start) {
    list.push(Kind.Directive, start, end);
    return end;
  }
  end = matchEnd(macro, list.text, start);
  if (end === start) return other(list, start);
  list.push(Kind.Macro, start, end);
  return end;
}
