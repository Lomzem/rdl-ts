import {
  pathAt,
  type ComponentNode,
  type EnumMemberNode,
  type InstanceNode,
  type PropertyDeclarationNode,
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
/** Whether a name means a declaration, or "maybe" if the source alone does not tell. */
export type Certainty = "yes" | "maybe" | "no";
/**
 * Finds what a name means from the source alone, also in a component without an instance. A
 * directive, a macro or a second declaration can change the answer.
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
  /** The declarations that a type name can mean, and whether there can be no other one. */
  private typesAt(range: SourceRange, name: string) {
    const levels = this.levelsAt(range),
      all: SyntaxNode[] = [];
    let isWhole = true;
    search: for (const find of [typesIn, anonymousIn])
      for (const level of levels) {
        const found = find(this.nodesOf(level), name);
        all.push(...found);
        isWhole &&= this.isWhole(level);
        if (this.isWhole(level) && found.some((node) => isBefore(node, range))) break search;
      }
    const early = all.filter((node) => isBefore(node, range) !== false);
    return { types: early.length ? early : all, isCertain: isWhole && early.length === 1 };
  }
  private meansType(range: SourceRange, name: string, test: (type: SyntaxNode) => boolean) {
    const { types, isCertain } = this.typesAt(range, name);
    if (!types.some(test)) return "no";
    return isCertain ? "yes" : "maybe";
  }
  /** Whether another declaration of the same body has the name of this one. */
  isRepeated(node: SyntaxNode): boolean {
    const { documentId, start } = node.range;
    if (!("name" in node) || !node.name) return false;
    const { kind, name } = node;
    if (kind === "property" || kind === "enumMember" || kind === "structMember") {
      const document = this.documents.get(documentId),
        path = document ? pathAt(document, start) : [],
        siblings = path.at(path.indexOf(node) - 1)?.children ?? [];
      const all = kind === "property" ? (document?.nodes ?? []) : siblings;
      return all.some((n) => n !== node && n.kind === kind && n.name === name);
    }
    const level = this.levelsAt(node.range).find((l) => l === "root" || l.range.start < start);
    if (!level || !this.isWhole(level)) return false;
    const isInstance = node.kind === "instance";
    if (isInstance && level !== "root" && level.parameters.some((p) => p.name === node.name))
      return true;
    const all = (isInstance ? instancesIn : typesIn)(this.nodesOf(level), node.name);
    return all.includes(node) && all.some((n) => n !== node && n.range.documentId === documentId);
  }
  /** The component that an instance has as its type, if only one can be it. */
  componentOf(instance: InstanceNode) {
    const document = this.documents.get(instance.documentId);
    const owner = document && pathAt(document, instance.range.start).at(-2);
    if (owner?.kind === "component" && owner.instances.includes(instance))
      return { component: owner, isCertain: true };
    const { types, isCertain } = this.typesAt(instance.range, instance.typeName);
    const [type, other] = types;
    return !other && type?.kind === "component" ? { component: type, isCertain } : undefined;
  }
  /** Whether the last name of a path means an instance. */
  path(
    range: SourceRange,
    [head = "", ...tail]: readonly string[],
    target: InstanceNode,
  ): Certainty {
    const [own] = this.levelsAt(range);
    if (!own || !this.isWhole(own)) return "maybe";
    let [found, other] = instancesIn(this.nodesOf(own), head),
      isCertain = true;
    for (const name of tail) {
      const type = found?.kind === "instance" ? this.componentOf(found) : undefined;
      if (other || !type || type.component.recovered) return "maybe";
      isCertain &&= type.isCertain;
      [found, other] = instancesIn(type.component.body, name);
      if (!found) return "no";
    }
    if (!found || other) return "maybe";
    if (found !== target) return "no";
    return isCertain ? "yes" : "maybe";
  }
  /** Whether a name at this place means a type, which no nearer one hides. */
  type(range: SourceRange, name: string, type: SyntaxNode): Certainty {
    return this.meansType(range, name, (found) => found === type);
  }
  /** Whether a type name at this place means an anonymous component by its first instance. */
  anonymous(range: SourceRange, instance: InstanceNode): Certainty {
    const isOwner = (n: SyntaxNode) => n.kind === "component" && n.instances[0] === instance;
    return this.meansType(range, instance.name, isOwner);
  }
  /** Whether a name in a value means an instance or a parameter, and so not an enumeration. */
  isHidden(range: SourceRange, name: string): boolean {
    const [own] = this.levelsAt(range);
    if (!own || own === "root" || own.recovered) return false;
    return own.parameters.some((p) => p.name === name) || instancesIn(own.body, name).length > 0;
  }
  /** Whether a name at this place means an instance. Only a signal is visible in inner bodies. */
  instance(range: SourceRange, instance: InstanceNode): Certainty {
    const { name } = instance;
    const [own, ...outer] = this.levelsAt(range).map((level) => ({
      isWhole: this.isWhole(level),
      found: instancesIn(this.nodesOf(level), name),
      isParameter: level !== "root" && level.parameters.some((p) => p.name === name),
    }));
    if (own?.found.includes(instance))
      return own.isWhole && own.found.length === 1 && !own.isParameter ? "yes" : "maybe";
    const kind = instance.componentKind ?? this.componentOf(instance)?.component.componentKind;
    if (kind !== undefined && kind !== "signal") return "no";
    const last = outer.findIndex(({ found }) => found.includes(instance));
    if (last < 0) return "no";
    const inner = own ? [own, ...outer.slice(0, last)] : [];
    const isOnly = inner.every((l) => l.isWhole && !l.found.length && !l.isParameter);
    const { isWhole = false, found = [] } = outer[last] ?? {};
    return kind && isOnly && isWhole && found.length === 1 ? "yes" : "maybe";
  }
  /** Whether the name of a property means this declaration. All of them are in the root. */
  property({ name }: PropertyDeclarationNode): Certainty {
    const all = this.nodesOf("root").filter((n) => n.kind === "property" && n.name === name);
    return all.length === 1 ? "yes" : "maybe";
  }
  /** Whether a name after `::` means a member of an enumeration. */
  member(range: SourceRange, type: string, member: EnumMemberNode): Certainty {
    return this.meansType(range, type, (found) => found.children.includes(member));
  }
}
