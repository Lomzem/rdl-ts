import type { Diagnostic, SourceRange } from "../source/index.js";
import {
  afterSpace,
  escapedEnd,
  identifierAt,
  quotedEnd,
  scanMacroArguments,
  withoutLineComments,
} from "./scanner.js";
export type Report = (
  code: string,
  message: string,
  range?: SourceRange,
  related?: readonly SourceRange[],
  severity?: Diagnostic["severity"],
) => void;
export interface Macro {
  body: string;
  parameters?: string[];
  defaults?: (string | undefined)[];
  source?: SourceRange;
}
export function substitute(
  body: string,
  values: ReadonlyMap<string, string>,
  limit: number,
): string | undefined {
  let out = "";
  // A paste removes the space before it. Text that ends with it must not be read again to do that.
  let space = "";
  const add = (text: string) => {
    const kept = text.trimEnd();
    if (kept) {
      out += space + kept;
      space = "";
    }
    space += text.slice(kept.length);
  };
  let stringify = false;
  for (let i = 0; i < body.length;) {
    if (out.length + space.length > limit) return undefined;
    if (body.startsWith('`\\`"', i)) {
      add('\\"');
      i += 4;
      continue;
    }
    if (body.startsWith('`"', i)) {
      stringify = !stringify;
      add('"');
      i += 2;
      continue;
    }
    if (body.startsWith("##", i)) {
      space = "";
      i = afterSpace(body, i + 2);
      continue;
    }
    if (body.startsWith("``", i)) {
      i += 2;
      continue;
    }
    if (!stringify && body[i] === "\\") {
      const end = escapedEnd(body, i);
      add(body.slice(i, end));
      i = end;
      continue;
    }
    if (!stringify && body[i] === '"') {
      const end = quotedEnd(body, i);
      add(body.slice(i, end));
      i = end;
      continue;
    }
    if (body.startsWith("//", i)) {
      add(body.slice(i));
      break;
    }
    if (body.startsWith("/*", i)) {
      const end = body.indexOf("*/", i + 2);
      const next = end < 0 ? body.length : end + 2;
      add(body.slice(i, next));
      i = next;
      continue;
    }
    if (body[i] === "#") {
      const start = afterSpace(body, i + 1);
      const parameter = identifierAt(body, start);
      if (values.has(parameter)) {
        add(JSON.stringify(values.get(parameter)));
        i = start + parameter.length;
        continue;
      }
    }
    const token = identifierAt(body, i) || body.charAt(i);
    add(values.get(token) ?? token);
    i += token.length;
  }
  return out + space;
}
export function defineMacro(
  raw: string,
  location: SourceRange,
  macros: Map<string, Macro>,
  report: Report,
) {
  const definition = /^\s*([a-zA-Z_][a-zA-Z_0-9$]*)/.exec(raw);
  if (!definition?.[1]) return report("macro-definition", "Expected a macro name.", location);
  const macroName = definition[1];
  let offset = definition[0].length;
  let parameters: string[] | undefined;
  let defaults: (string | undefined)[] | undefined;
  if (raw[offset] === "(") {
    const args = scanMacroArguments(raw, offset);
    if (!args.values) {
      report("macro-definition", "Unterminated macro parameter list.", location);
      return;
    }
    const entries = args.values.length === 1 && args.values[0] === "" ? [] : args.values;
    parameters = [];
    defaults = [];
    for (const entry of entries) {
      const parameter = /^([a-zA-Z_][a-zA-Z_0-9$]*)(?:\s*=\s*([\s\S]*))?$/.exec(entry);
      if (!parameter?.[1] || parameters.includes(parameter[1])) {
        report("macro-definition", "Invalid or duplicate macro parameter.", location);
        continue;
      }
      parameters.push(parameter[1]);
      defaults.push(parameter[2]);
    }
    offset = args.end;
  }
  const body = withoutLineComments(raw.slice(offset)).trimStart();
  const previous = macros.get(macroName);
  if (
    previous &&
    (previous.body !== body ||
      JSON.stringify(previous.parameters) !== JSON.stringify(parameters) ||
      JSON.stringify(previous.defaults) !== JSON.stringify(defaults))
  ) {
    report(
      "macro-redefinition",
      `Macro ${macroName} was redefined.`,
      location,
      previous.source && [previous.source],
      "warning",
    );
  }
  macros.set(macroName, { body, parameters, defaults, source: location });
}
