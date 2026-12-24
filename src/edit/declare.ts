import { ok } from "../source/index.js";
import { tokenizeExpression } from "../syntax/index.js";
import { isBuiltinPropertyType, type ExternalProperty } from "../elaborate/index.js";
import type { SourceDocument } from "../project/index.js";
import { failure, type Changes, type Outcome } from "./changes.js";
import { declaration } from "./render.js";
import type { ComponentSpec, InstanceSpec } from "./types.js";

/** The user types that a declaration names: `E` in `E::x` and `S` in `S'{...}`. */
function typesOf({ type, default: initial = "" }: ExternalProperty) {
  const tokens = tokenizeExpression(initial).map(({ text }) => text);
  const named = tokens.filter(
    (_, i) => tokens[i + 1] === "::" || (tokens[i + 1] === "'" && tokens[i + 2] === "{"),
  );
  const names = [type.replace(/\[\]$/, ""), ...named.map((name) => name.replace(/^\\/, ""))];
  return new Set(names.filter((name) => !isBuiltinPropertyType(name)));
}
export function declare(changes: Changes, doc: SourceDocument, p: ExternalProperty): Outcome {
  const offset = changes.order.firstBoundary(doc.id, typesOf(p));
  if (offset === undefined)
    return failure(
      "no-declaration-place",
      "No place in this document has all types of the property in every configuration.",
    );
  changes.declared.set(p.name, { property: p, place: { documentId: doc.id, offset } });
  const before = offset === doc.text.length ? undefined : offset;
  return changes.insert(doc, [declaration(p)], undefined, before);
}
function propertiesOf(spec: ComponentSpec | InstanceSpec): string[] {
  if (spec.kind === "instance") return [];
  return [...Object.keys(spec.properties ?? {}), ...(spec.children ?? []).flatMap(propertiesOf)];
}
/** Checks that a component can use the properties that earlier commands declared. */
export function checkDeclared(
  changes: Changes,
  documentId: string,
  offset: number,
  used: ComponentSpec | InstanceSpec | string,
): Outcome {
  for (const name of typeof used === "string" ? [used] : propertiesOf(used)) {
    const declared = changes.declared.get(name);
    if (declared && !changes.order.precedes(declared.place, { documentId, offset }))
      return failure("used-before-declaration", `This component precedes property '${name}'.`);
  }
  return ok(undefined);
}
