/** Random designs in which nested definitions use, hide and pass on the parameters around them. */
export function* parameterDesigns(count: number) {
  for (let seed = 1; seed <= count; seed++)
    yield { name: `generated-${seed}`, text: new Design(seed).text() };
}
interface Type {
  readonly name: string;
  readonly parameters: readonly string[];
}
const NAMES = ["A", "B", "C"] as const;
class Design {
  private serial = 0;
  constructor(private state: number) {
    for (let i = 0; i < 8; i++) this.below(2);
  }
  text() {
    const outside = this.type("reg", [], []);
    const top = this.parameters([]);
    const body = this.body("addrmap", 3, top.visible, [outside.type], top.names);
    return `property count { type = longint unsigned; component = all; };
${outside.text}addrmap top ${top.text} {
${body}};
`;
  }
  private below(limit: number) {
    this.state = (this.state * 1103515245 + 12345) % 2147483648;
    return Math.floor(this.state / 65536) % limit;
  }
  private pick<T>(items: readonly T[]) {
    return items[this.below(items.length)];
  }
  private value(visible: readonly string[]) {
    const name = this.pick(visible),
      number = 1 + this.below(4);
    if (name === undefined || this.below(5) === 0) return String(number);
    return this.pick([name, `${name} + 1`, `(${name} > ${number} ? 1 : 3)`]) ?? name;
  }
  private parameters(visible: readonly string[]) {
    const names = NAMES.filter(() => this.below(3) === 0);
    const seen = [...visible];
    const parts: string[] = [];
    for (const name of names) {
      parts.push(`longint unsigned ${name} = ${this.value(seen)}`);
      seen.push(name);
    }
    return {
      names,
      visible: [...new Set(seen)],
      text: parts.length ? `#(${parts.join(", ")})` : "",
    };
  }
  private type(kind: string, visible: readonly string[], types: readonly Type[], level = 0) {
    const name = `t${this.serial++}`;
    const { names, visible: inner, text } = this.parameters(visible);
    const body = this.body(kind, level, inner, types, names);
    return { type: { name, parameters: names }, text: `${kind} ${name} ${text} {\n${body}};\n` };
  }
  /** A named or an anonymous child, with an array size or an instance argument where it can have one. */
  private child(
    kind: string,
    level: number,
    name: string,
    visible: readonly string[],
    types: readonly Type[],
  ) {
    const size = this.below(3) === 0 ? `[${this.value(visible)}]` : "";
    const type = kind === "reg" ? this.pick(types) : undefined;
    if (!type || this.below(2) === 0) {
      const body = this.body(kind, level, visible, types);
      return `${kind} {\n${body}} ${name}${size};\n`;
    }
    const given = type.parameters.filter(() => this.below(2) === 0);
    const list = given.map((parameter) => `.${parameter}(${this.value(visible)})`).join(", ");
    return `${type.name} ${list && `#(${list}) `}${name}${size};\n`;
  }
  private body(
    kind: string,
    level: number,
    visible: readonly string[],
    types: readonly Type[],
    own: readonly string[] = [],
  ): string {
    let known = visible;
    const free = NAMES.filter((name) => !own.includes(name));
    /** Sometimes takes the name of an outer parameter, which later statements then do not see. */
    const instance = (prefix: string, statement: (name: string) => string) => {
      const index = this.below(4) === 0 ? this.below(free.length) : free.length;
      const [name = `${prefix}${this.serial++}`] = free.splice(index, 1);
      const result = statement(name);
      known = known.filter((other) => other !== name);
      return { name, result };
    };
    let text = this.below(3) === 0 ? `default count = ${this.value(visible)};\n` : "";
    if (this.below(2) === 0) text += `count = ${this.value(visible)};\n`;
    if (kind === "field") return `${text}reset = ${this.value(visible)} > 2;\n`;
    if (kind === "reg") {
      for (let i = 1 + this.below(2); i; i--)
        text += instance(
          "f",
          (name) =>
            `field {\n${this.body("field", 0, known, [])}} ${name}[${this.value(known)}];\n`,
        ).result;
      return text;
    }
    const local = [...types];
    for (let i = this.below(2); i; i--) {
      const { type, text: definition } = this.type("reg", visible, []);
      local.push(type);
      text += definition;
    }
    for (let i = 1 + this.below(2); i; i--) {
      const group = level > 0 && this.below(2) === 0;
      const { name, result } = instance("i", (id) =>
        this.child(group ? "regfile" : "reg", level - 1, id, known, local),
      );
      text += result;
      if (this.below(3) === 0) text += `${name}->count = ${this.value(known)};\n`;
    }
    return text;
  }
}
