import {
  CstParser,
  defaultParserErrorProvider,
  EOF,
  tokenMatcher,
  type CstNode,
  type IParserErrorMessageProvider,
  type TokenType,
} from "chevrotain";
import { vocabulary as tokens } from "./tokens.js";
/** Returns the offset of the last token in the well-formed item at an offset, or undefined. */
export type ItemReader = (start: number) => number | undefined;
const LONGEST_SEARCH = 2_000;
/** Counts the errors, because the parser recovers from each one slowly and with a deeper call stack. */
class Messages implements IParserErrorMessageProvider {
  left = 0;
  stop?: () => void;
  /** For each message about one missing symbol, that symbol. */
  readonly expected = new Map<string, string>();
  private next() {
    if (--this.left === 0) this.stop?.();
    return defaultParserErrorProvider;
  }
  buildMismatchTokenMessage: IParserErrorMessageProvider["buildMismatchTokenMessage"] = (
    options,
  ) => {
    const message = this.next().buildMismatchTokenMessage(options),
      symbol = tokens().imageOf(options.expected);
    if (symbol) this.expected.set(message, symbol);
    return message;
  };
  buildNotAllInputParsedMessage: IParserErrorMessageProvider["buildNotAllInputParsedMessage"] = (
    options,
  ) => this.next().buildNotAllInputParsedMessage(options);
  buildNoViableAltMessage: IParserErrorMessageProvider["buildNoViableAltMessage"] = (options) =>
    this.next().buildNoViableAltMessage(options);
  buildEarlyExitMessage: IParserErrorMessageProvider["buildEarlyExitMessage"] = (options) =>
    this.next().buildEarlyExitMessage(options);
}
class RdlParser extends CstParser {
  /** Reads well-formed items while this parser recovers from the errors around them. */
  readItem?: ItemReader;
  constructor(
    skipValidations: boolean,
    readonly messages = new Messages(),
  ) {
    super(tokens().vocabulary, {
      errorMessageProvider: messages,
      skipValidations,
      recoveryEnabled: true,
      nodeLocationTracking: "onlyOffset",
      maxLookahead: 3,
    });
    this.performSelfAnalysis();
    messages.stop = () => {
      while (this.LA(1).tokenType !== EOF) this.SKIP_TOKEN();
    };
  }
  /** Recovery from one error looks for a token to continue at, and must not read the whole input. */
  protected override LA(offset: number) {
    return super.LA(offset > LONGEST_SEARCH ? Infinity : offset);
  }
  private is(token: TokenType, offset = 1): boolean {
    return tokenMatcher(this.LA(offset), token);
  }
  private isComponent(): boolean {
    return (
      tokens().components.some((token) => this.is(token)) ||
      ((this.is(tokens().External) || this.is(tokens().Internal)) &&
        tokens().components.some((token) => this.is(token, 2)))
    );
  }
  private isInstance(): boolean {
    return (
      this.is(tokens().External) ||
      this.is(tokens().Internal) ||
      this.is(tokens().Alias) ||
      (this.is(tokens().Identifier) &&
        (this.is(tokens().Identifier, 2) || this.is(tokens().Hash, 2)))
    );
  }
  document = this.RULE("document", () => {
    this.MANY(() => this.SUBRULE(this.item));
  });
  private takeItem() {
    const first = this.LA(1);
    const last = this.RECORDING_PHASE ? undefined : this.readItem?.(first.startOffset);
    if (last === undefined) return false;
    this.CONSUME(first.tokenType);
    if (first.startOffset === last) return true;
    while (this.LA(1).startOffset < last) this.SKIP_TOKEN();
    this.CONSUME2(this.LA(1).tokenType);
    return true;
  }
  item = this.RULE("item", () => {
    if (this.takeItem()) return;
    this.OR([
      ...tokens().opaque.map((token) => ({ ALT: () => this.CONSUME(token, { LABEL: "opaque" }) })),
      {
        ALT: () => {
          this.SUBRULE(this.statement);
          this.CONSUME(tokens().Semi);
        },
      },
    ]);
  });
  statement = this.RULE("statement", () => {
    this.OR({
      IGNORE_AMBIGUITIES: true,
      DEF: [
        { GATE: () => this.isComponent(), ALT: () => this.SUBRULE(this.componentDefinition) },
        { ALT: () => this.SUBRULE(this.propertyDefinition) },
        { ALT: () => this.SUBRULE(this.enumDefinition) },
        { ALT: () => this.SUBRULE(this.structDefinition) },
        { ALT: () => this.SUBRULE(this.constraintDefinition) },
        { GATE: () => this.isInstance(), ALT: () => this.SUBRULE(this.explicitInstance) },
        { ALT: () => this.SUBRULE(this.assignment) },
      ],
    });
  });
  componentKind = this.RULE("componentKind", () => {
    this.OR(tokens().components.map((token) => ({ ALT: () => this.CONSUME(token) })));
  });
  storage = this.RULE("storage", () => {
    this.OR([
      { ALT: () => this.CONSUME(tokens().External) },
      { ALT: () => this.CONSUME(tokens().Internal) },
    ]);
  });
  componentDefinition = this.RULE("componentDefinition", () => {
    this.OPTION(() => this.SUBRULE(this.storage));
    this.SUBRULE(this.componentKind);
    this.OPTION2(() => this.CONSUME(tokens().Identifier, { LABEL: "name" }));
    this.OPTION3(() => this.SUBRULE(this.parameterList));
    this.CONSUME(tokens().LBrace);
    this.MANY(() => this.SUBRULE(this.item));
    this.CONSUME(tokens().RBrace);
    this.OPTION4(() => this.SUBRULE2(this.storage));
    this.OPTION5(() => this.SUBRULE(this.instanceList));
  });
  parameterList = this.RULE("parameterList", () => {
    this.CONSUME(tokens().Hash);
    this.CONSUME(tokens().LParen);
    this.AT_LEAST_ONE_SEP({ SEP: tokens().Comma, DEF: () => this.SUBRULE(this.parameter) });
    this.CONSUME(tokens().RParen);
  });
  dataType = this.RULE("dataType", () => {
    this.CONSUME(tokens().Word);
    this.OPTION(() => this.CONSUME(tokens().Unsigned));
  });
  parameter = this.RULE("parameter", () => {
    this.SUBRULE(this.dataType);
    this.CONSUME(tokens().Identifier, { LABEL: "name" });
    this.OPTION(() => {
      this.CONSUME(tokens().LBracket);
      this.CONSUME(tokens().RBracket);
    });
    this.OPTION2(() => {
      this.CONSUME(tokens().Assign);
      this.SUBRULE(this.expression);
    });
  });
  argumentList = this.RULE("argumentList", () => {
    this.CONSUME(tokens().Hash);
    this.CONSUME(tokens().LParen);
    this.AT_LEAST_ONE_SEP({ SEP: tokens().Comma, DEF: () => this.SUBRULE(this.argument) });
    this.CONSUME(tokens().RParen);
  });
  argument = this.RULE("argument", () => {
    this.CONSUME(tokens().Dot);
    this.CONSUME(tokens().Identifier, { LABEL: "name" });
    this.CONSUME(tokens().LParen);
    this.SUBRULE(this.expression);
    this.CONSUME(tokens().RParen);
  });
  explicitInstance = this.RULE("explicitInstance", () => {
    this.OPTION(() => this.SUBRULE(this.storage));
    this.OPTION2(() => {
      this.CONSUME(tokens().Alias);
      this.CONSUME(tokens().Identifier, { LABEL: "alias" });
    });
    this.CONSUME2(tokens().Identifier, { LABEL: "type" });
    this.SUBRULE(this.instanceList);
  });
  instanceList = this.RULE("instanceList", () => {
    this.OPTION(() => this.SUBRULE(this.argumentList));
    this.AT_LEAST_ONE_SEP({ SEP: tokens().Comma, DEF: () => this.SUBRULE(this.instance) });
  });
  instance = this.RULE("instance", () => {
    this.CONSUME(tokens().Identifier, { LABEL: "name" });
    this.MANY(() => this.SUBRULE(this.dimension));
    this.OPTION(() => {
      this.CONSUME(tokens().Assign);
      this.SUBRULE(this.expression, { LABEL: "reset" });
    });
    this.OPTION2(() => {
      this.CONSUME(tokens().At);
      this.SUBRULE2(this.expression, { LABEL: "address" });
    });
    this.OPTION3(() => {
      this.CONSUME(tokens().Stride);
      this.SUBRULE3(this.expression, { LABEL: "stride" });
    });
    this.OPTION4(() => {
      this.CONSUME(tokens().Align);
      this.SUBRULE4(this.expression, { LABEL: "alignment" });
    });
  });
  dimension = this.RULE("dimension", () => {
    this.CONSUME(tokens().LBracket);
    this.SUBRULE(this.expression, { LABEL: "left" });
    this.OPTION(() => {
      this.CONSUME(tokens().Colon);
      this.SUBRULE2(this.expression, { LABEL: "right" });
    });
    this.CONSUME(tokens().RBracket);
  });
  assignment = this.RULE("assignment", () => {
    this.OPTION(() => this.CONSUME(tokens().Default));
    this.OPTION2(() => this.SUBRULE(this.modifier));
    this.SUBRULE(this.reference, { LABEL: "left" });
    this.OPTION3(() => {
      this.CONSUME(tokens().Assign);
      this.SUBRULE(this.expression);
    });
  });
  modifier = this.RULE("modifier", () => {
    this.OR(tokens().modifiers.map((token) => ({ ALT: () => this.CONSUME(token) })));
  });
  propertyDefinition = this.RULE("propertyDefinition", () => {
    this.CONSUME(tokens().Property);
    this.CONSUME(tokens().Identifier, { LABEL: "name" });
    this.CONSUME(tokens().LBrace);
    this.AT_LEAST_ONE(() => this.SUBRULE(this.propertyAttribute));
    this.CONSUME(tokens().RBrace);
  });
  propertyAttribute = this.RULE("propertyAttribute", () => {
    this.CONSUME(tokens().Word, { LABEL: "name" });
    this.CONSUME(tokens().Assign);
    this.OR({
      IGNORE_AMBIGUITIES: true,
      DEF: [
        {
          GATE: () => this.LA(0).image === "=" && this.LA(-1).image === "type",
          ALT: () => {
            this.SUBRULE(this.dataType);
            this.OPTION(() => {
              this.CONSUME(tokens().LBracket);
              this.CONSUME(tokens().RBracket);
            });
          },
        },
        { ALT: () => this.SUBRULE(this.expression) },
      ],
    });
    this.CONSUME(tokens().Semi);
  });
  enumDefinition = this.RULE("enumDefinition", () => {
    this.CONSUME(tokens().Enum);
    this.CONSUME(tokens().Identifier, { LABEL: "name" });
    this.CONSUME(tokens().LBrace);
    this.AT_LEAST_ONE(() => this.SUBRULE(this.enumMember));
    this.CONSUME(tokens().RBrace);
  });
  enumMember = this.RULE("enumMember", () => {
    this.CONSUME(tokens().Identifier, { LABEL: "name" });
    this.OPTION(() => {
      this.CONSUME(tokens().Assign);
      this.SUBRULE(this.expression);
    });
    this.OPTION2(() => this.SUBRULE(this.memberProperties));
    this.CONSUME(tokens().Semi);
  });
  memberProperties = this.RULE("memberProperties", () => {
    this.CONSUME(tokens().LBrace);
    this.MANY(() => this.SUBRULE(this.item));
    this.CONSUME(tokens().RBrace);
  });
  structDefinition = this.RULE("structDefinition", () => {
    this.OPTION(() => this.CONSUME(tokens().Abstract));
    this.CONSUME(tokens().Struct);
    this.CONSUME(tokens().Identifier, { LABEL: "name" });
    this.OPTION2(() => {
      this.CONSUME(tokens().Colon);
      this.CONSUME2(tokens().Identifier, { LABEL: "base" });
    });
    this.CONSUME(tokens().LBrace);
    this.MANY(() => this.SUBRULE(this.member));
    this.CONSUME(tokens().RBrace);
  });
  member = this.RULE("member", () => {
    this.SUBRULE(this.dataType);
    this.CONSUME(tokens().Identifier, { LABEL: "name" });
    this.OPTION(() => {
      this.CONSUME(tokens().LBracket);
      this.CONSUME(tokens().RBracket);
    });
    this.CONSUME(tokens().Semi);
  });
  constraintDefinition = this.RULE("constraintDefinition", () => {
    this.CONSUME(tokens().Constraint);
    this.OPTION(() => this.CONSUME(tokens().Identifier, { LABEL: "name" }));
    this.SUBRULE(this.opaqueBody);
    this.OPTION2(() => this.SUBRULE(this.instanceList));
  });
  opaqueBody = this.RULE("opaqueBody", () => {
    this.CONSUME(tokens().LBrace);
    this.MANY(() => this.opaqueEntry());
    this.CONSUME(tokens().RBrace);
  });
  private opaqueEntry() {
    this.OR([
      { ALT: () => this.SUBRULE(this.opaqueBody) },
      ...[tokens().Word, tokens().NumberToken, tokens().StringToken, ...tokens().symbols.values()]
        .filter((token) => token !== tokens().LBrace && token !== tokens().RBrace)
        .map((token) => ({ ALT: () => this.CONSUME(token) })),
    ]);
  }
  expression = this.RULE("expression", () => {
    this.SUBRULE(this.logicalOr);
    this.OPTION(() => {
      this.CONSUME(tokens().Question);
      this.SUBRULE(this.expression);
      this.CONSUME(tokens().Colon);
      this.SUBRULE2(this.expression);
    });
  });
  logicalOr = this.binary("logicalOr", () => this.logicalAnd, [tokens().LogicOr]);
  logicalAnd = this.binary("logicalAnd", () => this.bitOr, [tokens().LogicAnd]);
  bitOr = this.binary("bitOr", () => this.bitXor, [tokens().Or]);
  bitXor = this.binary("bitXor", () => this.bitAnd, [
    tokens().Xor,
    tokens().Xnor,
    tokens().XnorAlt,
  ]);
  bitAnd = this.binary("bitAnd", () => this.equality, [tokens().And]);
  equality = this.binary("equality", () => this.relation, [tokens().Eq, tokens().Ne]);
  relation = this.binary("relation", () => this.shift, [
    tokens().Lt,
    tokens().Le,
    tokens().Gt,
    tokens().Ge,
  ]);
  shift = this.binary("shift", () => this.additive, [tokens().ShiftLeft, tokens().ShiftRight]);
  additive = this.binary("additive", () => this.multiplicative, [tokens().Plus, tokens().Minus]);
  multiplicative = this.binary("multiplicative", () => this.power, [
    tokens().Star,
    tokens().Slash,
    tokens().Percent,
  ]);
  power = this.binary("power", () => this.unary, [tokens().Power]);
  private operatorChoices(operators: TokenType[]) {
    return operators.map((token) => ({ ALT: () => this.CONSUME(token, { LABEL: "operator" }) }));
  }
  private binary(name: string, next: () => () => CstNode, operators: TokenType[]): () => CstNode {
    return this.RULE(name, () => {
      this.SUBRULE(next(), { LABEL: "operand" });
      this.MANY(() => {
        this.OR(this.operatorChoices(operators));
        this.SUBRULE2(next(), { LABEL: "operand" });
      });
    });
  }
  unary = this.RULE("unary", () => {
    const { Plus, Minus, Not, Tilde, And, Or, Xor, Nand, Nor, Xnor, XnorAlt } = tokens();
    this.MANY(() =>
      this.OR(
        this.operatorChoices([Plus, Minus, Not, Tilde, And, Or, Xor, Nand, Nor, Xnor, XnorAlt]),
      ),
    );
    this.SUBRULE(this.primary);
  });
  primary = this.RULE("primary", () => {
    this.SUBRULE(this.atom);
    this.MANY(() => this.SUBRULE(this.subscript));
    this.OPTION(() => this.SUBRULE(this.castSuffix));
  });
  atom = this.RULE("atom", () => {
    this.OR([
      { ALT: () => this.CONSUME(tokens().NumberToken) },
      { ALT: () => this.CONSUME(tokens().StringToken) },
      {
        ALT: () => {
          this.CONSUME(tokens().LParen);
          this.SUBRULE(this.expression);
          this.CONSUME(tokens().RParen);
        },
      },
      {
        ALT: () => {
          this.CONSUME(tokens().Quote);
          this.SUBRULE(this.arrayLiteral);
        },
      },
      { ALT: () => this.SUBRULE(this.concatenation) },
      {
        ALT: () => {
          this.SUBRULE(this.reference);
          this.OPTION({
            GATE: () => this.is(tokens().LBrace, 2),
            DEF: () => this.SUBRULE(this.structSuffix),
          });
        },
      },
      { ALT: () => this.CONSUME(tokens().Macro) },
    ]);
  });
  structSuffix = this.RULE("structSuffix", () => {
    this.CONSUME(tokens().Quote);
    this.SUBRULE(this.structLiteral);
  });
  castSuffix = this.RULE("castSuffix", () => {
    this.OPTION(() => this.CONSUME(tokens().Unsigned));
    this.CONSUME(tokens().Quote);
    this.CONSUME(tokens().LParen);
    this.SUBRULE(this.expression);
    this.CONSUME(tokens().RParen);
  });

