import type { ComponentKind, SourceRange } from "../source/index.js";
import type { ComponentNode, InstanceNode } from "../syntax/index.js";
import { endOf, lookup, type Session } from "./session.js";
import type { Scope } from "./scope.js";

type Rules = Readonly<Record<ComponentKind, readonly ComponentKind[]>>;
const instances: Rules = {
  addrmap: ["addrmap", "regfile", "reg", "mem", "signal"],
  regfile: ["regfile", "reg", "signal"],
  reg: ["field", "signal"],
  field: ["signal"],
  mem: ["reg"],
  signal: [],
};
const definitions: Rules = {
  addrmap: ["addrmap", "regfile", "reg", "mem", "field", "signal"],
  regfile: ["regfile", "reg", "field", "signal"],
  reg: ["field", "signal"],
  field: ["signal"],
  mem: ["reg", "field"],
  signal: [],
};
/** Reports a component in a kind of component that cannot have it (9.2, 10.2, 11.1, 12.1, 13.3). */
export function checkNesting(
  run: Session,
  outer: ComponentKind,
  { kind, range, isInstance }: { kind: ComponentKind; range: SourceRange; isInstance: boolean },
) {
  if ((isInstance ? instances : definitions)[outer].includes(kind)) return;
  const action = isInstance ? "instantiated" : "defined";
  run.report("component.nesting", `${kind} cannot be ${action} inside ${outer}.`, range);
}
/** The elaboration checks the instances of a component that has an instance itself. */
export function checkContent(
  run: Session,
  s: Scope,
  node: ComponentNode | InstanceNode,
  unused?: ComponentNode,
) {
  const outer = unused?.componentKind ?? s.owner?.kind;
  if (!outer) return;
  if (node.kind === "component" && !node.instances.length) {
    checkNesting(run, outer, { kind: node.componentKind, range: node.range, isInstance: false });
    return;
  }
  if (!unused) return;
  const isType = node.kind === "component",
    type = isType ? node : lookup(run, s, node.typeName, node.range)?.node;
  if (type?.kind !== "component") return;
  const isInside = run.before(type.range, node.range) && !run.before(endOf(type.range), node.range);
  if (!isType && isInside) {
    run.report("instance.cycle", "Recursive component instantiation.", node.range);
    return;
  }
  for (const { range } of isType ? node.instances : [node])
    checkNesting(run, outer, { kind: type.componentKind, range, isInstance: true });
}
