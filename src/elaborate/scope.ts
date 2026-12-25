import type { AssignmentNode, ComponentNode, InstanceNode } from "../syntax/index.js";
import type { EnumDefinition, RdlValue } from "../map/index.js";
import type { Binding, Draft } from "./types.js";

interface Name {
  type?: Binding;
  anonymous?: Binding;
  instance?: InstanceNode;
  /** The component that declares the instance in its own statement. */
  inline?: ComponentNode;
  draft?: Draft;
}
interface Tables {
  names?: Map<string, Name>;
  parameters?: Map<string, RdlValue | undefined>;
  enums?: Map<string, EnumDefinition>;
  unknown?: number;
}
type Defaults = ReadonlyMap<string, { readonly node: AssignmentNode; readonly scope: Scope }>;
const none: ReadonlyMap<string, never> = new Map<string, never>();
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
  /** A parameter without a value is known by name only, as in a component without an instance. */
  get parameters(): ReadonlyMap<string, RdlValue | undefined> {
    return this.tables?.parameters ?? none;
  }
  get enums(): ReadonlyMap<string, EnumDefinition> {
    return this.tables?.enums ?? none;
  }
  /** Like `declareInstance`, returns false and changes nothing if the name is taken. */
  declareType(name: string, node: Binding["node"], anonymous: boolean) {
    const entry = this.entry(name);
    const slot = anonymous ? "anonymous" : "type";
    if (entry[slot]) return false;
    entry[slot] = { node, scope: this.withCurrentDefaults() };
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
    (this.shared().enums ??= new Map()).set(definition.name, definition);
  }
  setDefault(node: AssignmentNode) {
    this.defaults = new Map(this.defaults).set(node.property, { node, scope: this });
    this.snapshot = undefined;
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
