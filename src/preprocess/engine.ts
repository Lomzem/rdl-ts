import {
  createLineIndex,
  createProvenanceIndex,
  DEFAULT_LIMITS,
  deepFreeze,
  type ExpansionOrigin,
  type SourceRange,
  type Diagnostic,
} from "../source/index.js";
import type { ExpandedUnit, PreprocessInput, PreprocessResult } from "./types.js";
import { defineMacro, substitute, type Macro } from "./macros.js";
import {
  scanMacroArguments,
  quotedEnd,
  afterNewline,
  newlineAt,
  identifier,
  directives,
  directiveText,
} from "./scanner.js";
interface Budget {
  remaining: number;
  repeated: number;
  readonly files: Set<string>;
  /** Characters that can still be read, whether or not they reach the output. */
  unread: number;
  exhausted: boolean;
}
/** Each level of nested macro calls and each repeated include reads the same text again. */
const READS_PER_CHARACTER = 8;
/** The time to start a text, such as an empty macro argument, or to report an error, in characters. */
const TEXT_COST = 16,
  ERROR_COST = 100;
const special = /[`"\\/<]/g;
interface Conditional {
  parent: boolean;
  taken: boolean;
  active: boolean;
  otherwise: boolean;
}

export function preprocess(input: PreprocessInput): PreprocessResult {
  const files = new Map(input.files.map((file) => [file.id, file.text]));
  const diagnostics: Diagnostic[] = [];

  const remaining = input.limits?.expandedCharacters ?? DEFAULT_LIMITS.expandedCharacters;
  const repeated = Math.min(
    input.limits?.repeatedCharacters ?? DEFAULT_LIMITS.repeatedCharacters,
    remaining,
  );
  const supplied = input.files.reduce((total, file) => total + file.text.length, 0);
  const unread = (supplied + repeated) * READS_PER_CHARACTER;
  const budget = { remaining, repeated, files: new Set<string>(), unread, exhausted: false };
  const units: ExpandedUnit[] = [];
  for (const root of input.roots) {
    const run = new Expansion(input, files, diagnostics, budget);
    const source = files.get(root);
    if (source === undefined) run.report("missing-root", `Root document ${root} was not supplied.`);
    else new Frame(run, source, root, [], 0).process();
    const text = run.chunks.join("");
    const lines = run.origins.some((o) => o.logical) ? createLineIndex(text) : undefined;
    const provenance = createProvenanceIndex(run.origins, lines);
    if (provenance) units.push({ root, text, origins: provenance.origins, provenance });
    else run.report("invalid-origins", "Expansion origins overlap.");
  }
  const gaps = diagnostics
    .filter((d) => d.severity === "error")
    .map(({ code, message, range }) => ({ code, message, range }));
  return deepFreeze({ units, diagnostics, gaps, complete: gaps.length === 0 });
}
class Expansion {
  constructor(
    readonly input: PreprocessInput,
    readonly files: Map<string, string>,
    readonly diagnostics: Diagnostic[],
    readonly budget: Budget,
  ) {
    this.macros = new Map(
      Object.entries(input.macros ?? {}).map(([name, body]) => [name, { body }]),
    );
  }
  readonly macros: Map<string, Macro>;
  readonly chunks: string[] = [];
  readonly origins: ExpansionOrigin[] = [];
  length = 0;
  callDepth = 0;
  repeating = false;
  report = (
    code: string,
    message: string,
    range?: SourceRange,
    related?: readonly SourceRange[],
  ) => {
    this.budget.unread -= ERROR_COST;
    this.diagnostics.push({
      code,
      message,
      range,
      related,
      severity: "error",
      phase: code === "expansion-limit" || code === "include-depth" ? "resource" : "preprocess",
    });
  };
  /** Returns false if too much text was read before this text. */
  read = (characters: number, range: SourceRange) => {
    const { budget } = this;
    if (budget.exhausted) return false;
    budget.unread -= characters;
    if (budget.unread >= 0) return true;
    this.report("expansion-limit", "Preprocessor work limit exceeded.", range);
    budget.exhausted = true;
    return false;
  };
  append = (
    text: string,
    source: SourceRange,
    generated: boolean,
    chain: readonly SourceRange[],
    logical?: { readonly file: string; readonly line: number },
  ) => {
    if (!text || this.budget.exhausted) return;
    const repeated = generated || this.repeating,
      { budget } = this;
    if (text.length > Math.min(budget.remaining, repeated ? budget.repeated : Infinity)) {
      this.report("expansion-limit", "Expanded character limit exceeded.", source);
      budget.exhausted = true;
      return;
    }
    budget.remaining -= text.length;
    if (repeated) budget.repeated -= text.length;
    this.chunks.push(text);
    const previous = this.origins.at(-1);
    if (
      previous &&
      !generated &&
      !previous.generated &&
      previous.source.documentId === source.documentId &&
      previous.source.end === source.start &&
      previous.chain === (chain.length ? chain : undefined) &&
      previous.logical === undefined &&
      logical === undefined
    ) {
      this.origins[this.origins.length - 1] = {
        ...previous,
        end: this.length + text.length,
        source: { ...source, start: previous.source.start },
      };
    } else
      this.origins.push({
        start: this.length,
        end: this.length + text.length,
        source,
        generated,
        logical,
        chain: chain.length ? chain : undefined,
      });
    this.length += text.length;
  };
}
class Frame {
  constructor(
    readonly run: Expansion,
    readonly text: string,
    readonly documentId: string,
    readonly chain: readonly SourceRange[],
    readonly depth: number,
    readonly expansion: readonly string[] = [],
    readonly generatedSource?: SourceRange,
    readonly generatedLogical?: ExpansionOrigin["logical"],
  ) {}
  readonly conditions: Conditional[] = [];
  logicalFile?: string;
  logicalLine = 1;
  logicalOffset = 0;
  logicalAt = (offset: number) => {
    if (this.generatedSource) return this.generatedLogical;
    if (this.logicalFile === undefined) return undefined;
    while (this.logicalOffset < offset) {
      if (
        this.text[this.logicalOffset] === "\r" ||
        (this.text[this.logicalOffset] === "\n" && this.text[this.logicalOffset - 1] !== "\r")
      )
        this.logicalLine++;
      this.logicalOffset++;
    }
    return { file: this.logicalFile, line: this.logicalLine };
  };
  range = (start: number, end: number): SourceRange =>
    this.generatedSource ?? { documentId: this.documentId, start, end };
  active = () => this.conditions.at(-1)?.active ?? true;
  emit = (start: number, end: number) => {
    if (this.active())
      this.run.append(
        this.text.slice(start, end),
        this.range(start, end),
        this.generatedSource !== undefined,
        this.chain,
        this.logicalAt(start),
      );
  };

  process() {
    if (!this.run.read(this.text.length + TEXT_COST, this.range(0, 0))) return;
    if (++this.run.callDepth > 128) {
      this.run.callDepth--;
      this.run.report(
        "expansion-limit",
        "Preprocessor nesting limit exceeded.",
        this.generatedSource,
      );
      return;
    }
    const { repeating } = this.run;
    if (!this.generatedSource) this.enterFile();
    for (let i = 0; i < this.text.length && !this.run.budget.exhausted;) {
      const start = i;
      if (this.text.startsWith("<%", i)) {
        const end = this.text.indexOf("%>", i + 2);
        i = end < 0 ? this.text.length : end + 2;
        if (this.generatedSource)
          this.run.report(
            "unsupported-perl",
            "Embedded Perl execution is unsupported.",
            this.range(start, i),
          );
        if (this.active()) this.run.append(" ", this.range(start, i), true, this.chain);
        continue;
      }
      if (this.text.startsWith("//", i)) {
        const end = newlineAt(this.text, i);
        i = end < 0 ? this.text.length : end;
        this.emit(start, i);
        continue;
      }
      if (this.text.startsWith("/*", i)) {
        const end = this.text.indexOf("*/", i + 2);
        i = end < 0 ? this.text.length : end + 2;
        if (end < 0)
          this.run.report(
            "unterminated-comment",
            "Unterminated block comment.",
            this.range(start, i),
          );
        this.emit(start, i);
        continue;
      }
      if (this.text[i] === '"') {
        i = quotedEnd(this.text, i);
        this.emit(start, i);
        continue;
      }
      if (this.text[i] === "\\") {
        i += 1 + (/^[A-Za-z_][A-Za-z_0-9]*/.exec(this.text.slice(i + 1))?.[0].length ?? 0);
        this.emit(start, i);
        continue;
      }
      if (this.text[i] !== "`") {
        special.lastIndex = i + 1;
        i = special.exec(this.text)?.index ?? this.text.length;
        this.emit(start, i);
        continue;
      }
      const nameMatch = identifier.exec(this.text.slice(i + 1));
      if (!nameMatch) {
        i++;
        if (this.active())
          this.run.report(
            "invalid-directive",
            "Expected a macro or directive name after the backtick.",
            this.range(start, i),
          );
        continue;
      }
      const name = nameMatch[0];
      i += name.length + 1;
      if (directives.has(name)) {
        i = this.directive(name, start, i);
      } else if (this.active()) i = this.expand(name, start, i);
    }
    if (this.conditions.length)
      this.run.report(
        "unterminated-conditional",
        "Conditional block has no matching `endif.",
        this.range(this.text.length, this.text.length),
      );
    this.run.callDepth--;
    this.run.repeating = repeating;
  }

  private enterFile() {
    const { files } = this.run.budget;
    this.run.repeating ||= files.has(this.documentId);
    files.add(this.documentId);
    const perl = this.text.indexOf("<%");
    if (perl >= 0)
      this.run.report("unsupported-perl", "Embedded Perl execution is unsupported.", {
        documentId: this.documentId,
        start: perl,
        end: Math.min(this.text.length, perl + 2),
      });
  }
  private appendDirectiveSeparator(location: SourceRange) {
    if (this.active()) this.run.append(" ", location, true, this.chain);
  }
  private directive(name: string, start: number, i: number) {
    const { end, raw, argument } = directiveText(this.text, i, name);
    const location = this.range(start, end);
    i = end;
    if (name === "ifdef" || name === "ifndef" || name === "if") {
      const parent = this.active();
      if (name === "if")
        this.run.report(
          "unsupported-if",
          "The nonstandard `if directive has no defined supported interpretation.",
          location,
        );
      const valid = /^[a-zA-Z_][a-zA-Z_0-9$]*$/.test(argument);
      if (name !== "if" && !valid)
        this.run.report(
          "conditional-name",
          "Conditional directive requires one macro name.",
          location,
        );
      const matched =
        name !== "if" && valid && this.run.macros.has(argument) === (name === "ifdef");
      this.conditions.push({
        parent,
        taken: matched,
        active: parent && matched,
        otherwise: false,
      });
    } else if (name === "elsif" || name === "else") {
      const condition = this.conditions.at(-1);
      if (!condition || condition.otherwise)
        this.run.report("conditional-order", `Unexpected \`${name}.`, location);
      else {
        const valid =
          name === "else" ? argument === "" : /^[a-zA-Z_][a-zA-Z_0-9$]*$/.test(argument);
        if (!valid)
          this.run.report("conditional-name", "Invalid conditional directive argument.", location);
        const matched = valid && (name === "else" || this.run.macros.has(argument));
        condition.active = condition.parent && !condition.taken && matched;
        condition.taken ||= matched;
        condition.otherwise = name === "else";
      }
    } else if (name === "endif") {
      if (!this.conditions.pop())
        this.run.report("conditional-order", "Unexpected `endif.", location);
    } else if (this.active()) {
      if (name === "define")
        defineMacro(raw, location, this.run.macros, this.run.diagnostics, this.run.report);
      else if (name === "undef") {
        if (!/^[a-zA-Z_][a-zA-Z_0-9$]*$/.test(argument))
          this.run.report("macro-name", "`undef requires one macro name.", location);
        else this.run.macros.delete(argument);
      } else if (name === "include") this.include(argument, location, start);
      else if (name === "line") {
        const match = /^(\d+)\s+"([^"\r\n]*)"\s+[012]$/.exec(argument);
        if (!match || Number(match[1]) < 1 || !Number.isSafeInteger(Number(match[1])))
          this.run.report("line-directive", 'Expected `line number "filename" level.', location);
        else {
          this.logicalFile = match[2];
          this.logicalLine = Number(match[1]);
          this.logicalOffset = afterNewline(this.text, end);
          i = this.logicalOffset;
        }
      }
    }

    this.appendDirectiveSeparator(location);
    return i;
  }
  private capture(value: string, location: SourceRange, start: number, links: Set<SourceRange>) {
    const { chunks, origins } = this.run;
    const oldLength = this.run.length;
    const { remaining, repeated } = this.run.budget;
    const chunkCount = chunks.length,
      originCount = origins.length;
    new Frame(
      this.run,
      value,
      this.documentId,
      this.chain,
      this.depth,
      this.expansion,
      location,
      this.logicalAt(start),
    ).process();
    const result = chunks.splice(chunkCount).join("");
    for (const origin of origins.splice(originCount)) {
      for (const link of origin.chain?.slice(this.chain.length) ?? []) links.add(link);
    }
    this.run.length = oldLength;
    this.run.budget.remaining = remaining;
    this.run.budget.repeated = repeated;
    return result;
  }
  private include(argument: string, location: SourceRange, start: number) {
    const depthLimit = this.run.input.limits?.includeDepth ?? DEFAULT_LIMITS.includeDepth;
    const includeOrigins = new Set<SourceRange>();
    const request = argument.startsWith("`")
      ? this.capture(argument, location, start, includeOrigins).trim()
      : argument;
    const quoted = /^"([^"\r\n]+)"$/.exec(request);
    const binding =
      quoted &&
      this.run.input.includes?.find(
        (item) => item.from === this.documentId && item.request === quoted[1],
      );
    const included = binding && this.run.files.get(binding.to);
    if (!quoted)
      this.run.report(
        "include-path",
        "`include requires a quoted file name or object macro containing one.",
        location,
      );
    else if (!binding || typeof included !== "string")
      this.run.report("missing-include", `No supplied include binding for ${quoted[1]}.`, location);
    else if (this.depth >= depthLimit)
      this.run.report("include-depth", "Include nesting limit exceeded.", location);
    else
      new Frame(
        this.run,
        included,
        binding.to,
        [...this.chain, location, ...includeOrigins],
        this.depth + 1,
      ).process();
  }
  private expand(name: string, start: number, i: number) {
    const macro = this.run.macros.get(name);
    if (!macro) {
      this.run.report("undefined-macro", `Undefined macro ${name}.`, this.range(start, i));
      this.run.append(" ", this.range(start, i), true, this.chain);
      return i;
    }
    if (this.expansion.includes(name) || this.expansion.length >= 128) {
      this.run.report(
        "macro-recursion",
        `Recursive macro expansion of ${name}.`,
        this.range(start, i),
      );
      return i;
    }
    const values = new Map<string, string>();
    const argumentOrigins = new Set<SourceRange>();
    if (macro.parameters) {
      while (/\s/.test(this.text[i] ?? "") && i < this.text.length) i++;
      const args = this.text[i] === "(" ? scanMacroArguments(this.text, i) : undefined;
      if (!args) {
        this.run.report(
          "macro-arguments",
          `Expected argument list for ${name}.`,
          this.range(start, i),
        );
        return i;
      }
      i = args.end;
      const actual = macro.parameters.length === 0 && args.values[0] === "" ? [] : args.values;
      if (actual.length > macro.parameters.length) {
        this.run.report("macro-arity", `Too many arguments for ${name}.`, this.range(start, i));
        return i;
      }
      let valid = true;
      macro.parameters.forEach((parameter, index) => {
        const value = actual[index] || macro.defaults?.[index];
        if (value === undefined && index >= actual.length) {
          valid = false;
          this.run.report(
            "macro-arity",
            `Missing argument ${parameter} for ${name}.`,
            this.range(start, i),
          );
        }

        const expanded = this.capture(value ?? "", this.range(start, i), start, argumentOrigins);
        values.set(parameter, expanded);
      });
      if (!valid) return i;
    }
    const invocation = this.range(start, i);
    if (!this.run.read(macro.body.length, invocation)) return i;
    const nextChain = [
      ...this.chain,
      invocation,
      ...(macro.source ? [macro.source] : []),
      ...argumentOrigins,
    ];
    const room = Math.min(this.run.budget.remaining, this.run.budget.repeated);
    const body = substitute(macro.body, values, room);
    if (body === undefined || body.length > room) {
      this.run.report("expansion-limit", "Expanded character limit exceeded.", invocation);
      this.run.budget.exhausted = true;
      return i;
    }
    new Frame(
      this.run,
      body,
      this.documentId,
      nextChain,
      this.depth,
      [...this.expansion, name],
      invocation,
      this.logicalAt(start),
    ).process();

    return i;
  }
}
