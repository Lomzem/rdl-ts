import {
  pathAt,
  type ComponentNode,
  type EnumMemberNode,
  type InstanceNode,
  type SyntaxNode,
} from "../syntax/index.js";
import type { SourceDocument } from "../project/index.js";
import type { SourceRange } from "../source/index.js";

type Level = ComponentNode | "root";
type Find = (nodes: readonly SyntaxNode[], name: string) => readonly SyntaxNode[];
const contains = ({ start, end }: SourceRange, offset: number) => start <= offset && offset < end;
/** Whether a declaration is complete before a use (5.1.4). Undefined between two documents. */
const isBefore = ({ range }: SyntaxNode, use: SourceRange) =>
  range.documentId === use.documentId ? range.end <= use.start : undefined;
const typesIn: Find = (nodes, name) =>
  nodes.filter(
    (n) => (n.kind === "component" || n.kind === "enum" || n.kind === "struct") && n.name === name,
  );
const anonymousIn: Find = (nodes, name) =>
  nodes.filter((n) => n.kind === "component" && n.anonymous && n.instances[0]?.name === name);
const instancesIn: Find = (nodes, name) =>
  nodes
    .flatMap((n) => (n.kind === "component" ? n.instances : n))
    .filter((n) => n.kind === "instance" && n.name === name);
/** The components with a body around an offset, from the innermost one. */
function levelsAt(document: SourceDocument, offset: number): Level[] {
  const levels: Level[] = ["root"];
  for (const node of pathAt(document, offset))
    if (node.kind === "component" && node.bodyRange && contains(node.bodyRange, offset))
      levels.unshift(node);
  return levels;
}
/**
 * Finds what a name means from the source alone, also in a component without an instance. Gives
 * undefined if a directive, a macro or a second declaration can change the answer.
 */
export class Scopes {
  constructor(private readonly documents: ReadonlyMap<string, SourceDocument>) {}
  private levelsAt(range: SourceRange): readonly Level[] {
    const document = this.documents.get(range.documentId);
    return document ? levelsAt(document, range.start) : [];
  }
  private nodesOf(level: Level) {
    if (level !== "root") return level.body;
    return [...this.documents.values()].flatMap(({ nodes }) => nodes);
  }
  private isWhole(level: Level) {
    return level === "root" ? !this.nodesOf(level).some((n) => n.recovered) : !level.recovered;
  }
  /** The declarations that a type name can mean. More than one if a directive can choose. */
  private typesAt(range: SourceRange, name: string) {
    const levels = this.levelsAt(range),
      all: SyntaxNode[] = [];
    search: for (const find of [typesIn, anonymousIn])
      for (const level of levels) {
        const found = find(this.nodesOf(level), name);
        all.push(...found);
        if (this.isWhole(level) && found.some((node) => isBefore(node, range))) break search;
      }
    const early = all.filter((node) => isBefore(node, range) !== false);
    return early.length ? early : all;
  }
  /** The component that an instance has as its type. */
  componentOf(instance: InstanceNode): ComponentNode | undefined {
    const document = this.documents.get(instance.documentId);
    const owner = document && pathAt(document, instance.range.start).at(-2);
    if (owner?.kind === "component" && owner.instances.includes(instance)) return owner;
    const [type, other] = this.typesAt(instance.range, instance.typeName);
    return !other && type?.kind === "component" ? type : undefined;
  }
  /** What the last name of a path means, or "nothing" if the source has no such instance. */
  at(range: SourceRange, [head = "", ...tail]: readonly string[]) {
    const [own] = this.levelsAt(range);
    if (!own || !this.isWhole(own)) return;
    let [found, other] = instancesIn(this.nodesOf(own), head);
    for (const name of tail) {
      const component = found?.kind === "instance" ? this.componentOf(found) : undefined;
      if (other || !component || component.recovered) return;
      [found, other] = instancesIn(component.body, name);
      if (!found) return "nothing";
    }
    return other ? undefined : found;
  }
  /** Whether a name at this place can mean a type, which no nearer one hides. */
  reachesType(range: SourceRange, name: string, type: SyntaxNode): boolean {
    return this.typesAt(range, name).includes(type);
  }
  /** Whether a type name at this place can mean an anonymous component by its first instance. */
  reachesAnonymous(range: SourceRange, instance: InstanceNode): boolean {
    return this.typesAt(range, instance.name).some(
      (n) => n.kind === "component" && n.instances[0] === instance,
    );
  }
  /** Whether a name in a value means an instance or a parameter, and so not an enumeration. */
  isHidden(range: SourceRange, name: string): boolean {
    const [own] = this.levelsAt(range);
    if (!own || own === "root" || own.recovered) return false;
    return own.parameters.some((p) => p.name === name) || instancesIn(own.body, name).length > 0;
  }
  /** Whether a name at this place can mean an instance. Only a signal is visible in inner bodies. */
  reachesInstance(range: SourceRange, instance: InstanceNode): boolean {
    const [own, ...outer] = this.levelsAt(range);
    const has = (level: Level) =>
      instancesIn(this.nodesOf(level), instance.name).includes(instance);
    if (own && has(own)) return true;
    const kind = instance.componentKind ?? this.componentOf(instance)?.componentKind;
    return (kind === undefined || kind === "signal") && outer.some(has);
  }
  /** Whether a name after `::` can mean a member of an enumeration. */
  reachesMember(range: SourceRange, type: string, member: EnumMemberNode): boolean {
    return this.typesAt(range, type).some((n) => n.children.includes(member));
  }
}
