import { deepFreeze, freezeNew, none, nullRecord, type CoverageGap } from "../source/index.js";
import { preprocess, type ExpandedUnit } from "../preprocess/index.js";
import { readSyntax, type SyntaxNode } from "../syntax/index.js";
import { adoptMap, type Analysis, type Instance, type SymbolReference } from "../map/index.js";
import { referencesOf, reportOf } from "./findings.js";
import { Places } from "./places.js";
import { Session, flag, identifier, value, int } from "./session.js";
import { externalProperties, register, audit, validateUdps } from "./declarations.js";
import { build } from "./instantiate.js";
import { inherit } from "./inherit.js";
import { layout } from "./layout.js";
import { validate } from "./validate.js";
import type { ElaborateInput, Draft } from "./types.js";
export type { ElaborateInput, Configuration, ExternalProperty } from "./types.js";
export {
  builtinProperties,
  sideEffectOf,
  synonymsOf,
  userTypesOf,
  isDynamicallyAssignable,
  type PropertyRule,
} from "./properties.js";

const noNames = Object.freeze(nullRecord<never>());
function record<V>(entries: ReadonlyMap<string, V | undefined>): Readonly<Record<string, V>> {
  if (!entries.size) return noNames;
  const known = nullRecord<V>();
  for (const [name, entry] of entries) if (entry !== undefined) known[name] = entry;
  return freezeNew(known);
}
function enums(run: Session, d: Draft) {
  const encode = value(d, "encode");
  const inherited = !d.parent && d.kind === "addrmap" ? run.root.enums : undefined;
  if (encode?.kind !== "enumType" && !inherited?.size) return record(d.scope.enums);
  const all = new Map([...(inherited ?? []), ...d.scope.enums]);
  if (encode?.kind === "enumType")
    all.set(encode.name, { name: encode.name, members: encode.members });
  return record(all);
}
function output(run: Session, d: Draft, base = 0n): Instance {
  const address = base + d.address;
  const present: Instance[] = [];
  for (const c of d.children) if (c.present) present.push(output(run, c, address));
  const isContent = ({ kind }: { readonly kind: string }) => kind !== "signal";
  if (d.kind !== "mem" && d.children.some(isContent) && !present.some(isContent))
    run.report(
      "component.empty",
      "A present component cannot have only absent children.",
      d.declaration.range,
    );
  const common = {
    name: d.name,
    path: d.path,
    typeName: d.typeName,
    external: d.external,
    dimensions: d.dimensions.length ? Object.freeze(d.dimensions) : none,
    properties: Object.freeze(d.properties),
    parameters: record(d.scope.parameters),
    enums: enums(run, d),
    children: present.length ? Object.freeze(present) : none,
  };
  const layout = { address, size: d.size, occupiedSize: d.occupiedSize, stride: d.stride };
  const kind = d.kind;
  switch (kind) {
    case "signal":
      return Object.freeze({ ...common, kind, signalWidth: Number(int(d, "signalwidth")) });
    case "field": {
      const reset = value(d, "reset");
      return Object.freeze({
        ...common,
        kind,
        lsb: Number(d.lsb),
        msb: Number(d.msb),
        width: Number(int(d, "fieldwidth")),
        reset: reset?.kind === "integer" ? reset.value : undefined,
        interruptType: flag(d, "intr") ? (d.interruptType ?? "level") : undefined,
      });
    }
    case "mem":
      return Object.freeze({
        ...common,
        ...layout,
        kind,
        memEntries: int(d, "mementries"),
        memWidth: int(d, "memwidth"),
      });
    case "reg":
      return Object.freeze({
        ...common,
        ...layout,
        kind,
        regWidth: int(d, "regwidth"),
        accessWidth: int(d, "accesswidth"),
        virtual: d.parent?.kind === "mem",
        aliasTarget: d.primary?.path,
      });
    case "addrmap":
    case "regfile":
      return Object.freeze({ ...common, ...layout, kind });
  }
}
function parse(run: Session, unit: ExpandedUnit) {
  const cached = run.input.parsed?.get(unit.root);
  const parsed =
    cached?.text === unit.text ? cached : readSyntax(unit.text, unit.root, run.input.limits);
  for (const finding of parsed.diagnostics) {
    const gap = finding.severity === "error";
    run.findings.add({ ...finding, gap });
    if (gap) run.failed = true;
  }
  const local = run.root.withoutDefaults();
  register(run, local, parsed.nodes);
  return parsed.nodes;
}
function run(input: ElaborateInput, indexed: boolean) {
  const expanded = preprocess({ ...input.configuration, files: input.files, limits: input.limits });
  const places = new Places(expanded.units);
  const session = new Session(input, places, indexed),
    nodes: SyntaxNode[] = [];
  session.failed = !expanded.complete;
  externalProperties(session);
  for (const unit of expanded.units) for (const node of parse(session, unit)) nodes.push(node);
  audit(session, session.root, nodes);
  validateUdps(session);
  const { roots, selected } = build(session, nodes);
  inherit(session);
  for (const root of roots) layout(session, root);
  validate(session);
  return { session, expanded, roots, selected };
}
function lazyReferences(input: ElaborateInput) {
  let known: readonly SymbolReference[] | undefined;
  return () => {
    if (known) return known;
    const { session } = run(input, true);
    known = referencesOf(session.places, [session.findings]);
    return known;
  };
}
interface Outcome {
  readonly roots: readonly Instance[];
  readonly places: Places;
  readonly complete: boolean;
  readonly gaps: readonly CoverageGap[];
  readonly report: Pick<Analysis, "diagnostics" | "topSelection">;
}
/** Apart from `elaborate`, because the result would keep every variable of one function in memory. */
function publish(
  input: ElaborateInput,
  { roots, places, complete, gaps, report }: Outcome,
): Analysis {
  if (!roots.length) return Object.freeze({ status: "failed", ...report, gaps });
  const map = adoptMap({ complete, roots }, (range) => places.provenance(range));
  const references = lazyReferences(input);
  const common = { map, ...report };
  if (complete)
    return Object.freeze({
      ...common,
      status: "valid",
      get references() {
        return references();
      },
    });
  return Object.freeze({
    ...common,
    status: "partial",
    gaps,
    get references() {
      return references();
    },
  });
}
export function elaborate(input: ElaborateInput): Analysis {
  const { session, expanded, roots, selected } = run(input, false);
  const { places } = session;
  const result = roots.filter((d) => d.present).map((d) => output(session, d));
  if (!result.length && roots.length)
    session.report(
      "top.absent",
      "All root components have ispresent=false.",
      selected && identifier(selected),
    );
  const found = reportOf(places, [session.findings]);
  const diagnostics = deepFreeze([...expanded.diagnostics, ...found.diagnostics]),
    gaps = deepFreeze([...expanded.gaps, ...found.gaps]);
  const { top } = input.configuration;
  const topSelection =
    selected && top
      ? deepFreeze({ name: top, definition: places.provenance(identifier(selected)) })
      : undefined;
  return publish(input, {
    roots: Object.freeze(result),
    places,
    complete: !gaps.length && !session.failed,
    gaps,
    report: { diagnostics, topSelection },
  });
}
