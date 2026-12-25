import { Random } from "./random.js";

interface Component {
  readonly kind: "field" | "reg";
  readonly parameter?: string;
  readonly fields: readonly string[];
}
interface Enumeration {
  readonly kind: "enum";
  readonly member: string;
}
interface Scope {
  readonly outer?: Scope;
  readonly types: Map<string, Component | Enumeration>;
  readonly values: Map<string, Component | "parameter">;
  /** The anonymous components, which have the names of their instances. */
  readonly anonymous: Map<string, Component>;
}
const words = ["a", "b", "c", "d"];
/** A register has at most eight fields. */
const widthOf = (kind: Component["kind"]) => (kind === "field" ? "[4]" : "");
/**
 * Designs that use few names for many things. The components `Unused` and `Rest` have no instance.
 * An instance of them and of `top` uses each type.
 */
export class RenameDesign extends Random {
  readonly text: string;
  /** A property that all components have. */
  private readonly property = this.pick(words) ?? "";
  /** Each enumerator has its own value, so a name that finds another one gives another map. */
  private enumerators = 0;
  constructor(seed: number) {
    super(seed);
    const root = this.scope();
    let text = `property ${this.property} {type=number;component=all;};`;
    for (let i = this.below(4); i > 0; i--) text += this.type(root);
    text += `addrmap Rest {${this.rest(root, "reg")}reg {field {} f;} last;};`;
    for (const name of ["Unused", "top"]) text += `addrmap ${name} {${this.map(root)}};`;
    this.text = text;
  }
  private scope(outer?: Scope): Scope {
    return { outer, types: new Map(), values: new Map(), anonymous: new Map() };
  }
  private free(known: ReadonlyMap<string, unknown>) {
    return this.pick(words.filter((word) => !known.has(word)));
  }
  /** A type that a name finds from a scope. A nearer one hides an outer one, and any one an anonymous one. */
  private known<T>(scope: Scope, test: (type: Component | Enumeration) => T | undefined) {
    const found = new Map<string, T | undefined>();
    const scopes: Scope[] = [];
    for (let s: Scope | undefined = scope; s; s = s.outer) scopes.push(s);
    for (const types of [...scopes.map((s) => s.types), ...scopes.map((s) => s.anonymous)])
      for (const [name, type] of types) if (!found.has(name)) found.set(name, test(type));
    return this.pick([...found].flatMap(([name, type]) => (type ? [{ name, type }] : [])));
  }
  private type(scope: Scope): string {
    const name = this.free(scope.types);
    if (name === undefined) return "";
    if (this.chance(3)) {
      const member = this.pick(words) ?? "";
      scope.types.set(name, { kind: "enum", member });
      return `enum ${name} {${member}=${++this.enumerators};};`;
    }
    const isRegister = !scope.outer && this.chance(2);
    const inner = this.scope(scope),
      parameter = this.chance(3) ? this.pick(words) : undefined;
    if (parameter !== undefined) inner.values.set(parameter, "parameter");
    const head = parameter === undefined ? "" : ` #(longint ${parameter}=1)`;
    const body = isRegister ? this.register(inner) : this.field(inner);
    const fields = isRegister ? this.instances(inner) : [];
    scope.types.set(name, { kind: isRegister ? "reg" : "field", parameter, fields });
    return `${isRegister ? "reg" : "field"} ${name}${head} {${body}};`;
  }
  /** An instance of each type of a scope, with a name that nothing else has. */
  private rest({ types }: Scope, kind: Component["kind"]) {
    const all = [...types.entries()].flatMap(([name, type], i) => {
      if (type.kind === "enum") return [];
      const text = `${name} u${i}${widthOf(type.kind)};`;
      return kind === "reg" && type.kind === "field" ? `reg {${text}} v${i};` : text;
    });
    return all.join("");
  }
  private instances(scope: Scope) {
    return [...scope.values].flatMap(([name, value]) => (value === "parameter" ? [] : [name]));
  }
  private field(scope: Scope) {
    const [parameter] = scope.values.keys();
    const enumeration = this.known(scope, (t) => (t.kind === "enum" ? t : undefined));
    let text = this.chance(3) ? `${this.property}=1;` : "";
    if (parameter !== undefined) text += `reset=${parameter};`;
    else if (enumeration)
      text += this.either(
        `reset=${this.value(enumeration)};`,
        `desc="${enumeration.name}";/*${enumeration.name}*/`,
      );
    return text;
  }
  private either(first: string, second: string) {
    return this.pick([first, second, "", ""]) ?? "";
  }
  private value({ name, type }: { readonly name: string; readonly type: Enumeration }) {
    return `${name}::${type.member}`;
  }
  private instance(scope: Scope, kind: Component["kind"]): string {
    // An instance can have the name of a parameter.
    const name = this.pick(words.filter((word) => !this.instances(scope).includes(word)));
    if (name === undefined) return "";
    const type = this.known(scope, (t) => (t.kind === kind ? t : undefined));
    if (type && this.chance(2)) {
      scope.values.set(name, type.type);
      const { parameter } = type.type;
      const value = parameter !== undefined && this.chance(2) ? ` #(.${parameter}(0))` : "";
      return `${type.name}${value} ${name}${widthOf(kind)};`;
    }
    const inner = this.scope(scope);
    const body = kind === "reg" ? this.register(inner) : this.field(inner);
    const component = { kind, fields: this.instances(inner) };
    scope.values.set(name, component);
    scope.anonymous.set(name, component);
    return `${kind} {${body}} ${name}${widthOf(kind)};`;
  }
  private register(scope: Scope) {
    let text = this.chance(3) ? this.type(scope) : "";
    text += this.instance(scope, "field");
    if (this.chance(2)) text += this.type(scope);
    if (this.chance(2)) text += this.instance(scope, "field");
    return text + this.assignments(scope, this.instances(scope)) + this.rest(scope, "field");
  }
  private map(root: Scope) {
    const scope = this.scope(root);
    let text = this.chance(3) ? this.type(scope) : "";
    for (let i = 1 + this.below(3); i > 0; i--) text += this.instance(scope, "reg");
    const paths = [...scope.values].flatMap(([name, value]) =>
      value === "parameter" ? [] : value.fields.map((field) => `${name}.${field}`),
    );
    return text + this.assignments(scope, paths) + this.rest(scope, "reg");
  }
  private assignments(scope: Scope, targets: readonly string[]) {
    let text = "";
    for (const target of targets) {
      const other = this.pick(targets.filter((name) => name !== target));
      const enumeration = this.known(scope, (t) => (t.kind === "enum" ? t : undefined));
      if (this.chance(3)) text += `${target}->${this.property}=2;`;
      if (other) text += `${target}->next=${other}${this.chance(3) ? "->anded" : ""};`;
      if (enumeration)
        text += this.either(
          `${target}->reset=${this.value(enumeration)};`,
          `${target}->encode=${enumeration.name};`,
        );
    }
    return text;
  }
}
