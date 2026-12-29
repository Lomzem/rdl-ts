import type { ComponentNode, SyntaxNode } from "../syntax/index.js";
import type { EnumDefinition, Instance } from "../map/index.js";
import type { ExpressionNode } from "../syntax/index.js";
import { Findings } from "./findings.js";
import type { DeclaredType } from "./scope.js";
import type { Item } from "./allocation.js";

/** An instance of the top after its analysis. */
export interface KeptItem extends Item {
  /** Absent if the instance is not present. */
  readonly instance?: Instance;
}
/** A copy for the layout of one analysis, because other analyses can keep the same item. */
export interface ItemCopy extends KeptItem {
  readonly from: Part;
  /** Its place in the items of the part. */
  readonly index: number;
}
/**
 * What an edit of the statement does. All instances depend on a "fixed" one, such as a default or a
 * property declaration. A "live" one is part of its container. A "type" gives messages of its own
 * only while it has no instance.
 */
export type Role = "plain" | "type" | "live" | "fixed";

export function typeName(node: ComponentNode) {
  return node.name ?? node.instances[0]?.name;
}
function namesOf(nodes: readonly SyntaxNode[]) {
  const names = new Set<string>();
  for (const node of nodes) {
    if (node.kind === "component") {
      const name = typeName(node);
      if (name !== undefined) names.add(name);
      for (const instance of node.instances) names.add(instance.name);
    }
    if (node.kind === "enum" || node.kind === "struct" || node.kind === "instance")
      names.add(node.name);
  }
  return [...names];
}
function roleOf(nodes: readonly SyntaxNode[], isRoot: boolean): Role {
  let role: Role = "plain";
  for (const node of nodes) {
    if (node.kind === "property" || (node.kind === "assignment" && node.default)) return "fixed";
    if (node.kind === "assignment" && !node.target) role = "live";
    if (isRoot && (node.kind === "instance" || node.kind === "assignment")) role = "live";
    if (node.kind !== "component") continue;
    if (!node.instances.length) role = "type";
    else if (isRoot) role = "live";
  }
  return role;
}
/** The names in the path of a dynamic assignment, the outermost one first. */
export function pathOf(target: ExpressionNode | undefined) {
  const names: string[] = [];
  let node = target;
  while (node?.kind === "select" || node?.kind === "index") {
    if (node.kind === "select") names.push(node.name);
    node = node.base;
  }
  if (node?.kind === "identifier") names.push(node.name);
  return names.reverse();
}
/** The statement of the source, or of the body of the top, that a dynamic assignment changes. */
function headOf(target: ExpressionNode | undefined, tops: ReadonlySet<string>) {
  const [first, second] = pathOf(target);
  return first !== undefined && tops.has(first) ? (second ?? first) : first;
}
/** What one statement of the source, or of the body of the top, adds to an analysis. */
export class Part {
  readonly findings = new Findings();
  /** The instances of other statements that its dynamic assignments change. */
  writes?: Set<string>;
  /** The types of other statements that have an instance because of it. */
  uses?: Set<string>;
  types?: DeclaredType[];
  enums?: EnumDefinition[];
  items: readonly KeptItem[] = [];
  /** The number of address overlaps that it reports. */
  overlaps = 0;
  /** True if it has a field, whose position can set the bit order of the top. */
  hasField = false;
  /**
   * True for a malformed statement with several declarations, for example if a `;` is missing. They
   * can have different roles, so each edit elaborates the statement again.
   */
  isMixed = false;
  constructor(
    readonly id: string,
    readonly names: readonly string[],
    public role: Role = "plain",
    /** The part of the same statement in the previous analysis, which stays in use. */
    readonly kept?: Part,
  ) {}
  /** The same part in a source where its instances have other addresses. */
  withItems(items: readonly KeptItem[]) {
    const { id, names, role } = this;
    return Object.assign(new Part(id, names, role), this, { items });
  }
  use(id: string) {
    if (id !== this.id) (this.uses ??= new Set()).add(id);
  }
}
/** The statements of the source, or of the body of the top. */
export interface Level {
  readonly isRoot: boolean;
  /** The names of the top. */
  readonly tops: ReadonlySet<string>;
  readonly nodes: readonly SyntaxNode[];
  /** The part of each node. */
  readonly parts: readonly Part[];
}
export function partOf(
  id: string,
  nodes: readonly SyntaxNode[],
  { isRoot, tops }: Pick<Level, "isRoot" | "tops">,
  kept?: Part,
) {
  const part = new Part(id, namesOf(nodes), roleOf(nodes, isRoot), kept);
  part.isMixed = nodes.length > 1 && nodes.some(({ kind }) => kind !== "instance");
  if (part.isMixed && part.role !== "fixed") part.role = "live";
  for (const node of nodes) {
    const head = node.kind === "assignment" && node.dynamic && headOf(node.targetAst, tops);
    if (head) (part.writes ??= new Set()).add(head);
  }
  return part;
}
