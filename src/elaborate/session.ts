import {
  freezeNew,
  provenanceForRange,
  type Diagnostic,
  type CoverageGap,
  type SourceRange,
  type SourceProvenance,
} from "../source/index.js";
import type { PreprocessResult, ExpandedUnit } from "../preprocess/index.js";
import type { PropertyValue, SymbolReference } from "../map/index.js";
import type { SyntaxNode, ComponentNode } from "../syntax/index.js";
import { reservedEnumValue } from "../values/index.js";
import { Drafts } from "./drafts.js";
import { Scope } from "./scope.js";
import type { Draft, ElaborateInput, Udp, Binding } from "./types.js";
export function lookup(s: Scope, name: string, explicitOnly = false): Binding | undefined {
  for (let current: Scope | undefined = s; current; current = current.parent) {
    const found = current.name(name);
    const binding = found?.type ?? (explicitOnly ? undefined : found?.anonymous);
    if (binding) return binding;
  }
}
export function typeName(node: ComponentNode) {
  return node.name ?? node.instances[0]?.name;
}
export function identifier(node: SyntaxNode) {
  if (node.kind === "component" && node.anonymous)
    return node.instances[0]?.nameRange ?? node.range;
  return node.nameRange ?? node.range;
}
export function instancePath(s: Scope, name: string): string | undefined {
  for (let current: Scope | undefined = s; current; current = current.parent) {
    if (current.name(name)?.instance) return current.owner ? current.owner.path + "." + name : name;
    if (current.owner?.name === name) return current.owner.path;
  }
}
/** Serializes macro history only when there is some, because a large map has many references. */
function referenceKey({ name, definition, range, provenance }: SymbolReference) {
  const { documentId, start, end } = definition;
  const history = provenance?.chain || provenance?.logical ? JSON.stringify(provenance) : "";
  const files = JSON.stringify([documentId, range.documentId]);
  return `${name} ${start} ${end} ${range.start} ${range.end} ${provenance?.generated} ${files}${history}`;
}
export class Session {
  readonly root = new Scope();
  readonly udps = new Map<string, Udp>();
  readonly paths = new Drafts();
  readonly building = new Set<ComponentNode>();
  readonly instantiated = new Set<ComponentNode>();
  readonly repeated = new Set<ComponentNode>();
  /** Reserved enumerators, such as `rw`, that some declaration hides. */
  readonly shadowed = new Set<string>();
  /** The value of each assignment that is the same for all instances of a repeated component. */
  readonly constants = new Map<object, PropertyValue>();
  readonly evaluating = new Set<SyntaxNode>();
  readonly diagnostics: Diagnostic[];
  readonly gaps: CoverageGap[];
  readonly references = new Map<string, SymbolReference>();
  private readonly units = new Map<string, ExpandedUnit>();
  private readonly order = new Map<string, number>();
  count = 0;
  addressOverlaps = 0;
  constructor(
    readonly input: ElaborateInput,
    expanded: PreprocessResult,
  ) {
    this.diagnostics = [...expanded.diagnostics];
    this.gaps = [...expanded.gaps];
    for (const [i, unit] of expanded.units.entries()) {
      this.units.set(unit.root, unit);
      this.order.set(unit.root, i);
    }
  }
  declare(name: string) {
    if (reservedEnumValue(name)) this.shadowed.add(name);
  }
  provenance(range: SourceRange): SourceProvenance {
    const unit = this.units.get(range.documentId);
    return unit
      ? provenanceForRange(unit.provenance, unit.root, range)
      : freezeNew({ range, generated: false });
  }
  before(def: SourceRange, use: SourceRange) {
    const a = this.order.get(def.documentId),
      b = this.order.get(use.documentId);
    return a === undefined || b === undefined || a < b || (a === b && def.start <= use.start);
  }
  report(code: string, message: string, range?: SourceRange, gap = false) {
    const provenance = range && this.provenance(range);
    this.diagnostics.push({
      code,
      message,
      severity: "error",
      phase: code.startsWith("resource.") ? "resource" : "semantic",
      range: provenance?.range,
      provenance,
    });
    if (gap) this.gaps.push({ code, message, range: provenance?.range });
  }
  reference(name: string, definition: SourceRange, use?: SourceRange) {
    if (!use) return;
    const provenance = this.provenance(use);
    const ref = {
      name,
      definition: this.provenance(definition).range,
      range: provenance.range,
      generated: provenance.generated,
      provenance,
    };
    this.references.set(referenceKey(ref), ref);
  }
  use(name: string, definition: SourceRange, use?: SourceRange) {
    this.reference(name, definition, use);
    if (use && !this.before(definition, use))
      this.report(
        "name.before-declaration",
        `Identifier '${name}' is used before declaration.`,
        use,
      );
  }
}
export function value(d: Draft, name: string) {
  const p = d.properties[name];
  return p?.state === "known" ? p.value : undefined;
}
export function builtin(d: Draft, name: string) {
  const p = d.properties[name];
  return p?.state === "known" && p.origin === "builtin";
}
export function int(d: Draft, name: string, fallback = 0n) {
  const v = value(d, name);
  return v?.kind === "integer" ? v.value : fallback;
}
export function flag(d: Draft, name: string) {
  const v = value(d, name);
  return v?.kind === "boolean" && v.value;
}
export function member(d: Draft, name: string) {
  const v = value(d, name);
  return v?.kind === "enum" ? v.memberName : "";
}
export const writable = new Set(["w", "rw", "wr", "w1", "rw1"]);
export const componentKinds = new Set(["addrmap", "regfile", "reg", "field", "signal", "mem"]);