  reference = this.RULE("reference", () => {
    this.SUBRULE(this.segment);
    this.OPTION(() => {
      this.CONSUME(tokens().Scope);
      this.CONSUME(tokens().Word, { LABEL: "member" });
    });
    this.MANY(() => {
      this.CONSUME(tokens().Dot);
      this.SUBRULE2(this.segment);
    });
    this.OPTION2(() => {
      this.CONSUME(tokens().Arrow);
      this.CONSUME2(tokens().Word, { LABEL: "property" });
    });
  });
  segment = this.RULE("segment", () => {
    this.CONSUME(tokens().Word);
    this.MANY(() => this.SUBRULE(this.subscript));
  });
  subscript = this.RULE("subscript", () => {
    this.CONSUME(tokens().LBracket);
    this.SUBRULE(this.expression);
    this.OPTION(() => {
      this.CONSUME(tokens().Colon);
      this.SUBRULE2(this.expression);
    });
    this.CONSUME(tokens().RBracket);
  });
  arrayLiteral = this.RULE("arrayLiteral", () => {
    this.CONSUME(tokens().LBrace);
    this.MANY_SEP({ SEP: tokens().Comma, DEF: () => this.SUBRULE(this.expression) });
    this.CONSUME(tokens().RBrace);
  });
  structLiteral = this.RULE("structLiteral", () => {
    this.CONSUME(tokens().LBrace);
    this.MANY_SEP({
      SEP: tokens().Comma,
      DEF: () => {
        this.CONSUME(tokens().Identifier);
        this.CONSUME(tokens().Colon);
        this.SUBRULE(this.expression);
      },
    });
    this.CONSUME(tokens().RBrace);
  });
  concatenation = this.RULE("concatenation", () => {
    this.CONSUME(tokens().LBrace);
    this.SUBRULE(this.expression);
    this.OR([
      { ALT: () => this.SUBRULE(this.concatenation) },
      {
        ALT: () =>
          this.MANY(() => {
            this.CONSUME(tokens().Comma);
            this.SUBRULE2(this.expression);
          }),
      },
    ]);
    this.CONSUME(tokens().RBrace);
  });
}

let cached: RdlParser | undefined;
/** Not validated here, because the first syntax error waits for the parser. */
export function grammar() {
  return (cached ??= new RdlParser(true));
}
/** Throws if the grammar is ambiguous or has another fault. */
export function validateGrammar() {
  return new RdlParser(false);
}
