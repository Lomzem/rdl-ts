import { Random } from "./random.js";
/** Random valid designs that use every way to give an instance an address or a field a position. */
export function* addressDesigns(count: number) {
  for (let seed = 1; seed <= count; seed++)
    yield { name: `addresses-${seed}`, text: new Design(seed).text() };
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
    for (let i = this.below(2); i; i--)
      text += `\naddrmap {${this.group("addrmap", 2)}} ${this.name()};`;
    // The reference compiler takes the size of a bridge from the view with the highest address.
    text += `\naddrmap {${this.group("addrmap", 2)}} ${this.name()} @0x40;`;
    return `${text}\naddrmap {${this.group("addrmap", 2)}} ${this.name()} @${room(4)};`;
  }
  private group(kind: Group, depth: number) {
    const msb0 = kind === "addrmap" && this.chance(3);
    let text = this.properties(kind, msb0);
    this.msb0 = kind === "addrmap" ? msb0 : this.msb0;
    const places = Array.from({ length: 6 }, (_, i) => (i + 1) * 2 * room(depth));
    if (this.chance(2)) places.reverse();
    for (let i = 1 + this.below(5); i; i--) {
      const outer = this.msb0;
      const component = this.component(kind, depth);
      this.msb0 = outer;
      text += `\n${component} ${this.name()}${this.placement(kind, depth, places)}`;
    }
    return text;
  }
  private msb0 = false;
  private properties(kind: Group, msb0: boolean) {
    if (kind === "mem") return "";
    const parts: string[] = [];
    if (this.chance(3)) parts.push(`alignment=${this.pick([1, 2, 4, 8, 16, 64])};`);
    if (this.chance(4)) parts.push("sharedextbus;");
    if (kind === "regfile") return parts.join("");
    if (this.chance(2))
      parts.push(`addressing=${this.pick(["compact", "regalign", "fullalign"])};`);
    if (msb0) parts.push("msb0;");
    else if (this.chance(3)) parts.push("lsb0;");
    return parts.join("");
  }
  private component(parent: Group, depth: number) {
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
    const size = `mementries=${4096 + this.below(100)}; memwidth=${this.memoryWidth};`;
    return `external mem {${size} sw=r;${this.chance(2) ? "" : this.group("mem", 0)}}`;
  }
  private placement(kind: Group, depth: number, places: number[]) {
    const array = this.chance(3);
    const size = array ? this.pick(["[1]", "[3]", "[6]", "[2][3]", "[4][1]"]) : "";
    const at = kind !== "mem" && this.chance(3) ? places.shift() : undefined;
    // An array with gaps ends at its last element here, but after a full stride in the reference
    // compiler. The register after it hides this difference.
    if (at !== undefined && array && this.chance(2))
      return `${size} @${at} += ${room(depth) / 8};\n${this.register(32)} ${this.name()} @${at + room(depth)};`;
    if (at !== undefined) return `${size} @${at};`;
    return this.chance(3) ? `${size} %= ${this.pick([1, 2, 4, 8, 16, 128])};` : `${size};`;
  }
  private register(limit: number) {
    const widths = [8, 16, 32, 32, 64, 128].filter((width) => width / 2 < limit);
    const width = this.pick(widths) ?? 8;
    const access = this.pick(widths.filter((value) => value <= width)) ?? 8;
    const accessWidth = this.chance(2) ? ` accesswidth=${access};` : "";
    return `reg {regwidth=${width};${accessWidth} ${this.fields(Math.min(width, limit))}}`;
  }
  /** Each byte starts with an explicit position and goes on with implicit ones. */
  private fields(width: number) {
    let text = "";
    const bytes = Array.from({ length: Math.floor(width / 8) }, (_, i) => i);
    const order = this.chance(2) ? bytes : this.shuffle(bytes);
    for (const byte of order.slice(0, 1 + this.below(3))) {
      const first = 1 + this.below(4),
        skipped = this.below(2),
        low = byte * 8 + (this.msb0 ? 8 - skipped - first : skipped),
        high = low + first - 1;
      const range = this.msb0 ? `[${low}:${high}]` : `[${high}:${low}]`;
      text += `field {sw=r;} ${this.name()}${range};`;
      if (this.chance(2)) text += `field {sw=r;} ${this.name()}[2];`;
      if (this.chance(3)) text += `field {sw=r; fieldwidth=1;} ${this.name()};`;
    }
    return text;
  }
}
