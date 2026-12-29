import type {
  EnumDeclaration,
  EnumProperty,
  Instance,
  ResetMember,
  VisibleEnum,
} from "../map/index.js";
import { enumsIn, type ExpressionNode } from "../syntax/index.js";
import { freezeNew, named, provenanceForRange, type SourceRange } from "../source/index.js";
import { FieldProperties } from "./field-properties.js";
import type { Part } from "./parts.js";
import type { Places } from "./places.js";
import type { DeclaredType, Scope } from "./scope.js";
import type { Source } from "./source.js";
import { endOf, identifier, lookup, type Session } from "./session.js";
import type { Draft } from "./types.js";

function unwrapped(ast: ExpressionNode | undefined) {
  while (ast?.kind === "parenthesized") ast = ast.expression;
  return ast;
}
/** The member must survive the conversion to a number, including any explicit cast. */
export function resetMember(
  run: Session,
  scope: Scope,
  ast: ExpressionNode | undefined,
  value: bigint,
): ResetMember | undefined {
  ast = unwrapped(ast);
  if (ast?.kind === "cast") {
    const { target } = ast;
    if (
      target.kind !== "identifier" ||
      target.escaped ||
      !["bit", "longint", "longint unsigned"].includes(target.name)
    )
      return;
    ast = unwrapped(ast.operand);
  }
  if (ast?.kind !== "select" || ast.operator !== "::" || ast.base.kind !== "identifier") return;
  const {
    base: { name: type, range },
    name,
  } = ast;
  const binding = lookup(run, scope, type, range, true);
  if (binding?.node.kind !== "enum") return;
  const known = binding.scope.enums.get(type);
  if (known && named(known.members, name)?.value === value)
    return { type, name, definition: identifier(binding.node) };
}

/** A field can outlive an edit to the enclosing top. Only the local types stay with the field. */
export interface View {
  readonly types: "root" | "top" | readonly DeclaredType[];
  readonly use?: SourceRange;
  readonly outer?: View;
}
export function viewOf(run: Session, scope: Scope, use?: SourceRange): View {
  const { owner, parent } = scope;
  if (!owner || !parent) return { types: "root", use };
  if (owner === run.top) return { types: "top", use };
  const outer = (owner.outerView ??= viewOf(run, parent, owner.declaration.range));
  return scope.types ? { types: scope.types, use, outer } : outer;
}
function atAssignment(run: Session, d: Draft, property: EnumProperty) {
  const own =
    d.scope.types &&
    d.declaration.body.find(
      (node) =>
        node.kind === "assignment" && !node.default && !node.dynamic && node.property === property,
    );
  return viewOf(run, d.scope, own?.range);
}
export function keepViews(run: Session, d: Draft) {
  const encode = d.encodeView ?? atAssignment(run, d, "encode");
  const reset =
    d.resetView ?? (d.encodeView || d.scope.types ? atAssignment(run, d, "reset") : encode);
  FieldProperties.setViews(d.properties, encode, reset);
}

/** Resolves statement-relative places against this map, including fields kept across edits. */
export class EnumNames {
  private readonly root: DeclaredType[] = [];
  private readonly top: DeclaredType[] = [];
  private readonly outer: View;
  private readonly visible = new WeakMap<DeclaredType, VisibleEnum>();
  constructor(
    private readonly places: Places,
    parts: readonly Part[],
    top?: SourceRange,
  ) {
    this.outer = { types: "root", use: top };
    for (const part of parts)
      if (part.types) for (const type of part.types) (type.atTop ? this.top : this.root).push(type);
  }
  of(field: Instance, property: EnumProperty): readonly VisibleEnum[] {
    const found: VisibleEnum[] = [],
      seen = new Set<string>();
    let view = FieldProperties.viewOf(field.properties, property);
    while (view) {
      const types = typeof view.types === "string" ? this[view.types] : view.types;
      const place = view.use && types.length ? this.places.position(view.use) : Infinity;
      for (const type of types) {
        const { name, range, nameRange, definition } = type;
        if (this.places.position(endOf(range)) > place) break;
        if (seen.has(name)) continue;
        seen.add(name);
        if (!definition || !nameRange) continue;
        let known = this.visible.get(type);
        if (!known) {
          known = freezeNew({
            name,
            nameRange: this.places.provenance(nameRange).range,
            source: this.places.provenance(range),
            definition,
          });
          this.visible.set(type, known);
        }
        found.push(known);
      }
      view = view.types === "top" ? this.outer : view.outer;
    }
    return Object.freeze(found);
  }
}
/** Every enum of the source, without an elaboration. */
export function declaredEnums({ units }: Source): readonly EnumDeclaration[] {
  return freezeNew(
    units.flatMap(({ expanded: { root, provenance }, outline }) =>
      enumsIn(outline).map(({ name, nameAt, start, end }) => ({
        name,
        nameRange: provenanceForRange(provenance, root, nameAt).range,
        source: provenanceForRange(provenance, root, { start, end }),
      })),
    ),
  );
}
