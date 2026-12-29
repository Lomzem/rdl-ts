import {
  DEFAULT_LIMITS,
  type DiagnosticSeverity,
  type SourceRange,
  type ToolDifference,
} from "../source/index.js";
import type { Assigned, RdlValue } from "../map/index.js";
import type { SyntaxNode, ComponentNode, InstanceNode } from "../syntax/index.js";
import { Drafts } from "./drafts.js";
import type { Finding } from "./findings.js";
import type { Item, OtherPlace } from "./allocation.js";
import { Part, type Level } from "./parts.js";
import type { Places } from "./places.js";
import { Scope } from "./scope.js";
import type { Draft, ElaborateInput, Udp, Binding } from "./types.js";
/** Whether a declaration is complete before a use of its name (5.1.4). */
const isDeclared = (run: Session, { range }: SyntaxNode, use?: SourceRange) =>
  !use || run.before(endOf(range), use);
/**
 * Finds the nearest type that is declared before its use. The name of an anonymous component counts
 * only if no type has that name of its own, as `systemrdl-compiler` has only these. If no
 * declaration is early enough, gives the nearest one, so that the caller can report the order.
 */
export function lookup(
  run: Session,
  s: Scope,
  name: string,
  use?: SourceRange,
  explicitOnly = false,
): Binding | undefined {
  let nearest: Binding | undefined, unnamed: Binding | undefined;
  for (let current: Scope | undefined = s; current; current = current.parent) {
    const { type, anonymous } = current.name(name) ?? {};
    if (type && isDeclared(run, type.node, use)) return type;
    if (!explicitOnly && anonymous && isDeclared(run, anonymous.node, use)) unnamed ??= anonymous;
    nearest ??= type ?? (explicitOnly ? undefined : anonymous);
  }
  return unnamed ?? nearest;
}
/** Finds an anonymous component that is nearer to the use of a name than any type of that name. */
export function nearerAnonymous(run: Session, s: Scope, name: string, use: SourceRange) {
  for (let current: Scope | undefined = s; current; current = current.parent) {
    const { type, anonymous } = current.name(name) ?? {};
    if (type && isDeclared(run, type.node, use)) return;
    if (anonymous && isDeclared(run, anonymous.node, use)) return anonymous.node;
  }
}
export function identifier(node: SyntaxNode) {
  if (node.kind === "component" && node.anonymous)
    return node.instances[0]?.nameRange ?? node.range;
  return node.nameRange ?? node.range;
}
interface Place {
  readonly outer?: Draft;
  readonly node: InstanceNode;
  /** Whether the instance is in a component that has none itself. */
  readonly isUnused: boolean;
}
/**
 * Finds what a name stands for as an instance. Prefers one that is declared before its use, but an
 * instance can also come later in the source (5.1.4).
 */
