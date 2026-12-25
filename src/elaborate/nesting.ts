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
/** Reports the parts after the name of an instance that its kind cannot have (5.1.2). */
export function checkSuffix(run: Session, kind: ComponentKind, node: InstanceNode) {
  const { address, stride, alignment, dimensions, bitRange, range } = node;
  if (bitRange && kind !== "field")
    run.report(
      kind === "signal" ? "signal.range" : "array.range",
      "Only a field can have a bit range.",
      range,
    );
  if (kind === "field" || kind === "signal") {
    if (dimensions.length > 1) run.report("field.array", "Multiple dimensions are invalid.", range);
    if (address ?? stride ?? alignment)
      run.report(
        `${kind}.placement`,
        `A ${kind} cannot have an address, a stride or an alignment.`,
        range,
      );
    return;
  }
  if (stride && !dimensions.length)
    run.report("array.stride", "A stride requires an array.", range);
  if (address && alignment)
    run.report("address.conflict", "Fixed address and alignment cannot be combined.", range);
}
/** The elaboration checks the instances of a component that has an instance itself. */
export function checkContent(
  run: Session,
  s: Scope,
  node: ComponentNode | InstanceNode,
  unused?: ComponentNode,
) {
  if (node.kind === "component" && node.storage && !node.instances.length)
    run.report("component.storage", `'${node.storage}' requires an instance.`, node.range);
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
  const kind = type.componentKind;
  for (const instance of isType ? node.instances : [node]) {
    checkNesting(run, outer, { kind, range: instance.range, isInstance: true });
    checkSuffix(run, kind, instance);
  }
}
