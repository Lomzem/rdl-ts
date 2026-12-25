import { Random } from "./random.js";

type Kind = Component | "signal" | "enum" | "struct" | "parameter" | "property";
interface Meaning {
  readonly kind: Kind;
  /** An enumerator or the member of a struct. */
  readonly member?: string;
  readonly parameter?: string;
  readonly fields?: readonly string[];
}
interface Scope {
  readonly depth: number;
  readonly outer?: Scope;
  /** Also the anonymous components, which have the name of their first instance. */
  readonly types: Map<string, Meaning>;
  readonly values: Map<string, Meaning>;
  /** The properties with a value. */
  readonly assigned: Set<string>;
}
type Component = "regfile" | "reg" | "field";
const words = ["a", "b", "c", "d"];
const inner = { regfile: "reg", reg: "field" } as const;
/**
 * Designs that declare the same few names as types, instances, parameters and properties in several
 * scopes, and before or after their uses. A use has a name that some scope declares in a usable way,
 * but often another scope is nearer. Each declaration has its own description or value.
 */
export class NameDesign extends Random {
  readonly text: string;
  private marks = 0;
  /** Most designs have at most one of these, because each makes many designs invalid. */
  private readonly habit = this.pick(["", "", "order", "any name", "anonymous type"] as const);
  private readonly root = this.scope();
  constructor(seed: number) {
    super(seed);
    const statements: string[] = [];
    for (let i = 1 + this.below(4); i > 0; i--)
      statements.push(this.type(this.root, ["reg", "field"]));
    this.text = `${this.order(statements)} addrmap top {${this.body(this.scope(this.root), "regfile")}};`;
  }
  private scope(outer?: Scope): Scope {
    return {
      depth: (outer?.depth ?? 0) + 1,
      outer,
      types: new Map(),
      values: new Map(),
      assigned: new Set(),
    };
  }
  /** Now and then a use comes before its declaration. */
  private order(statements: readonly string[]) {
    return (this.habit === "order" && this.chance(3) ? this.shuffle(statements) : statements).join(
      " ",
    );
  }
  private mark() {
    return ++this.marks;
  }
  private free(known: ReadonlyMap<string, unknown>) {
    return this.pick(words.filter((word) => !known.has(word)));
  }
  /** A name that some scope declares with one of these kinds, or now and then any name. */
  private name(scope: Scope, space: "types" | "values", kinds: string) {
    if (this.habit === "any name" && this.chance(6))
      return { name: this.pick(words) ?? "", meaning: undefined };
    const found: { readonly name: string; readonly meaning: Meaning }[] = [];
    for (let s: Scope | undefined = scope; s; s = s.outer)
      for (const [name, meaning] of s[space])
        if (kinds.split(" ").includes(meaning.kind)) found.push({ name, meaning });
    return this.pick(found);
  }
  private type(scope: Scope, kinds: readonly Component[]): string {
    const name = this.free(scope.types);
    if (name === undefined) return "";
    const kind = this.pick(["enum", "struct", "property", ...kinds, ...kinds] as const);
    const member = this.pick(words) ?? "",
      parameter = this.chance(3) ? this.pick(words) : undefined;
    if (kind === "enum" || kind === "struct") {
      scope.types.set(name, { kind, member });
      return kind === "enum"
        ? `enum ${name} {${member}=${this.mark()}; e=${this.mark()};};`
        : `struct ${name} {longint ${member};};`;
    }
    if (kind === "property") {
      const type = this.chance(2) ? this.name(scope, "types", "enum struct")?.name : "number";
      if (scope !== this.root || type === undefined) return "";
      this.root.values.set(name, { kind });
      return `property ${name} {type=${type};component=field;};`;
    }
    const own = this.scope(scope);
    if (parameter !== undefined) own.values.set(parameter, { kind: "parameter" });
    const head = parameter === undefined ? "" : ` #(longint ${parameter}=${this.mark()})`;
    const body = this.body(own, kind === "reg" ? "reg" : "field");
    scope.types.set(name, { kind: kind ?? "field", parameter, fields: [...own.values.keys()] });
    return `${kind} ${name}${head} {${body}};`;
  }
  private body(scope: Scope, kind: Component): string {
    const statements = [`desc="${this.mark()}";`];
    if (kind === "field") {
      for (let i = this.below(3); i > 0; i--)
        statements.push(this.chance(4) ? this.type(scope, []) : this.assignment(scope));
      return this.order(statements);
    }
    for (let i = 1 + this.below(4); i > 0; i--) {
      if (this.chance(3))
        statements.push(this.type(scope, kind === "reg" ? ["field"] : ["reg", "field"]));
      if (statements.length > 1 && this.chance(5)) statements.push(this.signal(scope));
      statements.push(
        this.instance(
          scope,
          kind === "regfile" && scope.depth < 3 && this.chance(4) ? kind : inner[kind],
        ),
      );
      if (this.chance(3)) statements.push(this.dynamic(scope));
      const assignment = this.chance(6) && this.assignment(scope, "default ");
      if (assignment) statements.push(assignment);
    }
    return this.order(statements);
  }
  private signal(scope: Scope) {
    const name = this.free(scope.values);
    if (name === undefined) return "";
    scope.values.set(name, { kind: "signal" });
    return `signal {activehigh;} ${name};`;
  }
  private instance(scope: Scope, kind: Component): string {
    const name = this.free(scope.values);
    if (name === undefined) return "";
    const width = kind === "field" ? "[8]" : "";
    const type = this.chance(2) ? this.name(scope, "types", kind) : undefined;
    if (type) {
      const { parameter } = type.meaning ?? {};
      const given =
        parameter !== undefined && this.chance(2) ? ` #(.${parameter}(${this.mark()}))` : "";
      scope.values.set(name, { kind, fields: type.meaning?.fields });
      return `${type.name}${given} ${name}${width};`;
    }
    const own = this.scope(scope);
    const text = this.body(own, kind);
    const meaning = { kind, fields: [...own.values.keys()] };
    scope.values.set(name, meaning);
    if (this.habit === "anonymous type" && !scope.types.has(name)) scope.types.set(name, meaning);
    return `${kind} {${text}} ${name}${width};`;
  }
  /** An assignment to a property of a field. */
  private assignment(scope: Scope, target = ""): string {
    const text = this.anyAssignment(scope),
      key = target + text.split("=")[0];
    if (scope.assigned.has(key)) return "";
    scope.assigned.add(key);
    return text && target + text;
  }
  private anyAssignment(scope: Scope): string {
    const choice = this.below(choices.length);
    const { name, meaning } =
      this.name(scope, choice < 4 ? "types" : "values", choices[choice] ?? "") ?? {};
    if (name === undefined) return "";
    const member = `${name}::${meaning?.member ?? "e"}`;
    if (choice === 0) return `encode=${name};`;
    if (choice === 1) return `reset=${this.chance(4) ? "3+" : ""}${member};`;
    if (choice === 2 || choice === 3) {
      const { name: property, meaning: declared } = this.name(scope, "values", "property") ?? {};
      if (!declared || !meaning?.member) return "";
      return `${property}=${meaning?.kind === "enum" ? member : `${name}'{${meaning?.member}:${this.mark()}}`};`;
    }
    if (choice === 4) return `resetsignal=${name};`;
    if (choice === 5) return `hwenable=${name};`;
    return `reset=${name};`;
  }
  private dynamic(scope: Scope): string {
    const target = this.pick([...scope.values]);
    if (!target || target[1].kind === "signal") return "";
    const [name, { kind, fields = [] }] = target;
    const field = this.pick(fields);
    const path = kind === "field" || field === undefined ? name : `${name}.${field}`;
    return this.assignment(scope, `${path}->`);
  }
}
const choices = ["enum", "enum", "struct", "enum", "signal", "field", "parameter"];
