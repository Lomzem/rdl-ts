import {
  DEFAULT_LIMITS,
  freezeNew,
  provenanceForRange,
  type Diagnostic,
  type DiagnosticSeverity,
  type CoverageGap,
  type SourceRange,
  type SourceProvenance,
} from "../source/index.js";
import type { PreprocessResult, ExpandedUnit } from "../preprocess/index.js";
import type { PropertyValue, RdlValue, SymbolReference } from "../map/index.js";
import type { SyntaxNode, ComponentNode } from "../syntax/index.js";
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
/** Finds what a name stands for as an instance, which can come later in the source (5.1.4). */
export function placeOf(s: Scope, name: string) {
  for (let current: Scope | undefined = s; current; current = current.parent) {
    const isVisible = current === s ? current.name(name)?.instance : isSignal(current, name);
    if (isVisible) return { outer: current.owner, name };
  }
}
function isSignal(s: Scope, name: string) {
  const { instance, inline } = s.name(name) ?? {};
  const type = inline ?? (instance && lookup(s, instance.typeName)?.node);
  return type?.kind === "component" && type.componentKind === "signal";
}
export function pathTo(run: Session, outer: Draft | undefined, name: string) {
  const names = [name];
  for (let d = outer; d && run.spend(COST.scope); d = d.parent) names.push(d.name);
  return names.reverse().map((key) => ({ name: key }));
}
/** The time that a part of an elaboration takes, in the time of one instance. */
export const COST = {
  instance: 1,
  statement: 0.1,
  value: 0.3,
  parameter: 0.5,
  step: 0.05,
  /** One outer scope, or one part of a path, in the search for a name. */
  scope: 0.01,
  message: 0.5,
  reference: 0.3,
  character: 1 / 4000,
  bit: 1 / 4000,
};
const endOf = (range: SourceRange): SourceRange => ({ ...range, start: range.end });
/**
 * Finds the scope of the parameter that a name stands for at one place. An earlier local instance or
 * an earlier outer signal of the same name hides an outer parameter. No other instance does.
 */
export function parameterScope(
  run: Session,
  s: Scope,
  name: string,
  use: SourceRange,
): Scope | undefined {
  for (let current: Scope | undefined = s; current; current = current.parent) {
    if (current.parameters.has(name)) return current;
    const instance = current.name(name)?.instance;
    if (!instance || !run.before(endOf(instance.range), use)) continue;
    if (current === s || isSignal(current, name)) return;
  }
}
/** Whether this scope or an outer one has a parameter without a value. */
export function hasUnknownParameter(s: Scope): boolean {
  for (let current: Scope | undefined = s; current; current = current.parent)
    if (current.unknownParameters) return true;
  return false;
}
export class Session {
  readonly root = new Scope();
  readonly udps = new Map<string, Udp>();
  readonly paths = new Drafts();
  readonly building = new Set<ComponentNode>();
  readonly instantiated = new Set<ComponentNode>();
  readonly repeated = new Set<ComponentNode>();
  /** The value of each assignment that is the same for all instances of a repeated component. */
  readonly constants = new Map<object, PropertyValue & { state: "known" }>();
  readonly evaluating = new Set<SyntaxNode>();
  readonly diagnostics = new Map<string, Diagnostic>();
  readonly gaps: CoverageGap[];
  readonly references = new Map<string, SymbolReference>();
  private readonly units = new Map<string, ExpandedUnit>();
  private readonly order = new Map<string, number>();
  private readonly ids = new Map<unknown, number>();
  exhausted = false;
  private instances: number;
  private work: number;
  addressOverlaps = 0;
  constructor(
    readonly input: ElaborateInput,
    expanded: PreprocessResult,
  ) {
    for (const diagnostic of expanded.diagnostics) this.diagnose(diagnostic);
    this.gaps = [...expanded.gaps];
    const { instances, repeatedInstances } = { ...DEFAULT_LIMITS, ...input.limits };
    this.instances = instances;
    this.work = input.files.reduce((sum, { text }) => sum + text.length, repeatedInstances);
    for (const [i, unit] of expanded.units.entries()) {
      this.units.set(unit.root, unit);
      this.order.set(unit.root, i);
    }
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
  /** Keeps one of the diagnostics that say the same about the same place. */
  diagnose(diagnostic: Diagnostic) {
    const { code, message, range } = diagnostic;
    const place = range && `${this.id(range.documentId)} ${range.start} ${range.end}`;
    this.diagnostics.set(`${code} ${place} ${message}`, diagnostic);
  }
  /** Returns false if no time or instance is left. After that, nothing is added or reported. */
  spend(work: number, range?: SourceRange, instances = 0) {
    if (this.exhausted) return false;
    this.work -= work;
    this.instances -= instances;
    if (this.work >= 0 && this.instances >= 0) return true;
    const limit = this.work < 0 ? "repeatedInstances" : "instances";
    const message = `Elaboration limit exceeded. Raise ${limit} to allow more.`;
    this.add("resource.instances", message, range, true);
    this.exhausted = true;
    return false;
  }
  warn(code: string, message: string, { range }: { range: SourceRange }) {
    this.report(code, message, range, false, "warning");
  }
  report(
    code: string,
    message: string,
    range?: SourceRange,
    gap = false,
    severity: DiagnosticSeverity = "error",
  ) {
    if (this.spend(COST.message + message.length * COST.character))
      this.add(code, message, range, gap, severity);
  }
  private add(
    code: string,
    message: string,
    range?: SourceRange,
    gap = false,
    severity: DiagnosticSeverity = "error",
  ) {
    const provenance = range && this.provenance(range);
    this.diagnose({
      code,
      message,
      severity,
      phase: code.startsWith("resource.") ? "resource" : "semantic",
      range: provenance?.range,
      provenance,
    });
    if (gap) this.gaps.push({ code, message, range: provenance?.range });
  }
  /** Numbers strings and histories, which can be long, so that no key contains them. */
  private id(item: unknown) {
    const id = this.ids.get(item) ?? this.ids.size;
    this.ids.set(item, id);
    return id;
  }
  reference(name: string, definition: SourceRange, use?: SourceRange) {
    if (!use || !this.spend(COST.reference)) return;
    const provenance = this.provenance(use);
    const ref = {
      name,
      definition: this.provenance(definition).range,
      range: provenance.range,
      generated: provenance.generated,
      provenance,
    };
    const { chain, logical, generated } = provenance;
    const places = [ref.definition, ref.range].map(
      (r) => `${this.id(r.documentId)} ${r.start} ${r.end}`,
    );
    const history = `${generated} ${this.id(chain)} ${this.id(logical?.file)} ${logical?.line}`;
    this.references.set(`${this.id(name)} ${places.join(" ")} ${history}`, ref);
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
export function stringify(v?: RdlValue) {
  return JSON.stringify(v, (_key, item: unknown) =>
    typeof item === "bigint" ? String(item) : item,
  );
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
export function enabled(v?: RdlValue) {
  return v !== undefined && (v.kind !== "boolean" || v.value);
}
export function member(d: Draft, name: string) {
  const v = value(d, name);
  return v?.kind === "enum" ? v.memberName : "";
}
export const writable = new Set(["w", "rw", "wr", "w1", "rw1"]);
export const componentKinds = new Set(["addrmap", "regfile", "reg", "field", "signal", "mem"]);
