import type { Configuration, ProjectInput } from "../src/index.js";
import { Random } from "./random.js";

interface Line {
  text: string;
  /** The instance that the line makes, and its type. */
  readonly name?: string;
  readonly type?: string;
}
/** The texts that an edit can give to a declaration. */
const declarations: Readonly<Record<string, readonly string[]>> = {
  W: ["`define W 4", "`define W 2", "`define W 3 // bits"],
  EB: ["enum EB {x=4;};", "enum EB {x=EA::x;}; // before EA"],
  SB: ["struct SB {longint c;};", "struct SB : SA {longint c;}; // before SA"],
  EA: [
    "enum EA {x=1;y=2;};",
    "enum EA {x=2;y;};",
    'enum EA {x=1 {desc="one";};y=3;};',
    "enum EA {x=1;y=1;};",
    "enum EA {x=1;y=Unknown;};",
  ],
  reset1: ["", "signal {} reset1;", "signal {cpuif_reset;} reset1;"],
  SA: ["struct SA {longint a;};", "struct SA {longint a;boolean b;};", "struct SA {Unknown a;};"],
  owner: [
    "property owner {component=reg;type=longint unsigned;default=1;};",
    "property owner {component=reg|field;type=longint unsigned;default=2;};",
    "property owner {component=reg;type=longint unsigned;};",
  ],
  link: ["property link {component=reg|regfile;type=ref;};"],
  FA: [
    "field FA {sw=rw;hw=r;};",
    "field FA {sw=r;hw=w;};",
    "field FA {sw=rw;hw=r;rclr;};",
    'field FA {desc="a field";};',
    "field FA {encode=EA;};",
    "field FA #(boolean Q=true) {ispresent=Q;};",
    "// no FA",
  ],
  RA: [
    "reg RA #(longint N=1) {FA f[N];field {} g[2];};",
    "reg RA #(longint N=2) {FA f[N];field {sw=rw;hw=r;} g[2]=1;};",
    "reg RA #(longint N=1) {field {encode=EA;} g[2];FA f[N];regwidth=16;};",
    "reg RA #(longint N=1) {default hw=r;FA f[N];field {} g[2];owner=3;};",
    "reg RA #(longint N) {FA f[N];field {} g[2];};",
    "reg RA #(longint N=0) {FA f[N];field {} g[2];};",
  ],
  RB: [
    "reg RB {field {} f[`W];field {} g[2];};",
    "reg RB {field {intr;} f[`W];field {counter;} g[2];};",
    'reg RB {field {hw=w;we;} f[`W];field {} g[2];f->desc="own";};',
    "reg RB {default rclr;field {} f[4];field {rset;} g[2];};",
    "reg RB {field {} f[1:0];field {} g[3:2];};",
    "reg RB {field {} f[8:9];field {} g[2:3];};",
    "reg RB {shared;field {} f[2];field {} g[2];};",
  ],
  FileA: [
    "regfile FileA #(longint N=2) {RA #(.N(N)) ra;RB rb[2];};",
    "regfile FileA #(longint N=2) {RA ra;RB rb[N];};",
    "regfile FileA #(longint N=2) {RB rb;RA ra;rb.f->sw=r;};",
    "regfile FileA #(longint N=1) {default sw=r;RB rb[N];RA ra @0x20;};",
  ],
  FileB: [
    "regfile FileB {default rclr;regfile {default rset;reg {default rclr;field {} f;} ra;} rc;};",
    "regfile FileB {default rset;reg {default rclr;field {} f;} ra;reg {field {} f[2];} rb;};",
    "regfile FileB {default rset;reg {default rset;field {} f;} ra;};",
    "regfile FileB {default woset;RB ra;};",
  ],
  RC: [
    "reg RC {field {sw=rw;} f[4];field {} g[2];};",
    "reg RC {field {sw=r;hw=w;} f[`W];field {} g[2];};",
  ],
  RD: [
    "reg RD {field {} f[2];field {} g;};",
    "reg RD {field {} f;field {} g;f->nope=1;default sw=zz;} a;",
    "reg RD {field {} f;field {} g;} b;",
  ],
  preset: ["", "", "", "default regwidth=16;", "default sw=r;", 'default desc="root";'],
  other: ["", "", "", "addrmap other {RB a;};", "addrmap top {RC s;reg {field {} f;} t;};"],
  reset: ["signal {activehigh;field_reset;} reset0;", "signal {activelow;} reset0;"],
  tail: [
    "",
    "",
    'top.r0->desc="tail";',
    "top.r1.f->sw=r;",
    "signal {field_reset;} late;",
    "addrmap last {RB a;};",
    "addrmap top {RC s;};",
  ],
  top: [
    "addrmap top #(longint P=2) {",
    "addrmap top #(longint P=3) {",
    "addrmap top #(longint P=EA::y) {",
    "addrmap top #(longint P=`W) {",
  ],
};
const faulty = /Unknown|x=1;y=1|N\) \{|N=0|before|addrmap top \{RC/;
/** A register outside the top makes each analysis a new one. */
const outside = /\} [ab];/;
type Kind = keyof ReturnType<EditedDesign["statements"]>;
/** Kinds of statement that can change the results of each other. */
const themes: readonly (readonly Kind[])[] = [
  ["dynamic", "alias", "instance"],
  ["dynamic", "alias", "pair"],
  ["dynamic", "reference", "instance"],
  ["dynamic", "link", "register", "deep", "file"],
  ["enumeration", "encoded"],
  ["bridge", "map"],
  ["nested", "rivals", "rivals"],
  ["bits", "used"],
  ["order", "bits", "bits", "bits"],
  ["reset", "register", "signal"],
  ["mode", "file", "instance", "register"],
  ["parameter", "outer", "comment"],
  ["type", "instance", "register", "used"],
  ["default", "instance", "register", "file"],
  ["property", "map", "memory", "conditional", "comment"],
  ["far", "instance", "file", "register"],
  ["again", "instance", "dynamic", "alias"],
  ["same", "dynamic", "dynamic"],
  ["absent", "instance", "far"],
  ["inside", "deep", "instance"],
  ["nest", "inside", "register"],
];
/** Several declarations with one name, in one component and around it. */
export const sharedNames: readonly Kind[] = ["repeated", "repeated", "named", "named", "dynamic"];
const LIMITS: readonly ProjectInput["limits"][] = [
  ...Array.from({ length: 12 }, () => undefined),
  { instances: 60 },
  { repeatedInstances: 40 },
  { syntaxDepth: 5 },
  { syntaxDepth: 9 },
];
const PARAMETERS: readonly Configuration["parameters"][] = [
  undefined,
  undefined,
  undefined,
  { P: "EA::x" },
  { P: "1" },
];
/** Statements without a good end, which join the statement after them. */
const UNENDED = [
  "signal {} spare",
  "signal {cpuif_reset;} spare",
  "reg Spare {field {reset=zz;} f;}",
  "reg {field {} f;} spare",
  "RA spare",
  'desc="joined"',
  "alignment=16",
  "regwidth=64",
  'top.r1.f->desc="joined"',
  "default sw=r",
  "enum Spare {x=1;}",
];
const FAULTS = ["", "", "(;", ";}", " x"];
const JUNK = ["{", "}", ";", '"', "/*", "*/", "//", "= ", " x ", "`", "0x", "\n"];
/** A design with a random list of edits. Most of its statements have no error. */
export class EditedDesign extends Random {
  private serial = 0;
  private readonly kinds: readonly Kind[];
  private readonly root: Line[];
  private readonly included: Line[];
  private readonly top: Line[] = [];
  private selected?: string;
  private parameters: Configuration["parameters"];
  private limits: ProjectInput["limits"];
  private head: Line;
  private tail: Line;
  private readonly broken: { readonly line: Line; readonly text: string }[] = [];
  /** Whether malformed statements hold several declarations, which few edits repair. */
  private readonly isJoined: boolean;
  /** An edit far from the start of a text reads only a part of the text before it. */
  private readonly padding: string;
  /** The kinds of statement come from the seed if none are given. */
  constructor(seed: number, kinds?: readonly Kind[]) {
    super(seed);
    this.isJoined = seed % 11 === 5;
    this.padding = seed % 2 ? "" : `/*${" padding".repeat(150)} */\n`;
    const all = [...new Set(themes.flat())];
    const extra = Array.from({ length: this.below(3) }, () => this.one(all));
    this.kinds = kinds ?? [...(themes[seed % themes.length] ?? []), ...extra];
    const others = new Set(["top", "tail", "RC"]);
    const names = Object.keys(declarations).filter((name) => !others.has(name));
    this.root = names.map((name) => this.declaration(name));
    this.root.splice(this.below(8), 0, { text: '`include "types"' });
    if (!this.chance(3)) this.root.pop();
    this.included = [this.declaration("RC")];
    this.head = this.declaration("top");
    this.tail = this.declaration("tail");
    for (let i = 2 + this.below(6); i > 0; i--) this.top.push(this.statement());
    this.configure();
    if (this.isJoined) this.join();
  }
  get input(): ProjectInput {
    const { limits, parameters, selected } = this;
    const join = (lines: readonly Line[]) => lines.map(({ text }) => `${text}\n`).join("");
    const text = `${this.padding}${join([...this.root, this.head, ...this.top])}};\n${this.tail.text}\n`;
    const includes = [{ from: "main", to: "types", request: "types" }];
    return {
      files: [
        { id: "main", text },
        { id: "types", text: join(this.included) },
      ],
      configurations: [{ id: "default", roots: ["main"], top: selected, parameters, includes }],
      ...(limits && { limits }),
    };
  }
  private configure() {
    this.selected = this.pick(["top", "top", undefined]);
    this.parameters = this.pick(PARAMETERS);
    this.limits = this.pick(LIMITS);
  }
  /** A small edit. Text that an edit breaks becomes whole again in the next one. */
  edit() {
    const { top, included } = this;
    const back = this.broken.pop();
    if (back) {
      back.line.text = back.text;
      return;
    }
    if (this.chance(40)) return this.configure();
    const kind = this.below(this.isJoined && !this.chance(8) ? 7 : 12),
      line = this.statement(),
      place = this.below(top.length + 1);
    if (kind <= 2) top.splice(line.name || this.chance(4) ? place : top.length, 0, line);
    else if (kind <= 4) top.splice(place, 1);
    else if (kind === 5) this.replace(place, line);
    else if (kind === 6) this.move(top);
    else if (kind === 7 || kind === 9) this.editOutside();
    else if (kind === 8) this.break(this.one([...top, ...this.used(), ...included]));
    else this.editRoot();
  }
  private editOutside() {
    const kind = this.below(3);
    if (kind === 0) this.head = this.declaration("top");
    else if (kind === 1) this.tail = this.declaration("tail");
    else this.included[0] = this.declaration("RC");
  }
  private editRoot() {
    const { root } = this,
      used = this.used(),
      i = this.chance(3) ? this.below(root.length) : root.indexOf(this.one(used)),
      name = root[i]?.name;
    const kind = this.below(12);
    if (kind === 0) root.splice(i, 0, this.unused());
    else if (kind === 1) root.splice(i, 1);
    else if (kind === 2) this.move(root);
    else if (name !== undefined && name in declarations) root[i] = this.declaration(name);
  }
  /** The declarations that the top names. */
  private used() {
    const text = [this.head, ...this.top].map((line) => line.text).join();
    const used = this.root.filter(({ name }) => name && text.includes(name));
    return used.length ? used : this.root;
  }
  private unused() {
    const body = this.one(["FA f;", "RA a;", "field {} f;f->sw=r;"]);
    return { text: `reg unused${this.serial++} {${body}};` };
  }
  private move(lines: Line[]) {
    lines.splice(this.below(lines.length), 0, ...lines.splice(this.below(lines.length), 1));
  }
  private break(line: Line) {
    const { text } = line,
      at = this.below(text.length + 1);
    this.broken.push({ line, text });
    line.text =
      text.slice(0, at) +
      (this.chance(2) ? this.one(JUNK) : "") +
      text.slice(at + this.below(this.chance(4) ? text.length : 3));
  }
  private join() {
    const { root, top } = this,
      lines = this.chance(4) ? top : root;
    for (const line of root) line.text = line.text.replace(outside, "};");
    for (let i = 0; i < 4; i++) top.push({ text: `reg {field {} f;} k${i};` });
    const text = this.one(UNENDED) + this.one(FAULTS);
    lines.splice(this.below(lines.length), 0, { text });
  }
  /** Puts another statement in a place. The instance keeps its name. */
  private replace(i: number, line: Line) {
    const { name, type } = this.top[i] ?? {};
    if (name !== undefined && line.name !== undefined) {
      const text = line.text.replaceAll(line.name, name);
      this.top[i] = { name, type: line.type ?? type, text };
    } else if (this.top[i]) this.top[i] = line;
  }
  private one<T>(items: readonly [T, ...T[]] | readonly T[]): T {
    const item = this.pick(items);
    if (item === undefined) throw new Error("Expected an item.");
    return item;
  }
  private declaration(name: string): Line {
    const text = this.one(declarations[name] ?? []);
    const isRare =
      (faulty.test(text) && !this.chance(3)) || (outside.test(text) && !this.chance(12));
    return isRare ? this.declaration(name) : { name, text };
  }
  /** An instance of the top. If there is none, the name of nothing. */
  private known(...types: string[]) {
    const found = this.top.filter(({ name, type }) => name && types.includes(type ?? ""));
    return this.pick(found) ?? { name: "none", type: "RA" };
  }
  private statement(): Line {
    const made = this.statements()[this.one(this.kinds)](),
      line = typeof made === "string" ? { text: made } : made;
    return /\bnone\b/.test(line.text) && !this.chance(8) ? this.statement() : line;
  }
  /** A register without a name. */
  private register() {
    const signal = this.known("signal").name;
    const [f, g] = ["woclr;", `resetsignal=${signal};`].map((extra) =>
      this.one([
        "",
        "",
        "sw=r;hw=w;",
        "rclr;",
        "intr;",
        "counter;",
        'desc="d";',
        "reset=1;",
        extra,
      ]),
    );
    return `reg {field {${f}} f[4];field {${g}} g[\`W];}`;
  }
  private repeats(name: string) {
    return {
      repeated: () => {
        const own = this.one(["", 'default desc="own";', "default owner=5;", "default sw=r;"]);
        const [first, second] = [0, 1].map(() => this.one(["{}", "{hw=w;}", "{encode=g;}"]));
        const field = this.one(["f", "f", "g"]);
        const inner = this.one([
          `reg {field ${first} f;field ${second} ${field};} ra;`,
          `reg {field ${first} f;} f;${own}reg {field ${second} f;} ${field};`,
          `reg f {field ${first} f;} ra;reg f {field ${second} f;} rb;`,
          `RB f;reg {field ${second} g;} f;f.g->sw=r;`,
        ]);
        return { name, type: "FileA", text: `regfile {${own}${inner}} ${name};` };
      },
      named: () => {
        const other = this.one(["f", "f", "g", "ra"]);
        return this.one([
          `enum ${other} {x=1;};`,
          `struct ${other} {longint a;};`,
          `reg ${other} {field {} f;};`,
          `field ${other} {sw=r;};`,
          `signal {} ${other};`,
          `reg {field {} f;} ${other};`,
        ]);
      },
    };
  }
  private statements() {
    const i = this.serial++,
      name = `r${i}`;
    const type = this.one(["RA", "RB", "RC", "RA", "RB", "RC", "RD"]);
    const register = () => this.known("RA", "RB", "RC", "reg").name;
    const field = () => `${register()}.${this.one(["f", "g"])}`;
    const make = (type: string, text: string) => ({ name, type, text });
    return {
      instance: () =>
        make(type, `${this.one(["", "", "external "])}${type} ${name}${this.place()};`),
      pair: () => make(type, `${type} ${name}, second${i};`),
      register: () => make("reg", `${this.register()} ${name}${this.place()};`),
      bits: () => {
        const f = this.one(["f[0:3]", "f[3:0]", "f[2];field {} g"]);
        return make("reg", `reg {field {} ${f};} ${name};`);
      },
      used: () => make("reg", `reg t${i} {FA f;} ${name};`),
      encoded: () => make("reg", `reg {field {encode=EA;} f[2];field {} g;} ${name};`),
      parameter: () => make("RA", `RA #(.N(${this.one(["1", "3", "P", "EA::x"])})) ${name};`),
      outer: () =>
        make("reg", `reg {field {reset=P;} f[4];field {} g[P];} ${name}${this.place()};`),
      far: () =>
        make(
          type,
          `${type} ${name}${this.one([" @0xfffffffffffffffc", "[2] @0xfffffffffffffff0", " @0xffffffff00000000"])};`,
        ),
      again: () => make(type, `${type} ${this.known("RA", "RB", "RC", "reg", "FileA").name};`),
      same: () => make(type, `${type} top;`),
      absent: () => `ispresent=${this.one(["false", "false", "true", "P==2"])};`,
      inside: () => make("reg", `reg {field {} f;regfile {RB rb;} rf;field {} g;} ${name};`),
      nest: () => {
        const depth = 1 + this.below(6);
        return make(
          "FileA",
          `${"regfile {".repeat(depth)}RB rb;${"} ra;".repeat(depth - 1)}} ${name};`,
        );
      },
      file: () => make("FileA", `FileA ${this.one(["", "", "#(.N(P)) "])}${name}${this.place()};`),
      rivals: () => make("FileB", `FileB ${name}${this.place()};`),
      map: () => {
        const own = this.one(["", "", "lsb0;", "msb0;", "addressing=compact;", "alignment=16;"]);
        return make(
          "map",
          `addrmap {${own}${this.one(["RB", "RA", "FileA"])} a;RC b[2];} ${name};`,
        );
      },
      memory: () =>
        make("mem", `external mem {mementries=4;memwidth=32;RC v[2];} ${name}${this.place()};`),
      signal: () => make("signal", `signal {${this.one(["activehigh;", "activelow;"])}} ${name};`),
      reset: () => make("signal", `signal {field_reset;${this.one(["", "activelow;"])}} ${name};`),
      conditional: () => {
        const other = `\`ifdef ${this.one(["W", "NONE"])}\n${type} ${name}${this.place()};\n`;
        return make(type, `${other}\`else\nRB ${name};\n\`endif`);
      },
      alias: () => {
        const { name: primary, type = "" } = this.known("RA", "RB", "RC");
        return make("alias", `alias ${primary} ${type} ${name} @${0x8000 + 0x100 * i};`);
      },
      dynamic: () => {
        const value = this.one([
          'desc="late"',
          "sw=r",
          "reset=1",
          "ispresent=false",
          "rclr",
          "intr",
          "we",
        ]);
        return `${this.one(["", "", "", "top."])}${field()}->${value};`;
      },
      reference: () => {
        const property = this.one(["next", "enable", "mask", "swwe"]);
        return `${field()}->${property}=${field()}${this.one(["", "->anded", "->intr", "->we"])};`;
      },
      deep: () =>
        `${this.known("FileA").name}.${this.one(["ra", "rb"])}.f->${this.one(["sw=r", "rset"])};`,
      ...this.repeats(name),
      link: () => `${this.known("RA", "RB", "reg", "FileA").name}->link=${register()};`,
      property: () =>
        `${register()}->${this.one(['desc="late"', "owner=5", "ispresent=P==2", "owner"])};`,
      type: () => this.declaration(this.one(["FA", "RA", "RB", "EA"])).text,
      enumeration: () => this.declaration("EA").text,
      default: () =>
        `default ${this.one(["sw=rw", "hw=r", "rclr", "accesswidth=16", "owner=7", 'desc="all"', "resetsignal=reset0"])};`,
      nested: () => `default ${this.one(["rclr", "rset", "onread=rclr"])};`,
      order: () => this.one(["msb0;", "lsb0;"]),
      mode: () =>
        this.one(["addressing=compact;", "addressing=fullalign;", "alignment=8;", "alignment=32;"]),
      bridge: () => "bridge;",
      comment: () => `// ${this.one(["RA", "r1", "FA", "note"])}`,
    };
  }
  private place() {
    const near = `@${4 * this.below(12)}`,
      far = `@${0x100 * this.below(16)}`;
    return this.one([
      "",
      "",
      "",
      "",
      "",
      "",
      "[2]",
      "[3]",
      " %=16",
      ` ${near}`,
      ` ${far}`,
      `[2] ${far} += 8`,
    ]);
  }
}
