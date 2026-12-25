import { createToken, Lexer, type IToken, type TokenType } from "chevrotain";
import { IMAGES, KEYWORDS, Kind, type TokenList } from "./lexer.js";

const define = (name: string, ...categories: TokenType[]) =>
  createToken({ name, pattern: Lexer.NA, categories });
function punctuation() {
  const symbols = new Map<string, TokenType>();
  function symbol(image: string, name: string): TokenType {
    const token = define(name);
    symbols.set(image, token);
    return token;
  }
  const Arrow = symbol("->", "Arrow"),
    Scope = symbol("::", "Scope"),
    Stride = symbol("+=", "Stride"),
    Align = symbol("%=", "Align");
  const Power = symbol("**", "Power"),
    ShiftLeft = symbol("<<", "ShiftLeft"),
    ShiftRight = symbol(">>", "ShiftRight"),
    Le = symbol("<=", "Le"),
    Ge = symbol(">=", "Ge"),
    Eq = symbol("==", "Eq"),
    Ne = symbol("!=", "Ne");
  const LogicAnd = symbol("&&", "LogicAnd"),
    LogicOr = symbol("||", "LogicOr"),
    Nand = symbol("~&", "Nand"),
    Nor = symbol("~|", "Nor"),
    Xnor = symbol("~^", "Xnor"),
    XnorAlt = symbol("^~", "XnorAlt");
  const LBrace = symbol("{", "LBrace"),
    RBrace = symbol("}", "RBrace"),
    LParen = symbol("(", "LParen"),
    RParen = symbol(")", "RParen"),
    LBracket = symbol("[", "LBracket"),
    RBracket = symbol("]", "RBracket");
  const Semi = symbol(";", "Semi"),
    Comma = symbol(",", "Comma"),
    Dot = symbol(".", "Dot"),
    Colon = symbol(":", "Colon"),
    Question = symbol("?", "Question"),
    Quote = symbol("'", "Quote"),
    Hash = symbol("#", "Hash"),
    At = symbol("@", "At"),
    Assign = symbol("=", "Assign");
  const Plus = symbol("+", "Plus"),
    Minus = symbol("-", "Minus"),
    Star = symbol("*", "Star"),
    Slash = symbol("/", "Slash"),
    Percent = symbol("%", "Percent"),
    Lt = symbol("<", "Lt"),
    Gt = symbol(">", "Gt"),
    And = symbol("&", "And"),
    Or = symbol("|", "Or"),
    Xor = symbol("^", "Xor"),
    Not = symbol("!", "Not"),
    Tilde = symbol("~", "Tilde");
  return {
    symbols,
    Arrow,
    Scope,
    Stride,
    Align,
    Power,
    ShiftLeft,
    ShiftRight,
    Le,
    Ge,
    Eq,
    Ne,
    LogicAnd,
    LogicOr,
    Nand,
    Nor,
    Xnor,
    XnorAlt,
    LBrace,
    RBrace,
    LParen,
    RParen,
    LBracket,
    RBracket,
    Semi,
    Comma,
    Dot,
    Colon,
    Question,
    Quote,
    Hash,
    At,
    Assign,
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Lt,
    Gt,
    And,
    Or,
    Xor,
    Not,
    Tilde,
  };
}
function keywords(Word: TokenType) {
  const words = new Map<string, TokenType>();
  function keyword(name: string): TokenType {
    const token = define(`K_${name}`, Word);
    words.set(name, token);
    return token;
  }
  const Addrmap = keyword("addrmap"),
    Regfile = keyword("regfile"),
    Reg = keyword("reg"),
    Field = keyword("field"),
    Mem = keyword("mem"),
    Signal = keyword("signal");
  const Property = keyword("property"),
    Enum = keyword("enum"),
    Struct = keyword("struct"),
    Abstract = keyword("abstract"),
    Constraint = keyword("constraint");
  const External = keyword("external"),
    Internal = keyword("internal"),
    Alias = keyword("alias"),
    Default = keyword("default"),
    Unsigned = keyword("unsigned");
  const modifiers = ["posedge", "negedge", "bothedge", "level", "nonsticky"].map(keyword);
  for (const name of KEYWORDS) if (!words.has(name)) keyword(name);
  return {
    words,
    modifiers,
    Addrmap,
    Regfile,
    Reg,
    Field,
    Mem,
    Signal,
    Property,
    Enum,
    Struct,
    Abstract,
    Constraint,
    External,
    Internal,
    Alias,
    Default,
    Unsigned,
  };
}
function build() {
  const Word = define("Word"),
    Identifier = define("Identifier", Word),
    NumberToken = define("NumberLiteral"),
    StringToken = define("StringLiteral"),
    Perl = define("Perl"),
    BrokenPerl = define("BrokenPerl"),
    Directive = define("Directive"),
    Macro = define("Macro");
  const reserved = keywords(Word),
    punct = punctuation();
  const { Addrmap, Regfile, Reg, Field, Mem, Signal } = reserved;
  const classes = {
    [Kind.Identifier]: Identifier,
    [Kind.Number]: NumberToken,
    [Kind.String]: StringToken,
    [Kind.Perl]: Perl,
    [Kind.BrokenPerl]: BrokenPerl,
    [Kind.Directive]: Directive,
    [Kind.Macro]: Macro,
  };
  const byKind = new Map(Object.entries(classes).map(([kind, type]) => [Number(kind), type]));
  for (const [kind, image] of IMAGES.entries()) {
    const type = punct.symbols.get(image) ?? reserved.words.get(image);
    if (type) byKind.set(kind, type);
  }
  const images = new Map(
    [...punct.symbols, ...reserved.words].map(([image, type]) => [type, image]),
  );
  return {
    ...reserved,
    ...punct,
    /** The text of a token that is always the same. */
    imageOf: (type: TokenType) => images.get(type),
    Word,
    Identifier,
    NumberToken,
    StringToken,
    Macro,
    vocabulary: [Word, ...byKind.values()],
    byKind,
    components: [Addrmap, Regfile, Reg, Field, Mem, Signal],
    opaque: [Perl, BrokenPerl, Directive, Macro],
  };
}
let cached: ReturnType<typeof build> | undefined;
export function vocabulary() {
  return (cached ??= build());
}
export function parserInput(tokens: TokenList, first = 0, last = tokens.length - 1): IToken[] {
  const { byKind, Word } = vocabulary();
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const index = first + i;
    const tokenType = byKind.get(tokens.kinds[index] ?? 0) ?? Word;
    return {
      image: tokens.image(index),
      startOffset: tokens.starts[index] ?? 0,
      endOffset: (tokens.ends[index] ?? 0) - 1,
      tokenTypeIdx: tokenType.tokenTypeIdx ?? 0,
      tokenType,
    };
  });
}
