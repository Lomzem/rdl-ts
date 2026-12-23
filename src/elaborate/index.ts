import { deepFreeze, nullRecord, type Diagnostic } from "../source/index.js";
import { preprocess, type ExpandedUnit } from "../preprocess/index.js";
import { parseDocument, type SyntaxNode } from "../syntax/index.js";
import {
  createMap,
  type Analysis,
  type Instance,
  type EnumDefinition,
  type RdlValue,
} from "../map/index.js";
import { Session, identifier, typeName, flag, value, int } from "./session.js";
import { externalProperties, register, audit, validateUdps } from "./declarations.js";
import { build } from "./instantiate.js";
import { inherit } from "./inherit.js";
import { layout } from "./layout.js";
import { validate } from "./validate.js";
import type { ElaborateInput, Draft } from "./types.js";
export type { ElaborateInput, Configuration, ExternalProperty } from "./types.js";
export { builtinProperties, isDynamicallyAssignable, type PropertyRule } from "./properties.js";

function output(run: Session, d: Draft, base = 0n): Instance {
  const address = base + d.address;
  const children = d.children
    .filter((c) => flag(c, "ispresent"))
    .map((c) => output(run, c, address));
  if (d.children.length && !children.length)
    run.report(
      "component.empty",
      "A present component cannot have only absent children.",
      d.declaration.range,
    );
  const parameters = nullRecord<RdlValue>(),
    enums = nullRecord<EnumDefinition>();
  for (const [name, v] of d.scope.parameters) parameters[name] = v;
  if (!d.parent && d.kind === "addrmap") for (const [name, e] of run.root.enums) enums[name] = e;
  for (const [name, e] of d.scope.enums) enums[name] = e;
  const encode = value(d, "encode");
  if (encode?.kind === "enumType")
    enums[encode.name] = { name: encode.name, members: encode.members };
  const common = {
    name: d.name,
    path: d.path,
    typeName: typeName(d.declaration),
    external: d.external,
    dimensions: d.dimensions,
    properties: d.properties,
    parameters,
    enums,
    children,
    source: run.provenance(d.syntax.range),
    definition: run.provenance(d.declaration.range),
  };
  const layout = { address, size: d.size, occupiedSize: d.occupiedSize, stride: d.stride };
  const kind = d.kind;
  switch (kind) {
    case "signal":
      return { ...common, kind, signalWidth: Number(int(d, "signalwidth")) };
    case "field": {
      const reset = value(d, "reset");
      return {
        ...common,
        kind,
        lsb: Number(d.lsb),
        msb: Number(d.msb),
        width: Number(int(d, "fieldwidth")),
        reset: reset?.kind === "integer" ? reset.value : undefined,
        interruptType: d.interruptType,
      };
    }
    case "mem":
      return {
        ...common,
        ...layout,
        kind,
        memEntries: int(d, "mementries"),
        memWidth: int(d, "memwidth"),
      };
    case "reg":
      return {
        ...common,
        ...layout,
        kind,
        regWidth: int(d, "regwidth"),
        accessWidth: int(d, "accesswidth"),
        virtual: d.parent?.kind === "mem",
        aliasTarget: d.primary?.path,
      };
    case "addrmap":
    case "regfile":
      return { ...common, ...layout, kind };
  }
}
function parse(run: Session, unit: ExpandedUnit) {
  const cached = run.input.parsed?.get(unit.root);
  const parsed =
    cached?.text === unit.text ? cached : parseDocument(unit.text, unit.root, run.input.limits);
  for (const diag of parsed.diagnostics) {
    const provenance = diag.range && run.provenance(diag.range);
    run.diagnostics.push({ ...diag, range: provenance?.range, provenance });
    if (diag.severity === "error")
      run.gaps.push({ code: diag.code, message: diag.message, range: provenance?.range });
  }
  const local = { ...run.root, defaults: new Map() };
  register(run, local, parsed.nodes);
  return parsed.nodes;
}
function unique(items: Diagnostic[]) {
  const result = new Map<string, Diagnostic>();
  for (const d of items)
    result.set(
      JSON.stringify([d.code, d.range?.documentId, d.range?.start, d.range?.end, d.message]),
      d,
    );
  return [...result.values()];
}
export function elaborate(input: ElaborateInput): Analysis {
  const expanded = preprocess({ ...input.configuration, files: input.files, limits: input.limits });
  const run = new Session(input, expanded),
    nodes: SyntaxNode[] = [];
  externalProperties(run);
  for (const unit of expanded.units) for (const node of parse(run, unit)) nodes.push(node);
  audit(run, run.root, nodes);
  validateUdps(run);
  const { roots, selected } = build(run, nodes);
  inherit(run);
  for (const root of roots) layout(run, root);
  validate(run);
  const result = roots.filter((d) => flag(d, "ispresent")).map((d) => output(run, d));
  if (!result.length && roots.length)
    run.report(
      "top.absent",
      "All root components have ispresent=false.",
      selected && identifier(selected),
    );
  const diagnostics = unique(run.diagnostics),
    gaps = run.gaps;
  const topSelection =
    selected && input.configuration.top
      ? { name: input.configuration.top, definition: run.provenance(identifier(selected)) }
      : undefined;
  if (!result.length) return deepFreeze({ status: "failed", diagnostics, gaps, topSelection });
  const complete = !gaps.length && !diagnostics.some((d) => d.severity === "error");
  const map = createMap({ complete, roots: result });
  const metadata = deepFreeze({
    diagnostics,
    topSelection,
    references: [...run.references.values()],
  });
  if (complete) return Object.freeze({ map, ...metadata, status: "valid" });
  return Object.freeze({ map, ...metadata, status: "partial", gaps: deepFreeze(gaps) });
}
