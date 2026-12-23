import type { SourceRange, Diagnostic } from "../source/index.js";
import { quotedEnd, identifier, scanMacroArguments, withoutLineComments } from "./scanner.js";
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
  let stringify = false;
  for (let i = 0; i < body.length;) {
    if (out.length > limit) return undefined;
    if (body.startsWith('`\\`"', i)) {
      out += '\\"';
      i += 4;
      continue;
    }
    if (body.startsWith('`"', i)) {
      stringify = !stringify;
      out += '"';
      i += 2;
      continue;
    }
    if (body.startsWith("##", i)) {
      out = out.trimEnd();
      i += 2;
      while (i < body.length && /\s/u.test(body.charAt(i))) i++;
      continue;
    }
    if (body.startsWith("``", i)) {
      i += 2;
      continue;
    }
    if (!stringify && body[i] === "\\") {
      const end = i + 1 + (/^[A-Za-z_][A-Za-z_0-9]*/.exec(body.slice(i + 1))?.[0].length ?? 0);
      out += body.slice(i, end);
      i = end;
      continue;
    }
    if (!stringify && body[i] === '"') {
      const end = quotedEnd(body, i);
      out += body.slice(i, end);
      i = end;
      continue;
    }
    if (body.startsWith("//", i)) {
      out += body.slice(i);
      break;
    }
    if (body.startsWith("/*", i)) {
      const end = body.indexOf("*/", i + 2);
      const next = end < 0 ? body.length : end + 2;
      out += body.slice(i, next);
      i = next;
      continue;
    }
    if (body[i] === "#") {
      const parameter = identifier.exec(body.slice(i + 1).trimStart())?.[0];
      if (parameter && values.has(parameter)) {
        out += JSON.stringify(values.get(parameter));
        i = body.indexOf(parameter, i + 1) + parameter.length;
        continue;
      }
    }
    const token = identifier.exec(body.slice(i));
    if (token) {
      out += values.get(token[0]) ?? token[0];
      i += token[0].length;
    } else out += body.charAt(i++);
  }
  return out;
}
export function defineMacro(
  raw: string,
  location: SourceRange,
  macros: Map<string, Macro>,
  diagnostics: Diagnostic[],
  report: (code: string, message: string, range: SourceRange) => void,
) {
  const definition = /^\s*([a-zA-Z_][a-zA-Z_0-9$]*)/.exec(raw);
  if (!definition?.[1]) return report("macro-definition", "Expected a macro name.", location);
  const macroName = definition[1];
  let offset = definition[0].length;
  let parameters: string[] | undefined;
  let defaults: (string | undefined)[] | undefined;
  if (raw[offset] === "(") {
    const args = scanMacroArguments(raw, offset);
    if (!args) {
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
    diagnostics.push({
      code: "macro-redefinition",
      severity: "warning",
      phase: "preprocess",
      message: `Macro ${macroName} was redefined.`,
      range: location,
      related: previous.source ? [previous.source] : undefined,
    });
  }
  macros.set(macroName, { body, parameters, defaults, source: location });
}
