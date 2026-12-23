import { createToken, Lexer, type TokenType } from "chevrotain";
function punctuation() {
  const symbols = new Map<string, TokenType>();
  function symbol(image: string, name: string): TokenType {
    const token = createToken({ name, pattern: image });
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
function keywords(Word: TokenType, Identifier: TokenType) {
  const words = new Map<string, TokenType>();
  function keyword(name: string): TokenType {
    const token = createToken({
      name: `K_${name}`,
      pattern: name,
      longer_alt: Identifier,
      categories: Word,
    });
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
  for (const name of reservedWords()) keyword(name);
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
  const Word = createToken({ name: "Word", pattern: Lexer.NA });
  const Identifier = createToken({
    name: "Identifier",
    pattern: /\\?[a-zA-Z_][a-zA-Z_0-9]*/,
    categories: Word,
  });
  const reserved = keywords(Word, Identifier),
    punct = punctuation();
  const { words } = reserved,
    { symbols } = punct;
  const Space = createToken({ name: "Space", pattern: /\s+/, group: "trivia", line_breaks: true });
  const CommentToken = createToken({
    name: "Comment",
    pattern: /\/\/[^\r\n]*|\/\*[\s\S]*?\*\//,
    group: "comments",
    line_breaks: true,
  });
  const BrokenComment = createToken({
    name: "BrokenComment",
    pattern: /\/\*[\s\S]*/,
    group: "invalid",
    line_breaks: true,
  });
  const Perl = createToken({ name: "Perl", pattern: /<%[\s\S]*?%>/, line_breaks: true });
  const BrokenPerl = createToken({ name: "BrokenPerl", pattern: /<%[\s\S]*/, line_breaks: true });
  const Directive = createToken({
    name: "Directive",
    pattern:
      /`(?:define|undef|ifdef|ifndef|elsif|else|endif|include|line|if|begin_keywords|celldefine|default_nettype|end_keywords|endcelldefine|nounconnected_drive|pragma|resetall|timescale|unconnected_drive)\b(?:\\\r?\n|[^\r\n])*/,
    line_breaks: true,
  });
  const Macro = createToken({ name: "Macro", pattern: /`[a-zA-Z_][a-zA-Z_0-9]*/ });
  const StringToken = createToken({
    name: "StringLiteral",
    pattern: /"(?:\\[\s\S]|[^"\\])*"/,
    line_breaks: true,
  });
  const BrokenString = createToken({
    name: "BrokenString",
    pattern: /"(?:\\[\s\S]|[^"\\])*/,
    group: "invalid",
    line_breaks: true,
  });
  const NumberToken = createToken({
    name: "NumberLiteral",
    pattern:
      /(?:[0-9]+'[bB][01][01_]*|[0-9]+'[dD][0-9][0-9_]*|[0-9]+'[hH][0-9a-fA-F][0-9a-fA-F_]*|0[xX][0-9a-fA-F][0-9a-fA-F_]*|0[bB][01][01_]*|[0-9][0-9_]*)/,
  });
  const InvalidOperator = createToken({
    name: "InvalidOperator",
    pattern: /(?:<<<|>>>|===|!==|==\?|!=\?|\+\+|--)/,
    group: "invalid",
  });
  const Invalid = createToken({
    name: "Invalid",
    pattern: /[^]/,
    group: "invalid",
    line_breaks: true,
  });
  const vocabulary = [
    Word,
    Space,
    CommentToken,
    BrokenComment,
    Perl,
    BrokenPerl,
    Directive,
    Macro,
    StringToken,
    BrokenString,
    NumberToken,
    ...words.values(),
    Identifier,
    InvalidOperator,
    ...symbols.values(),
    Invalid,
  ];
  const lexer = new Lexer(vocabulary, { positionTracking: "full" });
  const { Addrmap, Regfile, Reg, Field, Mem, Signal } = reserved;
  const components = [Addrmap, Regfile, Reg, Field, Mem, Signal];
  const opaque = [Perl, BrokenPerl, Directive, Macro];
  return {
    ...reserved,
    ...punct,
    Word,
    Identifier,
    NumberToken,
    StringToken,
    Macro,
    Perl,
    BrokenPerl,
    vocabulary,
    lexer,
    components,
    opaque,
  };
}
let cached: ReturnType<typeof build> | undefined;
export function vocabulary() {
  return (cached ??= build());
}

function reservedWords() {
  return [
    "all",
    "component",
    "componentwidth",
    "type",
    "boolean",
    "bit",
    "longint",
    "number",
    "string",
    "ref",
    "accesstype",
    "addressingtype",
    "onreadtype",
    "onwritetype",
    "precedencetype",
    "encode",
    "true",
    "false",
    "hw",
    "sw",
    "this",
    "inside",
    "alternate",
    "byte",
    "int",
    "real",
    "shortint",
    "shortreal",
    "signed",
    "with",
    "within",
    "r",
    "w",
    "rw",
    "wr",
    "rw1",
    "w1",
    "na",
    "rclr",
    "rset",
    "ruser",
    "woset",
    "woclr",
    "wot",
    "wzs",
    "wzc",
    "wzt",
    "wclr",
    "wset",
    "wuser",
    "compact",
    "regalign",
    "fullalign",
  ];
}
