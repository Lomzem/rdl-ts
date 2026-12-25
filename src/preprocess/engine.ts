import {
  createLineIndex,
  createProvenanceIndex,
  DEFAULT_LIMITS,
  deepFreeze,
  none,
  type ExpansionOrigin,
  type Limits,
  type SourceRange,
  type Diagnostic,
} from "../source/index.js";
import type { ExpandedUnit, PreprocessInput, PreprocessResult, ReadSpan } from "./types.js";
import { Chains, type Chain } from "./chains.js";
import { defineMacro, substitute, type Macro, type Report } from "./macros.js";
import {
  scanMacroArguments,
  quotedEnd,
  afterNewline,
  afterSpace,
  newlineAt,
  escapedEnd,
  identifierAt,
  directives,
  directiveEnd,
  directiveText,
} from "./scanner.js";
interface Budget {
  remaining: number;
  repeated: number;
  readonly files: Set<string>;
  /** The time that is left, in the time that it takes to expand one character. */
  work: number;
  exhausted: boolean;
}
/** Each level of nested macro calls and each repeated include reads the same text again. */
const READS_PER_CHARACTER = 8;
const COST = { step: 1, command: 8, text: 16, include: 100, error: 100, skipped: 1 / 16 };
const conditionals = new Set(["ifdef", "ifndef", "if", "elsif", "else", "endif"]);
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
  const repeated = input.limits?.repeatedCharacters ?? DEFAULT_LIMITS.repeatedCharacters;
  const supplied = input.files.reduce((total, file) => total + file.text.length, 0);
  const work = (supplied + repeated) * READS_PER_CHARACTER;
  const budget = { remaining, repeated, files: new Set<string>(), work, exhausted: false };
  const includes = new Map<string, Map<string, string>>();
  for (const { from, request, to } of input.includes ?? []) {
    const known = includes.get(from) ?? new Map<string, string>();
    if (!known.has(request)) known.set(request, to);
    includes.set(from, known);
  }
  const units: ExpandedUnit[] = [];
  for (const root of input.roots) {
    const run = new Expansion(input, files, includes, diagnostics, budget);
    const source = files.get(root);
    if (source === undefined) run.report("missing-root", `Root document ${root} was not supplied.`);
    else new Frame(run, source, root, none, 0).process();
    const text = run.chunks.join("");
    const lines = run.origins.some((o) => o.logical) ? createLineIndex(text) : undefined;
    const provenance = createProvenanceIndex(run.origins, lines);
    const { spans } = run;
    if (provenance) units.push({ root, text, origins: provenance.origins, provenance, spans });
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
    readonly includes: ReadonlyMap<string, ReadonlyMap<string, string>>,
    readonly diagnostics: Diagnostic[],
    readonly budget: Budget,
  ) {
    if (input.trace) this.spans = [];
    this.macros = new Map(
      Object.entries(input.macros ?? {}).map(([name, body]) => [name, { body }]),
    );
  }
  readonly macros: Map<string, Macro>;
  readonly chains = new Chains();
  readonly chunks: string[] = [];
  readonly origins: ExpansionOrigin[] = [];
  readonly spans?: ReadSpan[];
  length = 0;
  callDepth = 0;
  repeating = false;
  report: Report = (code, message, range, related, severity = "error") => {
    if (this.budget.exhausted) return;
    const phase =
      code === "expansion-limit" || code === "include-depth" ? "resource" : "preprocess";
    this.diagnostics.push({ code, message, range, related, severity, phase });
    this.spend(Math.max(COST.error, message.length), range);
  };
  /** Reports one limit. After that, nothing is read, written or reported. */
  stop = (what: string, limit: keyof Limits, range?: SourceRange) => {
    const { budget } = this;
    if (budget.exhausted) return;
    budget.work = Infinity;
    this.report("expansion-limit", `${what} limit exceeded. Raise ${limit} to allow more.`, range);
    budget.exhausted = true;
  };
  /** Returns false if no time is left. */
  spend = (work: number, range?: SourceRange) => {
    this.budget.work -= work;
    if (this.budget.work < 0) this.stop("Preprocessor work", "repeatedCharacters", range);
    return !this.budget.exhausted;
  };
  trace = (span: ReadSpan) => {
    if (!this.spans) return;
    const last = this.spans.at(-1);
    const continues =
      last &&
      last.start < last.end &&
      span.start < span.end &&
      last.documentId === span.documentId &&
      last.end === span.start &&
      last.position + last.end - last.start === span.position;
    if (continues) this.spans[this.spans.length - 1] = { ...last, end: span.end };
    else this.spans.push(span);
  };
  fits = (length: number, repeated: boolean, range: SourceRange) => {
    const { budget } = this;
    if (length > budget.remaining) this.stop("Expanded character", "expandedCharacters", range);
    else if (repeated && length > budget.repeated)
      this.stop("Repeated character", "repeatedCharacters", range);
    return !budget.exhausted;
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
    if (!this.fits(text.length, repeated, source)) return;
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
    readonly chain: Chain,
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
    if (!this.run.spend(COST.text, this.range(0, 0))) return;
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
    const hasPerl = this.generatedSource || this.enterFile();
    for (
      let i = hasPerl ? 0 : this.copyPlain();
      i < this.text.length && !this.run.budget.exhausted;
    ) {
      const active = this.active(),
        character = active ? 1 : COST.skipped;
      const command = this.text[i] === "`",
        position = this.run.length;
      const end = command ? this.command(i) : this.plain(i);
      const copied = !command && this.run.length - position === end - i;
      if (active) this.trace(i, copied ? end : i, position);
      const cost = (command ? COST.command : COST.step) + (end - i) * character;
      this.run.spend(cost, this.range(i, end));
      i = end;
    }
    if (this.active()) this.trace(this.text.length, this.text.length, this.run.length);
    if (this.conditions.length)
      this.run.report(
        "unterminated-conditional",
        "Conditional block has no matching `endif.",
        this.range(this.text.length, this.text.length),
      );
    this.run.callDepth--;
    this.run.repeating = repeating;
  }

  /**
   * Copies a text without directives, and returns its length. Else returns 0. This takes about a
   * hundredth of the time of a scan.
   */
  private copyPlain() {
    const { text, run } = this,
      { remaining, repeated } = run.budget;
    if (!text || text.length > remaining) return 0;
    if (run.repeating && text.length > repeated) return 0;
    if (text.includes("`")) return 0;
    const comment = text.lastIndexOf("/*");
    if (comment >= 0 && !text.includes("*/", comment + 2)) return 0;
    const position = run.length;
    this.emit(0, text.length);
    this.trace(0, text.length, position);
    run.spend(text.length, this.range(0, text.length));
    return text.length;
  }
  private trace(start: number, end: number, position: number) {
    if (!this.generatedSource)
      this.run.trace({ documentId: this.documentId, start, end, position });
  }
  private plain(start: number): number {
    const { text } = this;
    if (text.startsWith("<%", start)) {
      const close = text.indexOf("%>", start + 2);
      const end = close < 0 ? text.length : close + 2;
      if (this.generatedSource)
        this.run.report(
          "unsupported-perl",
          "Embedded Perl execution is unsupported.",
          this.range(start, end),
        );
      if (this.active()) this.run.append(" ", this.range(start, end), true, this.chain);
      return end;
    }
    const end = this.plainEnd(start);
    this.emit(start, end);
    return end;
  }
  private plainEnd(start: number): number {
    const { text } = this;
    if (text.startsWith("//", start)) {
      const end = newlineAt(text, start);
      return end < 0 ? text.length : end;
    }
    if (text.startsWith("/*", start)) {
      const close = text.indexOf("*/", start + 2);
      if (close >= 0) return close + 2;
      this.run.report(
        "unterminated-comment",
        "Unterminated block comment.",
        this.range(start, text.length),
      );
      return text.length;
    }
    if (text[start] === '"') return quotedEnd(text, start);
    if (text[start] === "\\") return escapedEnd(text, start);
    special.lastIndex = start + 1;
    return special.exec(text)?.index ?? text.length;
  }
  /** Reads a directive or a macro call. */
  private command(start: number): number {
    const name = identifierAt(this.text, start + 1);
    const end = start + 1 + name.length;
    if (directives.has(name)) return this.directive(name, start, end);
    if (!this.active()) return end;
    if (name) return this.expand(name, start, end);
    this.run.report(
      "invalid-directive",
      "Expected a macro or directive name after the backtick.",
      this.range(start, end),
    );
    return end;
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
    return perl >= 0;
  }
  private appendDirectiveSeparator(location: SourceRange) {
    if (this.active()) this.run.append(" ", location, true, this.chain);
  }
  private directive(name: string, start: number, i: number) {
    const end = directiveEnd(this.text, i, name);
    // Nothing reads the argument of these, and a skipped macro definition can be long.
    if (!this.active() && !conditionals.has(name)) return end;
    const { raw, argument } = directiveText(this.text, i, end, name);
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
      if (name === "define") defineMacro(raw, location, this.run.macros, this.run.report);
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
  private longerChain(links: readonly SourceRange[]) {
    this.run.spend(this.chain.length + links.length, links[0]);
    return this.run.chains.extend(this.chain, links);
  }
  private capture(value: string, location: SourceRange, start: number, links: Set<SourceRange>) {
    const { chunks, origins, spans } = this.run;
    const oldLength = this.run.length;
    const { remaining, repeated } = this.run.budget;
    const chunkCount = chunks.length,
      originCount = origins.length,
      spanCount = spans?.length;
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
    spans?.splice(spanCount ?? 0);
    const chains = new Set(origins.splice(originCount).map((origin) => origin.chain ?? none));
    for (const chain of chains) {
      this.run.spend(chain.length, location);
      for (const link of chain.slice(this.chain.length)) links.add(link);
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
    this.run.spend(COST.include, location);
    const target = quoted?.[1] && this.run.includes.get(this.documentId)?.get(quoted[1]);
    const included = target && this.run.files.get(target);
    if (!quoted)
      this.run.report(
        "include-path",
        "`include requires a quoted file name or object macro containing one.",
        location,
      );
    else if (!target || typeof included !== "string")
      this.run.report("missing-include", `No supplied include binding for ${quoted[1]}.`, location);
    else if (this.depth >= depthLimit)
      this.run.report("include-depth", "Include nesting limit exceeded.", location);
    else
      new Frame(
        this.run,
        included,
        target,
        this.longerChain([location, ...includeOrigins]),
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
      i = afterSpace(this.text, i);
      const args = this.text[i] === "(" ? scanMacroArguments(this.text, i) : { end: i };
      if (!args.values) {
        this.run.spend(args.end - i, this.range(start, i));
        this.run.report(
          "macro-arguments",
          `Expected argument list for ${name}.`,
          this.range(start, i),
        );
        return i;
      }
      i = args.end;
      const actual = macro.parameters.size === 0 && args.values[0] === "" ? [] : args.values;
      if (actual.length > macro.parameters.size) {
        this.run.report("macro-arity", `Too many arguments for ${name}.`, this.range(start, i));
        return i;
      }
      let valid = true;
      let index = 0;
      for (const [parameter, byDefault] of macro.parameters) {
        const value = actual[index] || byDefault;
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
        index++;
      }
      if (!valid) return i;
    }
    const invocation = this.range(start, i);
    const chain = this.longerChain([
      invocation,
      ...(macro.source ? [macro.source] : []),
      ...argumentOrigins,
    ]);
    if (!this.run.spend(macro.body.length, invocation)) return i;
    const { budget } = this.run;
    const room = Math.min(budget.remaining, budget.repeated);
    const valueOf = (parameter: string) => {
      const value = values.get(parameter);
      // A paste can remove this text again, so the length of the body does not show the work.
      if (value) this.run.spend(value.length * COST.skipped, invocation);
      return value;
    };
    const fits = (length: number) => length <= room && !budget.exhausted;
    const body = substitute(macro.body, valueOf, fits);
    if (!this.run.fits(body?.length ?? room + 1, true, invocation) || body === undefined) return i;
    new Frame(
      this.run,
      body,
      this.documentId,
      chain,
      this.depth,
      [...this.expansion, name],
      invocation,
      this.logicalAt(start),
    ).process();

    return i;
  }
}
