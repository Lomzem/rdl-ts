import { DEFAULT_LIMITS, type DiagnosticSeverity, type SourceRange } from "../source/index.js";
import type { Assigned, RdlValue } from "../map/index.js";
import type { SyntaxNode, ComponentNode } from "../syntax/index.js";
import { Drafts } from "./drafts.js";
import { Findings, type Finding } from "./findings.js";
import type { Places } from "./places.js";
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
/**
 * The time that a part of an elaboration takes. An instance takes 4,000 units. All costs are whole
 * numbers, so their sum does not depend on the order.
 */
export const COST = {
  instance: 4000,
  statement: 400,
  value: 1200,
  parameter: 2000,
  step: 200,
  /** One outer scope, or one part of a path, in the search for a name. */
  scope: 40,
  message: 2000,
  reference: 1200,
  /** One bit of a number, or one character of a name or a message. */
  character: 1,
};
const UNIT = COST.instance;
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
  readonly constants = new Map<object, Assigned>();
  readonly evaluating = new Set<SyntaxNode>();
  readonly findings = new Findings();
  failed = false;
  exhausted = false;
  private instances: number;
  private work: number;
  addressOverlaps = 0;
  constructor(
    readonly input: ElaborateInput,
    readonly places: Places,
    /** Whether to keep the references, which take more memory than the map. */
    private readonly indexed: boolean,
  ) {
    const { instances, repeatedInstances } = { ...DEFAULT_LIMITS, ...input.limits };
    this.instances = instances;
    this.work = input.files.reduce((sum, { text }) => sum + text.length, repeatedInstances) * UNIT;
  }
  before(def: SourceRange, use: SourceRange) {
    return this.places.position(def) <= this.places.position(use);
  }
  /** Returns false if no time or instance is left. After that, nothing is added or reported. */
  spend(work: number, range?: SourceRange, instances = 0) {
    if (this.exhausted) return false;
    this.work -= work;
    this.instances -= instances;
    if (this.work >= 0 && this.instances >= 0) return true;
    const limit = this.work < 0 ? "repeatedInstances" : "instances";
    const message = `Elaboration limit exceeded. Raise ${limit} to allow more.`;
    this.add({ code: "resource.instances", message, range, gap: true, severity: "error" });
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
      this.add({ code, message, range, gap, severity });
  }
  /** Reports a part of the source that the analysis does not cover, without a diagnostic. */
  gap(code: string, message: string, range: SourceRange) {
    this.add({ code, message, range, gap: true });
  }
  private add(finding: Omit<Finding, "phase">) {
    const phase = finding.code.startsWith("resource.") ? "resource" : "semantic";
    this.findings.add({ ...finding, phase });
    if (finding.severity === "error") this.failed = true;
  }
  reference(name: string, definition: SourceRange, use?: SourceRange) {
    if (use && this.spend(COST.reference) && this.indexed)
      this.findings.reference({ name, definition, range: use });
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
