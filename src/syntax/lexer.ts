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
/** All words of Tables 2 and D1. Only an escaped one is a name. */
const keywords =
  "addrmap regfile reg field mem signal property enum struct abstract constraint external internal alias " +
  "default unsigned posedge negedge bothedge level nonsticky all component componentwidth type boolean bit " +
  "longint number string ref accesstype addressingtype onreadtype onwritetype encode true false hw sw this " +
  "inside na r rw rw1 w w1 wr rclr rset ruser wclr woclr woset wot wset wuser wzc wzs wzt compact " +
  "regalign fullalign alternate byte int precedencetype real shortint shortreal signed with within";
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
/** The keywords that are also properties (B.8). */
export const PROPERTY_KEYWORDS = ["sw", "hw", "rclr", "rset", "woclr", "woset", "encode"];
const propertyKinds: ReadonlySet<number> = new Set(PROPERTY_KEYWORDS.map(kindOf));
export const isPropertyKind = (kind: number) => kind === Kind.Identifier || propertyKinds.has(kind);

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

/** A string or a block comment without an end. It takes the rest of its line only. */
export interface Open {
  readonly start: number;
  readonly close: '"' | "*/";
  /** Where a closing text is that belongs to something else, or the end of the source. */
  readonly until: number;
}
/** What can follow a string. A string that goes on in the next line needs this proof of its end. */
const afterString = /[\s;,)}\]=!?:/&|`]/;
/** Finds the end of a string or a block comment, and tells if it is one. */
export function findClose(text: string, { start, close }: Pick<Open, "start" | "close">) {
  if (close === "*/") {
    const at = text.indexOf(close, start + 2);
    return { closed: at >= 0, until: at < 0 ? text.length : at };
  }
  let lines = false;
  for (let i = start + 1; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) lines = true;
    if (c === 34) {
      const closed = !lines || i + 1 === text.length || afterString.test(text.charAt(i + 1));
      return { closed, until: i };
    }
    if (c === 92) i++;
  }
  return { closed: false, until: text.length };
}

export class TokenList {
  readonly kinds: Uint8Array;
  readonly starts: Int32Array;
  readonly ends: Int32Array;
  length = 0;
  readonly comments: { readonly start: number; readonly end: number }[] = [];
  readonly invalid: { readonly start: number; readonly end: number }[] = [];
  readonly open: Open[] = [];
  /** True if no block comment can end after the last one that did not end. */
  endless = false;
  /** `quoteLimit` is where the search for the end of an earlier string stopped. */
  constructor(
    readonly text: string,
    public quoteLimit: number,
  ) {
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

export function tokenize(text: string, from = 0, quoteLimit = 0): TokenList {
  const list = new TokenList(text, quoteLimit);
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
  if (!line) return delimited(list, start, "*/");
  const end = endOfLine(list.text, start);
  list.comments.push({ start, end });
  return end;
}
function endOfLine(text: string, start: number) {
  lineEnd.lastIndex = start;
  return lineEnd.exec(text)?.index ?? text.length;
}
function quoted(list: TokenList, start: number) {
  if (start >= list.quoteLimit) return delimited(list, start, '"');
  return unterminated(list, { start, close: '"', until: list.quoteLimit });
}
function delimited(list: TokenList, start: number, close: Open["close"]) {
  const { closed, until } =
    close === "*/" && list.endless
      ? { closed: false, until: list.text.length }
      : findClose(list.text, { start, close });
  if (!closed) return unterminated(list, { start, close, until });
  const end = until + close.length;
  if (close === "*/") list.comments.push({ start, end });
  else list.push(Kind.String, start, end);
  return end;
}
function unterminated(list: TokenList, open: Open) {
  const { start, close, until } = open;
  const end = endOfLine(list.text, start);
  if (close === '"') list.quoteLimit = until;
  else list.endless = true;
  list.open.push(open);
  list.invalid.push({ start, end });
  return end;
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
