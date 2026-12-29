import type { EnumDeclaration, EnumProperty, Instance, VisibleEnum } from "../map/index.js";
import { enumsIn } from "../syntax/index.js";
import { countLeading, freezeNew, provenanceForRange, type SourceRange } from "../source/index.js";
import type { Places } from "./places.js";
import type { Scope } from "./scope.js";
import type { Source } from "./source.js";
import { endOf, identifier } from "./session.js";
import type { Draft } from "./types.js";

/** The types of one body, in the order of the source. A type hides another one of an outer body. */
interface Body {
  readonly types: readonly Type[];
  readonly outer?: View;
}
interface Type {
  readonly name: string;
  /** Where the declaration is complete, so that its name counts. */
  readonly end: number;
  /** Absent for a component or a struct. */
  readonly known?: VisibleEnum;
}
/** The first types of a body, which stand before one place in it. */
interface View {
  readonly body: Body;
  readonly count: number;
}
/** Finds the enums that each field can name. Keeps no draft, because these take much memory. */
export class EnumNames {
  private readonly bodies = new Map<Scope, Body>();
  private readonly views = new Map<Instance, Record<EnumProperty, View>>();
  constructor(
    private readonly places: Places,
    roots: readonly Draft[],
    instances: readonly Instance[],
  ) {
    this.visit(roots, instances);
    this.bodies.clear();
  }
  /** An inner enum comes first. */
  of(field: Instance, property: EnumProperty): readonly VisibleEnum[] {
    const found: VisibleEnum[] = [],
      seen = new Set<string>();
    for (let view = this.views.get(field)?.[property]; view; view = view.body.outer)
      for (const { name, known } of view.body.types.slice(0, view.count)) {
        if (known && !seen.has(name)) found.push(known);
        seen.add(name);
      }
    return Object.freeze(found);
  }
  /** A map has the present instances, in the same order. */
  private visit(drafts: readonly Draft[], instances: readonly Instance[]) {
    for (const [i, d] of drafts.filter(({ present }) => present).entries()) {
      const instance = instances[i];
      if (!instance) continue;
      if (d.kind === "field") {
        this.views.set(instance, {
          encode: this.atAssignment(d, "encode"),
          reset: this.atAssignment(d, "reset"),
        });
      }
      this.visit(d.children, instance.children);
    }
  }
  private atAssignment(d: Draft, property: EnumProperty) {
    const override = d.enumOverrides?.[property];
    if (override) return this.viewOf(override.scope, override.use);
    const own = d.declaration.body.find(
      (node) =>
        node.kind === "assignment" && !node.default && !node.dynamic && node.property === property,
    );
    return this.viewOf(d.scope, own?.range);
  }
  /** What a place in a body can name, or its end if no place is given. */
  private viewOf(scope: Scope, use?: SourceRange): View {
    const body = this.bodyOf(scope),
      { types, outer } = body;
    if (!types.length && outer) return outer;
    const place = use ? this.places.position(use) : Infinity;
    return { body, count: countLeading(types, ({ end }) => end <= place) };
  }
  private bodyOf(scope: Scope): Body {
    const known = this.bodies.get(scope);
    if (known) return known;
    const { parent, owner } = scope;
    const types: Type[] = [];
    for (const [name, node] of scope.types()) {
      const definition = node.kind === "enum" ? scope.enums.get(name) : undefined;
      const known = definition && {
        name,
        nameRange: this.places.provenance(identifier(node)).range,
        source: this.places.provenance(node.range),
        definition,
      };
      const end = this.places.position(endOf(node.range));
      types.push({ name, end, known: known && freezeNew(known) });
    }
    types.sort((a, b) => a.end - b.end);
    const outer = parent && this.viewOf(parent, owner?.declaration.range);
    const body = { types, outer };
    this.bodies.set(scope, body);
    return body;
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
