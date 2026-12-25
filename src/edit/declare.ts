import { ok } from "../source/index.js";
import { userTypesOf, type ExternalProperty } from "../elaborate/index.js";
import type { SourceDocument } from "../project/index.js";
import { append, insertBefore } from "./insertion.js";
import { failure, type Changes, type Outcome } from "./changes.js";
import { declaration } from "./render.js";
import type { ComponentSpec, InstanceSpec } from "./types.js";

export function declare(changes: Changes, doc: SourceDocument, p: ExternalProperty): Outcome {
  const offset = changes.order.firstBoundary(doc.id, userTypesOf(p));
  if (offset === undefined)
    return failure(
      "no-declaration-place",
      "No place in this document has all types of the property in every configuration.",
    );
  changes.declared.set(p.name, { property: p, place: { documentId: doc.id, offset } });
  const lines = [declaration(p)];
  if (offset === doc.text.length) return append(changes, doc, lines);
  return insertBefore(changes, doc, lines, offset);
}
function propertiesOf(spec: ComponentSpec | InstanceSpec): string[] {
  if (spec.kind === "instance") return [];
  return [...Object.keys(spec.properties ?? {}), ...(spec.children ?? []).flatMap(propertiesOf)];
}
/** Records where a component uses its properties. */
export function use(
  changes: Changes,
  documentId: string,
  offset: number,
  used: ComponentSpec | InstanceSpec | string,
) {
  for (const name of typeof used === "string" ? [used] : propertiesOf(used))
    changes.uses.push({ name, place: { documentId, offset } });
}
/** Checks that the properties that the commands declare precede their uses. */
export function checkUses(changes: Changes): Outcome {
  const { uses, declared, order, configurations, documents } = changes;
  for (const { name, place } of uses) {
    const declaration = declared.get(name)?.place;
    if (!declaration) continue;
    const readers = configurations.filter(({ roots }) => roots.includes(place.documentId));
    const usable = documents.has(place.documentId)
      ? order.precedes(declaration, place)
      : order.isRead(
          declaration,
          readers.map(({ id }) => id),
        );
    if (!usable)
      return failure("used-before-declaration", `A component precedes property '${name}'.`);
  }
  return ok(undefined);
}
