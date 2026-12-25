import { Random } from "./random.js";
/** Random valid designs that use every way to give an instance an address or a field a position. */
export function* addressDesigns(count: number) {
  for (let seed = 1; seed <= count; seed++)
    yield { name: `addresses-${seed}`, text: new Design(seed).text() };
}
const LAST = 2n ** 64n;
/**
 * Random designs with present and absent registers around the last 64-bit address. `fits` is false
 * if one of them needs a larger address, which the reference compiler accepts.
 */
export function* edgeDesigns(count: number) {
  for (let seed = 1; seed <= count; seed++) {
    const random = new Random(seed);
    let end = LAST - 4n * BigInt(1 + random.below(8)),
      place = ` @${end}`,
      body = "reg {field {} f;} first;";
    for (let i = 1 + random.below(3); i; i--) {
      const elements = random.below(4),
        absent = random.chance(2) ? "ispresent=false;" : "";
      body += `reg {${absent}field {} f;} i${i}${elements ? `[${elements}]` : ""}${place};`;
      end += 4n * BigInt(elements || 1);
      place = "";
    }
    yield { name: `edge-${seed}`, text: `addrmap top {${body}};`, fits: end <= LAST };
  }
}
type Group = "addrmap" | "regfile" | "mem";
/** Larger than any body of this depth, so that explicit addresses never collide. */
const room = (depth: number) => 2 ** (10 + 10 * depth);
class Design extends Random {
  private serial = 0;
  text() {
    const bridge = this.chance(5);
    return `addrmap top {${bridge ? this.bridge() : this.group("addrmap", 3)}\n};\n`;
  }
  private name() {
    return `i${this.serial++}`;
  }
  private bridge() {
    let text = "bridge;";
    for (let i = 2 + this.below(2); i; i--) {
      const place = this.chance(2) ? ` @${this.below(3) * 0x40}` : "";
      text += `\naddrmap {${this.group("addrmap", 2)}} ${this.name()}${place};`;
    }
    return text;
  }
  private group(kind: Group, depth: number) {
    let text = this.properties(kind);
    const places = Array.from({ length: 6 }, (_, i) => (i + 1) * 2 * room(depth));
    if (this.chance(2)) places.reverse();
    for (let i = 1 + this.below(5); i; i--) {
      const component = this.component(kind, depth);
      text += `\n${component} ${this.name()}${this.placement(kind, depth, places)}`;
    }
    return text;
  }
  private properties(kind: Group) {
    if (kind === "mem") return "";
    const parts: string[] = [];
    if (this.chance(3)) parts.push(`alignment=${this.pick([1, 2, 4, 8, 16, 64])};`);
    if (this.chance(4)) parts.push("sharedextbus;");
    if (kind === "regfile") return parts.join("");
    if (this.chance(2))
      parts.push(`addressing=${this.pick(["compact", "regalign", "fullalign"])};`);
    if (this.chance(2)) parts.push(`${this.pick(["msb0", "lsb0", "msb0=false", "lsb0=false"])};`);
    return parts.join("");
  }
  /** The size of the last component if it is a register. */
  private registerSize = 0;
  private component(parent: Group, depth: number) {
    const text = this.definition(parent, depth);
    const [, width] = /^reg \{regwidth=(\d+)/.exec(text) ?? [];
    this.registerSize = Number(width ?? 0) / 8;
    return text;
  }
  private definition(parent: Group, depth: number) {
    const kinds = {
      mem: ["reg"],
      regfile: ["reg", "reg", "regfile"],
      addrmap: ["reg", "reg", "regfile", "addrmap", "mem"],
    } as const;
    const kind = depth ? this.pick(kinds[parent]) : "reg";
    if (kind === "mem") return this.memory();
    const type = this.pick(["", "", "external ", "internal "]);
    if (kind === "addrmap") return `addrmap {${this.group(kind, depth - 1)}}`;
    if (kind === "regfile") return `regfile {${this.group(kind, depth - 1)}} ${type}`;
    return this.register(parent === "mem" ? this.memoryWidth : 128);
  }
  private memoryWidth = 32;
  private memory() {
    this.memoryWidth = this.pick([8, 12, 16, 24, 32, 64]) ?? 32;
    const entries = `mementries=${4096 + this.below(100)};`,
      width = `memwidth=${this.memoryWidth};`;
    if (this.chance(2)) return `external mem {${entries} ${width} sw=r;}`;
    const registers = this.group("mem", 0);
    return `external mem {${entries} ${this.chance(2) ? "" : width} sw=r;${registers}}`;
  }
  /** From a stride without a gap to one that moves everything after the array. */
  private stride(depth: number) {
    const gap = this.pick([0, 0, 1, 4, 12, 16]) ?? 0;
    if (this.registerSize && this.chance(2)) return ` += ${this.registerSize + gap}`;
    return depth && this.chance(2) ? ` += ${room(depth) / 8}` : "";
  }
  private placement(kind: Group, depth: number, places: number[]) {
    const array = this.chance(3);
    const size = array ? this.pick(["[1]", "[3]", "[6]", "[2][3]", "[4][1]"]) : "";
    const at = kind !== "mem" && this.chance(3) ? places.shift() : undefined;
    const stride = array ? this.stride(depth) : "";
    if (at !== undefined) return `${size} @${at}${stride};`;
    const alignment = this.chance(3) ? ` %= ${this.pick([1, 2, 4, 8, 16, 128])}` : "";
    return `${size}${stride}${alignment};`;
  }
  private register(limit: number) {
    const widths = [8, 16, 32, 32, 64, 128].filter((width) => width / 2 < limit);
    const width = this.pick(widths) ?? 8;
    const access = this.pick(widths.filter((value) => value <= width)) ?? 8;
    const accessWidth = this.chance(2) ? ` accesswidth=${access};` : "";
    return `reg {regwidth=${width};${accessWidth} ${this.fields(Math.min(width, limit), width <= limit)}}`;
  }
  /** Each byte starts with an explicit position and goes on with implicit ones. */
  private fields(width: number, whole: boolean) {
    if (whole && this.chance(3))
      return `field {sw=r;} ${this.name()}[2];field {sw=r;} ${this.name()};`;
    const msb0 = this.chance(3);
    let text = "";
    const bytes = Array.from({ length: Math.floor(width / 8) }, (_, i) => i);
    const order = this.chance(2) ? bytes : this.shuffle(bytes);
    for (const byte of order.slice(0, 1 + this.below(3))) {
      const first = 2 + this.below(3),
        skipped = this.below(2),
        low = byte * 8 + (msb0 ? 8 - skipped - first : skipped),
        high = low + first - 1;
      const range = msb0 ? `[${low}:${high}]` : `[${high}:${low}]`;
      text += `field {sw=r;} ${this.name()}${range};`;
      if (this.chance(2)) text += `field {sw=r;} ${this.name()}[2];`;
      if (this.chance(3)) text += `field {sw=r; fieldwidth=1;} ${this.name()};`;
    }
    return text;
  }
}
/** Puts a component with an address of its own at each place around an array with gaps. */
export function* gapDesigns() {
  const register = "reg {field {} f[32];}",
    readOnly = "reg {field {sw=r;} f[32];}",
    writeOnly = "reg {field {sw=w;} f[32];}",
    map = `addrmap {${register} x;}`;
  const bodies = [
    ["", `${register} a[2] += 16;`, register],
    ["", `${register} a[3] += 8;`, register],
    ["", `${readOnly} a[2] += 16;`, register],
    ["", `${readOnly} a[2] += 16;`, writeOnly],
    ["", `regfile {${register} x[2] += 16;} a;`, register],
    ["", `regfile {${register} x[2] += 12;} a[2] += 32;`, register],
    ["", `regfile {${register} x[2] += 16;} a[2] += 20;`, register],
    // The components of a bridge can overlap.
    ["bridge;", `${map} a[2] += 16;`, map],
  ];
  for (const [bridge, array, kind] of bodies)
    for (const middle of ["", `${kind} m;`])
      for (let at = 0; at < 72; at += 4)
        yield `addrmap top {${bridge}${array}${middle}${kind} b @${at};${kind} c;};`;
  yield* aliasDesigns();
  yield* memoryDesigns();
}
/** Puts an alias at each place around its primary register. */
function* aliasDesigns() {
  const types = "reg A {field {} f;};reg B {field {sw=r;} f;};reg C {field {sw=w;} f;};",
    primaries = ["A a", "B a", "C a"].flatMap((a) => [a, a + "[2]", a + "[2] += 16"]);
  const aliases = ["", " @0", " @4", " @8", " @20", " @28", " @64"].flatMap((place) =>
    ["", "[2]", "[1][2]"].map((size) => size + place).concat(`[2]${place} += 16`),
  );
  for (const primary of primaries)
    for (const alias of aliases) {
      const type = { A: "A", B: "C", C: "B" }[primary.charAt(0)];
      yield `${types}addrmap top {${primary};alias a ${type} b${alias};${type} c;};`;
    }
}
/** Fills memories of different sizes with registers around an array with gaps. */
function* memoryDesigns() {
  const register = "reg {field {} f[32];}";
  const bodies = ["a[1] += 16;", "a[2] += 16;", "a[2];"].flatMap((array) =>
    ["", `${register} b;`, `${register} b @4;`, "a->ispresent=false;"].map(
      (body) => register + array + body,
    ),
  );
  for (let entries = 1; entries < 12; entries++)
    for (const body of bodies) {
      const memory = `external mem {mementries=${entries};memwidth=32;${body}} m;${register} c;`;
      yield* [`addrmap top {${memory}};`, `addrmap top {${memory}m->ispresent=false;};`];
    }
}
