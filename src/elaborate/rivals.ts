import type { AssignmentNode } from "../syntax/index.js";
import { builtinProperties } from "./properties.js";
import type { Session } from "./session.js";
import type { Scope } from "./scope.js";
import type { Dispute, Draft } from "./types.js";

export const NONSTICKY = "nonsticky";
/** The other properties of each exclusive group. */
const rivals = new Map<string, readonly string[]>();
for (const [name, { group }] of Object.entries(builtinProperties))
  if (group && group !== "donttest dontcompare")
    rivals.set(
      name,
      group.split(" ").filter((other) => other !== name),
    );
const stickiness = ["sticky", "stickybit", NONSTICKY];
for (const name of stickiness)
  rivals.set(
    name,
    stickiness.filter((other) => other !== name),
  );
export const rivalsOf = (name: string) => rivals.get(name);
/** The name that has the rivals of an assignment. */
export const rivalName = ({ property, modifier }: Pick<AssignmentNode, "property" | "modifier">) =>
  modifier === NONSTICKY ? NONSTICKY : property;

export function reportRivals(run: Session, a: string, b: string, range: AssignmentNode["range"]) {
  const message = `One component body cannot assign both '${a}' and '${b}'.`;
  run.report("property.exclusive", message, range);
}

/** An interrupt has `stickybit` unless the source says otherwise. */
const withoutIt = new Map([
  ["sticky", "stickybit"],
  ["stickybit", NONSTICKY],
]);
/** What an assignment does. Two assignments in one group can do the same. */
function effectOf(node: AssignmentNode) {
  const ast = node.expression?.ast,
    name = rivalName(node);
  if (ast?.kind === "identifier" && (name === "onread" || name === "onwrite")) return ast.name;
  return ast?.kind === "boolean" && ast.raw === "false" ? withoutIt.get(name) : name;
}
/**
 * `systemrdl-compiler` first merges the defaults of all bodies. A property keeps the place of its
 * outermost default there, and takes the value of the nearest one. The last property of an exclusive
 * group wins, which is not always the nearest default. Expects the outermost scope first.
 */
export function disputesOf(d: Draft, scopes: readonly Scope[]) {
  const nameIn = (own: string) => (own === NONSTICKY ? "stickybit" : own);
  const merged = new Map<string, AssignmentNode>();
  for (const { defaults } of scopes)
    for (const { node } of defaults.values())
      if (rivalsOf(rivalName(node)) && d.properties[node.property])
        merged.set(nameIn(rivalName(node)), node);
  const found: Dispute[] = [];
  for (const [own, setter] of d.setters ?? []) {
    const node = merged.get(nameIn(own));
    const group = new Set([nameIn(own), ...(rivalsOf(own) ?? [])]);
    let other = node;
    for (const [name, last] of merged) if (group.has(name)) other = last;
    if (node && other && effectOf(node) !== effectOf(other)) found.push({ setter, node, other });
  }
  return found;
}
/** Gives one warning for each default that decides, with the number of instances after the first. */
export function warnDisputes(run: Session) {
  const causes = new Map<AssignmentNode, Dispute & { readonly name: string; later: number }>();
  for (const d of run.paths.values()) {
    if (!d.present) continue;
    for (const dispute of d.disputes ?? []) {
      const { node, setter } = dispute;
      if (d.setters?.get(rivalName(node)) !== setter) continue;
      const cause = causes.get(node);
      if (cause) cause.later++;
      else causes.set(node, { ...dispute, name: d.name, later: 0 });
    }
  }
  for (const { node, other, name, later } of causes.values()) {
    const more = `${later} later instance${later > 1 ? "s differ" : " differs"} with it.`;
    run.warn(
      "property.tool-dependent",
      `The nearest default of '${name}' sets '${rivalName(node)}', but systemrdl-compiler uses ` +
        `the default of '${rivalName(other)}'.${later ? ` ${more}` : ""}`,
      node,
    );
  }
}
