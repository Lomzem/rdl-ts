import type { AssignmentNode, ComponentNode, InstanceNode } from "../syntax/index.js";
import type { EnumDefinition, RdlValue } from "../map/index.js";
import type { Binding, Draft } from "./types.js";
import type { SourceRange } from "../source/index.js";
import type { Part } from "./parts.js";

/** What a lookup after elaboration needs, without the syntax tree or its scope. */
export interface DeclaredType {
  readonly name: string;
  readonly range: SourceRange;
  readonly nameRange?: SourceRange;
  readonly atTop: boolean;
  definition?: EnumDefinition;
}
interface Name {
  enumeration?: DeclaredType;
  type?: Binding;
  anonymous?: Binding;
  instance?: InstanceNode;
  /** The component that declares the instance in its own statement. */
  inline?: ComponentNode;
  draft?: Draft;
}
interface Tables {
  types?: DeclaredType[];
  names?: Map<string, Name>;
  parameters?: Map<string, RdlValue | undefined>;
  enums?: Map<string, EnumDefinition>;
  unknown?: number;
}
/** A default, and the body that has it. */
export interface Default {
  readonly node: AssignmentNode;
  readonly scope: Scope;
}
type Defaults = ReadonlyMap<string, Default>;
const none: ReadonlyMap<string, never> = new Map<string, never>();
/**
 * What an assignment sets. An interrupt can have an edge and `nonsticky`, but one assignment takes
 * only one of them.
 */
export function slotOf({ property, modifier }: AssignmentNode) {
  if (!modifier) return property;
  return modifier === "nonsticky" ? `nonsticky ${property}` : `edge ${property}`;
}
/** The names that one component body declares. Most bodies declare nothing, so tables start absent. */
export class Scope {
  private snapshot?: Scope;
  readonly depth: number;
  defaults: Defaults = none;
  constructor(
    readonly parent?: Scope,
    public owner?: Draft,
    private tables?: Tables,
  ) {
    this.depth = parent ? parent.depth + 1 : 0;
  }
  name(name: string): Readonly<Name> | undefined {
    return this.tables?.names?.get(name);
  }
  get types(): readonly DeclaredType[] | undefined {
    return this.tables?.types;
  }
  /** A parameter without a value is known by name only, as in a component without an instance. */
  get parameters(): ReadonlyMap<string, RdlValue | undefined> {
    return this.tables?.parameters ?? none;
  }
  get enums(): ReadonlyMap<string, EnumDefinition> {
    return this.tables?.enums ?? none;
  }
  /** Like `declareInstance`, returns false and changes nothing if the name is taken. */
  declareType(name: string, node: Binding["node"], anonymous: boolean, shared?: Part) {
    const entry = this.entry(name);
    const slot = anonymous ? "anonymous" : "type";
    if (entry[slot]) return false;
    entry[slot] = { node, scope: this.withCurrentDefaults() };
    if (!anonymous) {
      const type = {
        name,
        range: node.range,
        nameRange: node.nameRange,
        atTop: !!shared && !!this.owner,
      };
      const body = shared ?? this.shared();
      (body.types ??= []).push(type);
      if (node.kind === "enum") entry.enumeration = type;
    }
    return true;
  }
  declareInstance(node: InstanceNode, inline?: ComponentNode) {
    const entry = this.entry(node.name);
    if (entry.instance) return false;
    entry.instance = node;
    entry.inline = inline;
    return true;
  }
  get unknownParameters() {
    return this.tables?.unknown ?? 0;
  }
  setDraft(draft: Draft) {
    const entry = this.tables?.names?.get(draft.name);
    if (entry) entry.draft = draft;
  }
  setParameter(name: string, value?: RdlValue) {
    const tables = this.shared();
    const parameters = (tables.parameters ??= new Map<string, RdlValue | undefined>());
    const wasUnknown = parameters.has(name) && !parameters.get(name);
    tables.unknown = (tables.unknown ?? 0) + Number(!value) - Number(wasUnknown);
    parameters.set(name, value);
  }
  setEnum(definition: EnumDefinition) {
    const type = this.name(definition.name)?.enumeration;
    if (type) type.definition = definition;
    (this.shared().enums ??= new Map()).set(definition.name, definition);
  }
  /** Returns false if the body already has such a default. */
  setDefault(node: AssignmentNode) {
    const slot = slotOf(node);
    // Any default for `intr` already says what one without a modifier says.
    const isRepeated = [...this.defaults].some(([other, { node: known }]) =>
      node.modifier ? other === slot : known.property === node.property,
    );
    this.defaults = new Map(this.defaults).set(slot, { node, scope: this });
    this.snapshot = undefined;
    return !isRepeated;
  }
  withoutDefaults() {
    return new Scope(this.parent, this.owner, this.shared());
  }
  private shared() {
    return (this.tables ??= {});
  }
  private entry(name: string) {
    const names = (this.shared().names ??= new Map<string, Name>());
    let entry = names.get(name);
    if (!entry) {
      entry = {
        type: undefined,
        anonymous: undefined,
        instance: undefined,
        inline: undefined,
        draft: undefined,
      };
      names.set(name, entry);
    }
    return entry;
  }
  /** Shares every name, but does not see the defaults that later statements add. */
  private withCurrentDefaults() {
    if (!this.snapshot) {
      this.snapshot = this.withoutDefaults();
      this.snapshot.defaults = this.defaults;
    }
    return this.snapshot;
  }
}