export function placeOf(run: Session, s: Scope, name: string, use?: SourceRange) {
  let nearest: Place | undefined;
  for (let current: Scope | undefined = s; current; current = current.parent) {
    const instance = current.name(name)?.instance;
    if (!instance || (current !== s && !isSignal(run, current, name))) continue;
    const { owner: outer, parent } = current,
      place = { outer, node: instance, isUnused: !outer && !!parent };
    if (isDeclared(run, instance, use)) return place;
    nearest ??= place;
  }
  return nearest;
}
function isSignal(run: Session, s: Scope, name: string) {
  const { instance, inline } = s.name(name) ?? {};
  const type = inline ?? (instance && lookup(run, s, instance.typeName, instance.range)?.node);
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
/** What a compilation has used of its limits. */
export interface Spent {
  readonly instances: number;
  readonly work: number;
}
/** What the top gives to the layout of each instance in it. */
export interface Context {
  readonly msb0: boolean;
  readonly inferred: boolean;
  readonly mode: string;
  readonly alignment: bigint;
}
export const nothing: Spent = { instances: 0, work: 0 };
const UNIT = COST.instance;
export const endOf = (range: SourceRange): SourceRange => ({ ...range, start: range.end });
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
    if (current === s || isSignal(run, current, name)) return;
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
  /** What the current work belongs to. */
  part: Part;
  /** The draft of the top. */
  top?: Draft;
  /** True if a statement can change the results of others in a way that no name shows. */
  crosses = false;
  failed = false;
  exhausted = false;
  private instances: number;
  private work: number;
  addressOverlaps = 0;
  /** The places in `systemrdl-compiler` that differ, if a caller asks for them. */
  otherPlaces?: Map<Item, OtherPlace>;
  private byId?: ReadonlyMap<string, Part>;
  constructor(
    /** Whether this elaborates only some statements, because the others did not change. */
    readonly isPartial: boolean,
    readonly input: ElaborateInput,
    readonly places: Places,
    /** Whether to keep the references, which take more memory than the map. */
    private readonly indexed: boolean,
    private readonly levels: readonly Level[],
    /** What belongs to no statement but the top. */
    readonly self: Part,
    spent: Spent,
  ) {
    const { instances, repeatedInstances } = { ...DEFAULT_LIMITS, ...input.limits };
    this.instances = instances - spent.instances;
    this.work = input.files.reduce((sum, { text }) => sum + text.length, repeatedInstances) * UNIT;
    this.available = { instances, work: this.work };
    this.work -= spent.work;
    this.part = self;
    this.mergeTop = ({ children }) => children;
  }
  private readonly available: Spent;
  get spent(): Spent {
    const { available, instances, work } = this;
    return { instances: available.instances - instances, work: available.work - work };
  }
  /** Visits statements. What a visit finds belongs to its statement. */
  each(nodes: readonly SyntaxNode[], visit: (node: SyntaxNode) => void): void {
    let parts: readonly Part[] | undefined;
    for (const level of this.levels) if (level.nodes === nodes) parts = level.parts;
    if (!parts) return nodes.forEach(visit);
    const outer = this.part;
    for (const [i, node] of nodes.entries()) {
      this.part = parts[i] ?? outer;
      visit(node);
    }
    this.part = outer;
  }
  /** Gives all instances of the top, also those of statements that did not change. */
  mergeTop: (d: Draft, context: Context) => readonly Item[];
  /** Whether a scope belongs to the source or to the top, so that several statements share it. */
  isShared({ owner, parent }: Scope) {
    return owner ? owner === this.top : !parent;
  }
  /** Notes that all instances depend on a statement. */
  fix(part: Part) {
    part.role = "fixed";
    if (this.isPartial && !part.kept) this.crosses = true;
  }
  /** Runs work that belongs to a declaration, whichever statement needs it first. */
  within<T>(s: Scope, { range }: SyntaxNode, work: () => T): T {
    const outer = this.part;
    if (this.isShared(s)) this.part = this.partById(range.documentId) ?? outer;
    const result = work();
    this.part = outer;
    return result;
  }
  /** Runs work for a fact that no part of the source asks for, so it reports nothing. */
  quietly<T>(work: () => T): T {
    const { part, failed, exhausted, instances, work: left } = this;
    this.part = new Part("", []);
    const result = work();
    Object.assign(this, { part, failed, exhausted, instances, work: left });
    return result;
  }
  private partById(id: string) {
    this.byId ??= new Map(this.levels.flatMap(({ parts }) => parts.map((part) => [part.id, part])));
    return this.byId.get(id);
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
  /** Warns of a value that `systemrdl-compiler` gives in another way. */
  differ(code: string, message: string, range: SourceRange, toolDifference: ToolDifference) {
    if (this.spend(COST.message + message.length * COST.character))
      this.add({ code, message, range, gap: false, severity: "warning", toolDifference });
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
  /** Reports a name that has no declaration. */
  unknown(code: string, kind: string, name: string, range?: SourceRange) {
    const message = `Unknown ${kind} '${name}'.`;
    if (this.spend(COST.message + message.length * COST.character))
      this.add({ code, message, range, gap: false, severity: "error", unknown: name });
  }
  /** Reports a part of the source that the analysis does not cover, without a diagnostic. */
  gap(code: string, message: string, range: SourceRange) {
    this.add({ code, message, range, gap: true });
  }
  private add(finding: Omit<Finding, "phase">) {
    const phase = finding.code.startsWith("resource.") ? "resource" : "semantic";
    this.part.findings.add({ ...finding, phase });
    if (finding.severity === "error") this.failed = true;
  }
  reference(name: string, definition: SourceRange, use?: SourceRange) {
    if (use && this.spend(COST.reference) && this.indexed)
      this.part.findings.reference({ name, definition, range: use });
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
type Valued = Pick<Draft, "properties">;
export function value(d: Valued, name: string) {
  const p = d.properties[name];
  return p?.state === "known" ? p.value : undefined;
}
export function stringify(v?: RdlValue) {
  return JSON.stringify(v, (_key, item: unknown) =>
    typeof item === "bigint" ? String(item) : item,
  );
}
export function builtin(d: Valued, name: string) {
  const p = d.properties[name];
  return p?.state === "known" && p.origin === "builtin";
}
export function int(d: Valued, name: string, fallback = 0n) {
  const v = value(d, name);
  return v?.kind === "integer" ? v.value : fallback;
}
export function flag(d: Valued, name: string) {
  const v = value(d, name);
  return v?.kind === "boolean" && v.value;
}
export function enabled(v?: RdlValue) {
  return v !== undefined && (v.kind !== "boolean" || v.value);
}
export function member(d: Valued, name: string) {
  const v = value(d, name);
  return v?.kind === "enum" ? v.memberName : "";
}
export const readable = new Set(["r", "rw", "wr", "rw1"]);
export const writable = new Set(["w", "rw", "wr", "w1", "rw1"]);
export const componentKinds = new Set(["addrmap", "regfile", "reg", "field", "signal", "mem"]);
