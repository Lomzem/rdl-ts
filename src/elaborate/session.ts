import {
  provenanceForRange,
  type Diagnostic,
  type CoverageGap,
  type SourceRange,
  type SourceProvenance,
} from "../source/index.js";
import type { PreprocessResult, ExpandedUnit } from "../preprocess/index.js";
import type { SymbolReference } from "../map/index.js";
import type { SyntaxNode, ComponentNode } from "../syntax/index.js";
import type { Draft, Scope, ElaborateInput, Udp, Binding } from "./types.js";
export function scope(parent?: Scope): Scope {
  return {
    parent,
    types: new Map(),
    instances: new Map(),
    parameters: new Map(),
    defaults: new Map(),
    enums: new Map(),
  };
}
export function lookup(s: Scope, name: string): Binding | undefined {
  for (let current: Scope | undefined = s; current; current = current.parent) {
    const found = current.types.get(name);
    if (found) return found;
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
    if (current.instances.has(name)) return current.owner ? current.owner.path + "." + name : name;
    if (current.owner?.name === name) return current.owner.path;
  }
}
export class Session {
  readonly root = scope();
  readonly udps = new Map<string, Udp>();
  readonly paths = new Map<string, Draft>();
  readonly building = new Set<ComponentNode>();
  readonly instantiated = new Set<ComponentNode>();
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
  provenance(range: SourceRange): SourceProvenance {
    const unit = this.units.get(range.documentId);
    return unit
      ? provenanceForRange(unit.provenance, unit.root, range)
      : { range, generated: false };
  }
  propertyTypeRange(attribute: SourceRange, name: string) {
    const unit = this.units.get(attribute.documentId);
    if (!unit) return;
    const source = unit.text.slice(attribute.start, attribute.end);
    // Unlike a struct member, a UDP type attribute has no typeRange in SyntaxNode.
    const visible = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gu, (match) =>
      " ".repeat(match.length),
    );
    const offset = visible.indexOf(name, visible.indexOf("=") + 1);
    if (offset < 0) return;
    const start = attribute.start + offset;
    return { documentId: attribute.documentId, start, end: start + name.length };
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
    this.references.set(JSON.stringify(ref), ref);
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
export const componentKinds = new Set(["addrmap", "regfile", "reg", "field", "signal", "mem"]);
