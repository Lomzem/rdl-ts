import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { compareMaps, compile, createMap, type RegisterMap } from "../../src/index.js";
import { anyMapOf, compareTexts, describeChanges, mapOf } from "./describe.js";

const top = (body: string) => `addrmap top {${body}};`;
const reg = (name: string, body = "field {} f;") => `reg {${body}} ${name};`;
const field = (body: string, place = "f[3:0]") => top(reg("q", `field {${body}} ${place};`));
const enums = (members: string) => `enum e {${members}}; ` + field("encode=e;");
const property = (type: string, value: string) =>
  `property p {type=${type}; component=reg;}; ` + top(reg("q", `p=${value}; field {} f;`));

const doc = (type: string) => `property doc_group {type=${type}; component=reg;}; `;
const free = "field {} old[3:0];";
const grown = (body: string, other = ""): [string, string] => [
  top(reg("q", `field {${body}} f[3:0]; ${other}`)),
  top(reg("q", `field {${body}} f[4:0];`)),
];

type Row = [rule: string, before: string, after: string, ...expected: string[]];
const reservedNames =
  "rsvd RSVD0 Reserved _reserved_1 reserved_31_8 unused UNUSED_7_4 undefined _undefined2 unimplemented Unimplemented_31_8".split(
    " ",
  );
const effects = ["onread=rclr", "onwrite=woclr", "rclr", "rset", "woclr", "woset", "singlepulse"];
/** One row for each rule about the class of a change. */
const classes: Row[] = [
  // Names of generated symbols.
  ["new register name", top(reg("a")), top(reg("b")), "top.b? name a > b renamed"],
  [
    "new container name",
    top(`regfile {${reg("a")}} x;`),
    top(`regfile {${reg("a")}} y;`),
    "top.y? name x > y renamed",
  ],
  [
    "new field name",
    top(reg("q", "field {} a;")),
    top(reg("q", "field {} b;")),
    "top.q.b? name a > b renamed",
  ],
  [
    "new enum entry name",
    enums("A=1; B=2;"),
    enums("C=1; B=2;"),
    "top.q.f enumMember A=1 > C=1 renamed",
  ],
  [
    "new enum name",
    "enum d {A=1;}; " + field("encode=d;"),
    enums("A=1;"),
    "top.q.f encode d > e renamed",
  ],
  // Software for the old map can fail.
  ["address", top(reg("q @ 0")), top(reg("q @ 4")), "top.q address 0 > 4 breaking"],
  ["register removed", top(reg("q") + reg("p")), top(reg("q")), "removed top.p breaking"],
  [
    "field removed",
    top(reg("q", "field {} f; field {} g;")),
    top(reg("q", "field {} f;")),
    "removed top.q.g breaking",
  ],
  ["field moved", field("", "f[3:0]"), field("", "f[4:1]"), "top.q.f bits 3:0 > 4:1 breaking"],
  [
    "field with more bits in the other direction",
    top(reg("q", "field {} f[5:3];")),
    top(reg("q", "field {} f[0:3];")),
    "top msb0 false > true breaking",
    "top lsb0 true > false breaking",
    "top.q.f bits 5:3 > 0:3 breaking",
  ],
  [
    "field with less bits",
    field("", "f[3:0]"),
    field("", "f[2:0]"),
    "top.q.f bits 3:0 > 2:0 breaking",
  ],
  [
    "field with new low bits",
    field("", "f[4:1]"),
    field("", "f[4:0]"),
    "top.q.f bits 4:1 > 4:0 breaking",
  ],
  [
    "register width reduced",
    top(reg("q", "regwidth=32; accesswidth=16; field {} f;")),
    top(reg("q", "regwidth=16; accesswidth=16; field {} f;")),
    "top.q regWidth 32 > 16 breaking",
  ],
  [
    "smallest access",
    top(reg("q", "accesswidth=8; field {} f;")),
    top(reg("q", "accesswidth=16; field {} f;")),
    "top.q accessWidth 8 > 16 breaking",
  ],
  ["write access lost", field("sw=rw;"), field("sw=r;"), "top.q.f sw rw > r breaking"],
  ["read access lost", field("sw=r; hw=r;"), field("sw=w; hw=r;"), "top.q.f sw r > w breaking"],
  ["only one write left", field("sw=rw;"), field("sw=rw1;"), "top.q.f sw rw > rw1 breaking"],
  ["write access with an effect", field("sw=r;"), field("sw=rw1;"), "top.q.f sw r > rw1 breaking"],
  ["enum value", enums("A=1;"), enums("A=2;"), "top.q.f enumMember A=1 > A=2 breaking"],
  ["enum entry removed", enums("A=1; B=2;"), enums("A=1;"), "top.q.f enumMember B=2 > - breaking"],
  ...effects.map((effect): Row => {
    const [name = "", value = "true"] = effect.split("=");
    const initial = effect.includes("=") ? "unset" : "false";
    return [
      `new ${effect}`,
      field("reset=0;", "f[0:0]"),
      field(`reset=0; ${effect};`, "f[0:0]"),
      `top.q.f ${name} ${initial} > ${value} breaking`,
    ];
  }),
  // Bits that software saw as reserved.
  ["field with new high bits", ...grown(""), "top.q.f resized 3:0 > 4:0 additive"],
  ["new high bits, zero reset", ...grown("reset=1;"), "top.q.f resized 3:0 > 4:0 additive"],
  [
    "new high bits, other reset",
    field("reset=1;", "f[3:0]"),
    field("reset=0x11;", "f[4:0]"),
    "top.q.f resized 3:0 > 4:0 behaviour",
    "top.q.f reset 1 > 17 behaviour",
  ],
  ["new high bits that clear on read", ...grown("rclr;"), "top.q.f resized 3:0 > 4:0 behaviour"],
  [
    "new high bits of another field",
    ...grown("", "field {} g[4:4];"),
    "top.q.f resized 3:0 > 4:0 breaking",
    "removed top.q.g breaking",
  ],
  [
    "new high bits of a field that shares its old bits",
    top(reg("q", "field {sw=r; hw=w;} f[3:0]; field {sw=w; hw=r;} g[3:0];")),
    top(reg("q", "field {sw=r; hw=w;} f[4:0]; field {sw=w; hw=r;} g[3:0];")),
    "top.q.f resized 3:0 > 4:0 additive",
  ],
  [
    "more bits in msb0 order",
    top("msb0; " + reg("q", "field {} f[28:31];")),
    top("msb0; " + reg("q", "field {} f[27:31];")),
    "top.q.f resized 28:31 > 27:31 additive",
  ],
  ["new field", top(reg("q", free)), top(reg("q", free + "field {} f;")), "added top.q.f additive"],
  [
    "new field, zero reset",
    top(reg("q", free)),
    top(reg("q", free + "field {reset=0;} f;")),
    "added top.q.f additive",
  ],
  [
    "new field, other reset",
    top(reg("q", free)),
    top(reg("q", free + "field {reset=1;} f;")),
    "added top.q.f behaviour",
  ],
  [
    "new field that clears on read",
    top(reg("q", free)),
    top(reg("q", free + "field {onread=rclr;} f;")),
    "added top.q.f behaviour",
  ],
  [
    "new field with one write",
    top(reg("q", free)),
    top(reg("q", free + "field {sw=rw1;} f;")),
    "added top.q.f behaviour",
  ],
  [
    "new field on used bits",
    top(reg("q", free)),
    top(reg("q", "field {reset=1;} f[3:0];")),
    "added top.q.f breaking",
    "removed top.q.old breaking",
  ],
  // Bits of a field that only marks them as reserved.
  ...reservedNames.flatMap((name): Row[] => {
    const marked = top(reg("q", free + `field {sw=r;} ${name}[31:4];`));
    const gap = top(reg("q", free));
    return [
      [
        `new field on bits of ${name}`,
        marked,
        top(reg("q", free + `field {} f[4:4]; field {sw=r;} ${name}[31:5];`)),
        "added top.q.f additive",
        `top.q.${name} bits 31:4 > 31:5 documentation`,
      ],
      [`${name} that is now a gap`, marked, gap, `removed top.q.${name} documentation`],
      [`gap that is now ${name}`, gap, marked, `added top.q.${name} documentation`],
    ];
  }),
  [
    "reserved field with another reserved name",
    top(reg("q", free + "field {} rsvd[7:4];")),
    top(reg("q", free + "field {} unused[7:4];")),
    "top.q.unused? name rsvd > unused documentation",
  ],
  ...["is_reserved", "reserved_region_size", "rsvd_policy", "unused_irq", "undefined_op"].map(
    (name): Row => [
      `new field on bits of ${name}, which is a used field`,
      top(reg("q", `field {} ${name}[7:0];`)),
      top(reg("q", `field {} f[0:0]; field {} ${name}[7:1];`)),
      "added top.q.f breaking",
      `top.q.${name} bits 7:0 > 7:1 breaking`,
    ],
  ),
  [
    "new field with a reset on reserved bits",
    top(reg("q", "field {} rsvd[7:0];")),
    top(reg("q", "field {reset=1;} f[7:0];")),
    "added top.q.f behaviour",
    "removed top.q.rsvd documentation",
  ],
  [
    "new field on bits that a used field shares with a reserved one",
    top(reg("q", "field {sw=w;} old[3:0]; field {sw=r;} rsvd[3:0];")),
    top(reg("q", "field {reset=0;} f[3:0];")),
    "added top.q.f breaking",
    "removed top.q.old breaking",
    "removed top.q.rsvd documentation",
  ],
  [
    "field with new high bits that were reserved",
    ...grown("", "field {} rsvd[7:4];"),
    "top.q.f resized 3:0 > 4:0 additive",
    "removed top.q.rsvd documentation",
  ],
  [
    "reserved field in two parts",
    top(reg("q", free + "field {} rsvd[7:4];")),
    top(reg("q", free + "field {} rsvd0[5:4]; field {} rsvd1[7:6];")),
    "added top.q.rsvd0 documentation",
    "added top.q.rsvd1 documentation",
    "removed top.q.rsvd documentation",
  ],
  [
    "values of a reserved field",
    top(reg("q", "field {sw=rw; reset=0;} rsvd[3:0];")),
    top(reg("q", "field {sw=r; reset=1; rclr;} rsvd[3:0];")),
    "top.q.rsvd sw rw > r documentation",
    "top.q.rsvd reset 0 > 1 documentation",
    "top.q.rsvd rclr false > true documentation",
  ],
  [
    "used field that is now reserved",
    top(reg("q", "field {} f[3:0];")),
    top(reg("q", "field {} rsvd[3:0];")),
    "added top.q.rsvd documentation",
    "removed top.q.f breaking",
  ],
  [
    "reserved field that is now used",
    top(reg("q", "field {} rsvd[3:0];")),
    top(reg("q", "field {} f[3:0];")),
    "added top.q.f additive",
    "removed top.q.rsvd documentation",
  ],
  // Other things that are new.
  ["new register", top(reg("q")), top(reg("q") + reg("p")), "added top.p additive"],
  ["new enum entry", enums("A=1;"), enums("A=1; B=2;"), "top.q.f enumMember - > B=2 additive"],
  ["more elements", top(reg("q[2]")), top(reg("q[4]")), "top.q dimensions [2] > [4] additive"],
  // The hardware acts differently.
  ["reset", field("reset=1;"), field("reset=2;"), "top.q.f reset 1 > 2 behaviour"],
  ["first reset", field(""), field("reset=2;"), "top.q.f reset unset > 2 behaviour"],
  ["hardware access reduced", field("hw=rw;"), field("hw=r;"), "top.q.f hw rw > r breaking"],
  ["hardware access removed", field("hw=r;"), field("hw=na;"), "top.q.f hw r > na breaking"],
  ["hardware access widened", field("hw=r;"), field("hw=rw;"), "top.q.f hw r > rw behaviour"],
  ["write access gained", field("sw=r;"), field("sw=rw;"), "top.q.f sw r > rw behaviour"],
  [
    "interrupt type",
    field("intr;"),
    field("posedge intr;"),
    "top.q.f interruptType level > posedge behaviour",
  ],
  ["external", top(reg("q")), top("external " + reg("q")), "top.q external false > true behaviour"],
  // Text.
  ["description", field('desc="a";'), field('desc="b";'), "top.q.f desc a > b documentation"],
  ["display name", field(""), field('name="F";'), "top.q.f name f > F documentation"],
  [
    "folder",
    doc("string") + top(reg("q", 'doc_group="a/b"; field {} f;')),
    doc("string") + top(reg("q", 'doc_group="a/c"; field {} f;')),
    "top.q folder a/b > a/c documentation",
  ],
  ...["swwe", "swwel"].flatMap((gate): Row[] => [
    [
      `${gate} on a field that software could not write`,
      field("sw=r;"),
      field(`sw=rw; ${gate}=true;`),
      "top.q.f sw r > rw behaviour",
      `top.q.f ${gate} false > true behaviour`,
    ],
    [
      `${gate} removed`,
      field(`${gate}=true;`),
      field(""),
      `top.q.f ${gate} true > false behaviour`,
    ],
  ]),
  [
    "writes of software win again",
    field("precedence=hw;"),
    field("precedence=sw;"),
    "top.q.f precedence hw > sw behaviour",
  ],
  [
    "instance that is no longer present",
    top(reg("q") + reg("p", "ispresent=true; field {} f;")),
    top(reg("q") + reg("p", "ispresent=false; field {} f;")),
    "removed top.p breaking",
  ],
  [
    "folder with a number",
    doc("longint unsigned") + top(reg("q", "doc_group=1; field {} f;")),
    doc("longint unsigned") + top(reg("q", "doc_group=2; field {} f;")),
    "top.q folder 1 > 2 documentation",
  ],
  [
    "text of a user",
    property("string", '"a"'),
    property("string", '"b"'),
    "top.q p a > b documentation",
  ],
  [
    "number of a user, which can describe hardware",
    property("longint unsigned", "1"),
    property("longint unsigned", "2"),
    "top.q p 1 > 2 behaviour",
  ],
];
test.each(classes)("class: %s", (_rule, before, after, ...expected) => {
  expect(compareTexts(before, after).sort()).toEqual(expected.sort());
});

const pair =
  "property one {type=longint unsigned; component=reg;}; property two {type=longint unsigned; component=reg;}; ";
const layouts: Row[] = [
  ["fewer elements", top(reg("q[4]")), top(reg("q[2]")), "top.q dimensions [4] > [2] breaking"],
  [
    "inner elements",
    top(reg("q[2][2]")),
    top(reg("q[2][3]")),
    "top.q dimensions [2,2] > [2,3] breaking",
  ],
  ["new array", top(reg("q")), top(reg("q[2]")), "top.q dimensions [] > [2] breaking"],
  ["stride", top(reg("q[2] += 4")), top(reg("q[2] += 8")), "top.q stride 4 > 8 breaking"],
  [
    "memory",
    top("external mem {mementries=8; memwidth=32;} m;"),
    top("external mem {mementries=16; memwidth=16;} m;"),
    "top.m memWidth 32 > 16 breaking",
    "top.m memEntries 8 > 16 additive",
  ],
  [
    "register of a memory that is now a register of its own",
    top("external mem {mementries=8; memwidth=32; " + reg("q") + "} ram;"),
    top("external regfile {" + reg("q") + "} ram;"),
    "added top.ram additive",
    "removed top.ram breaking",
    "top.ram.q virtual true > false behaviour",
  ],
  [
    "write access for the first time, with a side effect",
    field("sw=r;"),
    field("sw=rw; onwrite=woclr;"),
    "top.q.f sw r > rw breaking",
    "top.q.f onwrite unset > woclr breaking",
  ],
  [
    "bit order",
    top("lsb0; " + reg("q", "field {} f[4];")),
    top("msb0; " + reg("q", "field {} f[4];")),
    "top lsb0 true > false breaking",
    "top msb0 false > true breaking",
    "top.q.f bits 3:0 > 28:31 breaking",
  ],
  [
    "alias target",
    top("reg cell {field {} f;}; cell a; cell b; alias a cell c @ 8;"),
    top("reg cell {field {} f;}; cell a; cell b; alias b cell c @ 8;"),
    "top.c aliasTarget top.a > top.b breaking",
  ],
  [
    "one user property instead of another",
    pair + top(reg("q", "one=1; field {} f;")),
    pair + top(reg("q", "two=1; field {} f;")),
    "top.q one 1 > - behaviour",
    "top.q two - > 1 behaviour",
  ],
  ["order of enum entries", enums("A=1; B=2;"), enums("B=2; A=1;")],
  ["equal values", field("reset=1;"), field("reset=4'h1; sw=rw; precedence=sw;")],
  [
    "layout of the source",
    top(reg("q")),
    "reg cell {\n field {} f;\n}; // note\n" + top("cell q;"),
  ],
];
test.each(layouts)("values: %s", (_name, before, after, ...expected) => {
  expect(compareTexts(before, after).sort()).toEqual(expected.sort());
});
test("the class of a register is the strictest one, and the counts include each register once", () => {
  const registers = (text: string, reset: number) =>
    reg("a", `desc="${text}"; field {reset=${reset};} f; field {sw=rw;} g;`) +
    reg("b", `desc="${text}"; field {} f;`) +
    reg("c") +
    reg("d");
  const before = mapOf(top(reg("z") + registers("old", 0)));
  const after = mapOf(top(reg("z") + registers("new", 1) + reg("e")));
  const { changes, counts } = compareMaps(before, after);
  expect(changes.map(({ impact }) => impact)).toEqual(["behaviour", "documentation", "additive"]);
  const none = { documentation: 0, additive: 0, renamed: 0, behaviour: 0, unknown: 0, breaking: 0 };
  expect(counts).toEqual({ ...none, documentation: 1, additive: 1, behaviour: 1 });
  const shifted = mapOf(top(registers("old", 0) + reg("z @ 0x40")));
  expect(compareMaps(before, shifted).counts).toEqual({ ...none, breaking: 5 });
});

const counter = (body: string) => field(`counter; ${body}`);
const wire = (body: string) => `signal {${body}} s; ` + top(reg("q"));
const reader = (output: string) =>
  top(reg("q", `field {counter; saturate; threshold;} a[3:0]; field {} b; b->next=a->${output};`));
/** Sources that mean the same, although they use other names or say what is true without them. */
const equals: [string, string][] = [
  ...["saturate", "threshold"].flatMap((name): [string, string][] => [
    ...["", "=5", "=4'h5"].map((value): [string, string] => [
      counter(`${name}${value};`),
      counter(`incr${name}${value};`),
    ]),
    [reader(name), reader(`incr${name}`)],
    [
      counter(`${name}=5;`),
      top(`default incr${name}=3; ` + reg("q", `field {counter; ${name}=5;} f[3:0];`)),
    ],
  ]),
  ...["rclr", "rset"].map((name): [string, string] => [
    field(`${name};`),
    field(`onread=${name};`),
  ]),
  ...["woclr", "woset"].map((name): [string, string] => [
    field(`${name};`),
    field(`onwrite=${name};`),
  ]),
  [wire("sync=false;"), wire("async;")],
  [wire("async=false;"), wire("")],
  [top("msb0=false; " + reg("q")), top(reg("q"))],
  [top("bigendian=false; " + reg("q")), top("littleendian; " + reg("q"))],
  [
    field("nonsticky intr;"),
    top("default stickybit; " + reg("q", "field {nonsticky intr;} f[3:0];")),
  ],
  [field("intr;"), field("level intr; sticky=false;")],
];
test.each(equals)("sources that mean the same have no change: %s = %s", (one, other) => {
  expect(compareTexts(one, other)).toEqual([]);
  expect(compareTexts(other, one)).toEqual([]);
  // Equal content is also what a pair of two names needs.
  const renamed = other.replace("} q;", "} x;");
  const facts = compareTexts(one, renamed).filter((fact) => !fact.startsWith("top.x? name q > x"));
  expect(facts).toEqual([]);
});
const otherNames: Row[] = [
  ["limit", counter("saturate=5;"), counter("incrsaturate=6;"), "incrsaturate 5 > 6 behaviour"],
  [
    "limit that is gone",
    counter("saturate;"),
    counter("incrsaturate=false;"),
    "saturate true > false behaviour",
  ],
  [
    "output",
    counter("incrthreshold=5;"),
    counter("threshold;"),
    "incrthreshold 5 > true behaviour",
  ],
  ["read effect", field("rclr;"), field("onread=rset;"), "onread rclr > rset breaking"],
  ["short read effect", field("rclr;"), field("rset;"), "onread rclr > rset breaking"],
  ["write effect", field("onwrite=wot;"), field("woclr;"), "onwrite wot > woclr breaking"],
  ["first effect", field(""), field("woclr;"), "woclr false > true breaking"],
];
test.each(otherNames)(
  "one change of a property with another name: %s",
  (_name, before, after, fact) => {
    expect(compareTexts(before, after)).toEqual([`top.q.f ${fact}`]);
  },
);

const word = "field {sw=rw;} f[31:0];";
const byte = "field {sw=rw;} f[7:0];";
const bit = "field {sw=r;} f;";
const matches: Row[] = [
  [
    "a register that is new in the middle",
    top(reg("a") + reg("b") + reg("c")),
    top(reg("a") + reg("x", byte) + reg("b") + reg("c")),
    "added top.x additive",
    "shifted 4 top.b top.c breaking",
  ],
  [
    "a rename in place, with a new description",
    top(reg("a", word) + reg("b", word)),
    top(reg("a", word) + reg("x", 'desc="new";' + word)),
    "top.x? name b > x renamed",
    "top.x? desc unset > new documentation",
  ],
  [
    "a rename and a move of the only register with this content",
    top(reg("a @ 0", word) + reg("b @ 4", byte)),
    top(reg("a @ 0", word) + reg("x @ 0x40", byte)),
    "top.x? name b > x renamed",
    "top.x? address 4 > 64 breaking",
  ],
  [
    "a rename and a new reset, which is not equal content",
    top(reg("a", "field {reset=0;} f;")),
    top(reg("b", "field {reset=1;} f;")),
    "added top.b additive",
    "removed top.a breaking",
  ],
  [
    "two candidates for one removed register",
    top(reg("a @ 0", word) + reg("z @ 4", byte)),
    top(reg("x @ 8", word) + reg("y @ 0xC", word) + reg("z @ 4", byte)),
    "added top.x additive",
    "added top.y additive",
    "removed top.a breaking",
  ],
  [
    "a name that now belongs to other content",
    top(reg("a", word) + reg("b", byte)),
    top(reg("b", byte) + reg("a", word)),
    "top.b address 4 > 0 breaking",
    "top.a address 0 > 4 breaking",
  ],
  [
    "a rename of a field, and one that also moved",
    top(reg("q", "field {} a[0:0]; field {} b[1:1];")),
    top(reg("q", "field {} x[0:0]; field {} y[2:2];")),
    "top.q.x? name a > x renamed",
    "added top.q.y additive",
    "removed top.q.b breaking",
  ],
  [
    "a register that is now in a register file",
    top(reg("a @ 0", word) + reg("b @ 4", byte)),
    top(reg("a @ 0", word) + `regfile {${reg("b", byte)}} group @ 4;`),
    "added top.group additive",
    "top.group.b? parent top > top.group renamed",
  ],
  [
    "a register file with a new name and address",
    top(`regfile {${reg("a", word) + reg("b", byte)}} old @ 0;`),
    top(`regfile {${reg("a", word) + reg("b", byte)}} new @ 0x100;`),
    "top.new? name old > new renamed",
    "top.new? address 0 > 256 breaking",
    "shifted 256 top.new.a? top.new.b? breaking",
  ],
  [
    "a rename inside a register file that moved",
    top(reg("z @ 0") + `regfile {${reg("a", word) + reg("b", word)}} group @ 0x10;`),
    top(reg("z @ 0") + `regfile {${reg("a", word) + reg("x", word)}} group @ 0x20;`),
    "shifted 16 top.group top.group.a breaking",
    "top.group.x? name b > x renamed",
    "top.group.x? address 20 > 36 breaking",
  ],
  [
    "a top address map with another name",
    `signal {} rst; addrmap old {${reg("a", "field {resetsignal=rst;} f;")}};`,
    `signal {} rst; addrmap new {${reg("a", "field {resetsignal=rst;} f;") + reg("b")}};`,
    "new? name old > new renamed",
    "added new.b additive",
  ],
  [
    "references that follow a rename",
    top(reg("a", "field {} on; field {} f; f->next=on;") + reg("b") + "b.f->next=a.on;"),
    top(reg("x", "field {} en; field {} f; f->next=en;") + reg("b") + "b.f->next=x.en;"),
    "added top.x additive",
    "removed top.a breaking",
    "top.b.f next top.a.on > top.x.en behaviour",
  ],
  [
    "references that follow a rename of the only difference",
    top(reg("a", "field {} on; field {} f; f->next=on;") + reg("b") + "b.f->next=a.on;"),
    top(reg("x", "field {} on; field {} f; f->next=on;") + reg("b") + "b.f->next=x.on;"),
    "top.x? name a > x renamed",
    "top.b.f next top.a.on > top.x.on renamed",
  ],
  [
    "a rename with fields in another order",
    top(reg("a", "field {} f[0:0]; field {} g[1:1];")),
    top(reg("x", "field {} g[1:1]; field {} f[0:0];")),
    "top.x? name a > x renamed",
  ],
  [
    "a rename with enum entries in another order",
    "enum e {A=1; B=2;}; " + top(reg("a", "field {encode=e;} f[3:0];")),
    "enum e {B=2; A=1;}; " + top(reg("x", "field {encode=e;} f[3:0];")),
    "top.x? name a > x renamed",
  ],
  [
    "a rename of a register file with registers in another order",
    top(`regfile {${reg("a @ 0", word) + reg("b @ 4", 'desc="old";' + byte)}} old;`),
    top(`regfile {${reg("b @ 4", 'desc="new";' + byte) + reg("a @ 0", word)}} new;`),
    "top.new? name old > new renamed",
    "top.new.b? desc old > new documentation",
  ],
  [
    "renames of two registers with a reference between them",
    top(reg("a") + reg("b", "field {} g;") + "b.g->next=a.f;"),
    top(reg("x") + reg("y", "field {} g;") + "y.g->next=x.f;"),
    "top.x? name a > x renamed",
    "top.y? name b > y renamed",
    "top.y.g next top.a.f > top.x.f renamed",
  ],
  [
    "renames in a chain of references that starts at the end",
    top(reg("a") + reg("b") + reg("c", bit) + "a.f->next=b.f; b.f->next=c.f;"),
    top(reg("x") + reg("y") + reg("z", bit) + "x.f->next=y.f; y.f->next=z.f;"),
    "top.x? name a > x renamed",
    "top.y? name b > y renamed",
    "top.z? name c > z renamed",
    "top.x.f next top.b.f > top.y.f renamed",
    "top.y.f next top.c.f > top.z.f renamed",
  ],
  [
    "renames of two fields with a reference between them, and of a field that reads one",
    top(
      reg("q", "field {} a; field {} b; b->next=a;") + reg("p", "field {} c;") + "p.c->next=q.b;",
    ),
    top(
      reg("q", "field {} x; field {} y; y->next=x;") + reg("p", "field {} z;") + "p.z->next=q.y;",
    ),
    "top.q.x? name a > x renamed",
    "top.q.y? name b > y renamed",
    "top.p.z? name c > z renamed",
    "top.p.z? next top.q.b > top.q.y renamed",
    "top.q.y? next top.q.a > top.q.x renamed",
  ],
  [
    "a new name and place for nested register files",
    top(`regfile {regfile {${reg("q")}} in;} a @ 0;`),
    top(`regfile {regfile {${reg("q")}} in;} x @ 0x100;`),
    "top.x? name a > x renamed",
    "top.x? address 0 > 256 breaking",
    "shifted 256 top.x.in? top.x.in.q? breaking",
  ],
  [
    "a register file that reads a register, both with a new name and place",
    top(reg("a @ 0") + `regfile {${reg("q", word) + reg("p")}} old @ 8; old.p.f->next=a.f;`),
    top(reg("x @ 4") + `regfile {${reg("q", word) + reg("p")}} new @ 16; new.p.f->next=x.f;`),
    "top.x? name a > x renamed",
    "top.x? address 0 > 4 breaking",
    "top.new? name old > new renamed",
    "top.new? address 8 > 16 breaking",
    "top.new.q? address 8 > 16 breaking",
    "top.new.p? address 12 > 20 breaking",
    "top.new.p.f next top.a.f > top.x.f renamed",
  ],
  [
    "a register file that is equal only after its register and the target have pairs",
    top(
      `regfile {${reg("v") + reg("s", word)}} g @ 0;` +
        `regfile {${reg("q", byte) + reg("p")}} a @ 0x10; a.p.f->next=g.v.f;`,
    ),
    top(
      `regfile {${reg("v") + reg("s", bit)}} h @ 0x20;` +
        `regfile {${reg("q", byte) + reg("p")}} x @ 0x40; x.p.f->next=h.v.f;`,
    ),
    "added top.h additive",
    "added top.h.s additive",
    "removed top.g breaking",
    "removed top.g.s breaking",
    "top.h.v? address 0 > 32 breaking",
    "top.h.v? parent top.g > top.h renamed",
    "top.x.p? address 20 > 68 breaking",
    "top.x.q? address 16 > 64 breaking",
    "top.x.p.f next top.g.v.f > top.h.v.f renamed",
    "top.x? name a > x renamed",
    "top.x? address 16 > 64 breaking",
  ],
  [
    "a signal with a new name",
    "signal {} a; " + top(reg("q")),
    "signal {} b; " + top(reg("q")),
    "b? name a > b renamed",
  ],
  [
    "a field that reads another register than before is not a rename",
    top(reg("a") + reg("c") + reg("q", "field {} b;") + "q.b->next=a.f;"),
    top(reg("a") + reg("c") + reg("q", "field {} y;") + "q.y->next=c.f;"),
    "added top.q.y breaking",
    "removed top.q.b breaking",
  ],
  ...["swwe", "swwel", "next", "enable", "resetsignal"].map((name): Row => [
    `${name} that reads a signal with a new name`,
    top(`signal {} valid_user; ${reg("q", `field {${name}=valid_user;} f;`)}`),
    top(`signal {} valid_id; ${reg("q", `field {${name}=valid_id;} f;`)}`),
    "top.valid_id? name valid_user > valid_id renamed",
    `top.q.f ${name} top.valid_user > top.valid_id renamed`,
  ]),
  [
    "an alias of a register with a new name",
    top("reg t {field {} f;}; t a; t b; alias a t c;"),
    top("reg t {field {} f;}; t x; t b; alias x t c;"),
    "top.x? name a > x renamed",
    "top.c aliasTarget top.a > top.x renamed",
  ],
  [
    "a register with another address in an address map with a new name",
    top(reg("q @ 0")),
    `addrmap other {${reg("q @ 4")}};`,
    "other? name top > other renamed",
    "other.q? address 0 > 4 breaking",
  ],
  [
    "references inside a register file with a new name and address map",
    top(
      `regfile {signal {} on; ${reg("a") + reg("b", "field {swwe=on;} f;")} b.f->next=a.f;} old;`,
    ),
    `addrmap other {regfile {signal {} on; ${
      reg("a") + reg("b", "field {swwe=on;} f;")
    } b.f->next=a.f;} new;};`,
    "other? name top > other renamed",
    "other.new? name old > new renamed",
  ],
  [
    "a gate that reads a field with a new name and width",
    top(reg("a", "field {ored;} on[1:0]; field {} f[2:2];") + reg("q") + "q.f->swwe=a.on->ored;"),
    top(reg("a", "field {ored;} en[3:0];") + reg("q") + "q.f->swwe=a.en->ored;"),
    "added top.a.en breaking",
    "removed top.a.on breaking",
    "removed top.a.f breaking",
    "top.q.f swwe top.a.on > top.a.en breaking",
  ],
  [
    "a gate that reads one of two equal signals with new names",
    top(`signal {} a; signal {} b; ${reg("q", "field {swwe=a;} f;")}`),
    top(`signal {} c; signal {} d; ${reg("q", "field {swwe=c;} f;")}`),
    "added top.c additive",
    "added top.d additive",
    "removed top.a breaking",
    "removed top.b breaking",
    "top.q.f swwe top.a > top.c breaking",
  ],
  [
    "new names of signals that differ only in their text",
    top(`signal {desc="one";} a; signal {desc="two";} b; ${reg("q")}`),
    top(`signal {desc="two";} c; signal {desc="one";} d; ${reg("q")}`),
    "top.c? name b > c renamed",
    "top.d? name a > d renamed",
  ],
  [
    "a gate that reads another signal of the old map",
    top(`signal {} a; signal {} b; ${reg("q", "field {swwe=a;} f;")}`),
    top(`signal {} a; signal {} b; ${reg("q", "field {swwe=b;} f;")}`),
    "top.q.f swwe top.a > top.b breaking",
  ],
  [
    "new names in a register file that is now external",
    top(`regfile {signal {} a; ${reg("q", "field {} f;")}} u;`),
    top(`external regfile {signal {} b; ${reg("q", "field {} g;")}} u;`),
    "top.u external false > true behaviour",
    "top.u.b? name a > b renamed",
    "top.u.q external false > true behaviour",
    "top.u.q.g? name f > g renamed",
  ],
  [
    "equal signals in different parents",
    top(`regfile {signal {} a; ${reg("q")}} u; regfile {${reg("q", word)}} v;`),
    top(`regfile {${reg("q")}} u; regfile {signal {} b; ${reg("q", word)}} v;`),
    "added top.v.b additive",
    "removed top.u.a breaking",
  ],
  [
    "a register file with an inner one, and a reference to a register with a new name and place",
    top(
      `${reg("a @ 0")} regfile {regfile {${reg("leaf", word)}} in @ 0; ` +
        `${reg("user @ 4", "field {} g;")}} old @ 0x100; old.user.g->next=a.f;`,
    ),
    top(
      `${reg("x @ 0x40")} regfile {regfile {${reg("leaf", word)}} in @ 0; ` +
        `${reg("user @ 4", "field {} g;")}} new @ 0x200; new.user.g->next=x.f;`,
    ),
    "top.x? name a > x renamed",
    "top.x? address 0 > 64 breaking",
    "top.new? name old > new renamed",
    "top.new? address 256 > 512 breaking",
    "shifted 256 top.new.in? top.new.in.leaf? breaking",
    "top.new.user? address 260 > 516 breaking",
    "top.new.user.g next top.a.f > top.x.f renamed",
  ],
  ...[
    [0, 1],
    [1, 0],
  ].map((sides): Row => {
    const file = (name: string, place: string, text: string, body: string) =>
      `regfile {${reg("q @ 0", `desc="${text}"; ${word}`)} ${reg("p @ 4", body)}} ${name} @ ${place};`;
    const texts = [
      reg("a @ 0") + file("old", "0x100", "one", "field {} g;") + "old.p.g->next=a.f;",
      reg("b @ 0x40") +
        file("new", "0x100", "two", "field {} g;") +
        "new.p.g->next=b.f;" +
        file("z", "0x200", "one", "field {sw=r;} g;"),
    ];
    const [before = "", after = ""] = sides.map((side) => top(texts[side] ?? ""));
    const expected = sides[0]
      ? [
          "removed top.new.q breaking",
          "removed top.z breaking",
          "removed top.z.p breaking",
          "top.a? name b > a renamed",
          "top.a? address 64 > 0 breaking",
          "top.old? name new > old renamed",
          "top.old.q? parent top.z > top.old renamed",
          "top.old.q? address 512 > 256 breaking",
          "top.old.p.g next top.b.f > top.a.f renamed",
        ]
      : [
          "added top.new.q additive",
          "added top.z additive",
          "added top.z.p additive",
          "top.b? name a > b renamed",
          "top.b? address 0 > 64 breaking",
          "top.new? name old > new renamed",
          "top.z.q? parent top.old > top.z renamed",
          "top.z.q? address 256 > 512 breaking",
          "top.new.p.g next top.a.f > top.b.f renamed",
        ];
    return [
      `a register file that lost a register to another one ${sides.join(" > ")}`,
      before,
      after,
      ...expected,
    ];
  }),
  ...[
    [0, 1],
    [1, 0],
  ].map((sides): Row => {
    const reader = reg("b @ 0", "field {} g;");
    const texts = [
      top(`${reg("x @ 0")} regfile {${reader}} a @ 0x100; a.b.g->next=x.f;`),
      top(`regfile {${reg("x @ 4")} ${reader} b.g->next=x.f;} a @ 0x100;`),
    ];
    const paths = ["top.x", "top.a.x"];
    const [from = "", to = ""] = sides.map((side) => paths[side]);
    const [before = "", after = ""] = sides.map((side) => texts[side]);
    const [old, next] = sides.map((side) => [0, 0x104][side]);
    const [oldParent, newParent] = sides.map((side) => ["top", "top.a"][side]);
    return [
      `a reference to a register that moved from ${from} to ${to}`,
      before,
      after,
      `${to}? address ${old} > ${next} breaking`,
      `${to}? parent ${oldParent} > ${newParent} renamed`,
      `top.a.b.g next ${from}.f > ${to}.f renamed`,
    ];
  }),
  [
    "references to a field with a new name",
    top(reg("a", "field {} on; field {} f;") + reg("b") + "b.f->next=a.on;"),
    top(reg("a", "field {} en; field {} f;") + reg("b") + "b.f->next=a.en;"),
    "top.a.en? name on > en renamed",
    "top.b.f next top.a.on > top.a.en renamed",
  ],
  [
    "renames at the same place in two register files",
    top(`regfile {${reg("a", word)}} u; regfile {${reg("b", word)}} v;`),
    top(`regfile {${reg("x", word)}} u; regfile {${reg("y", word)}} v;`),
    "top.u.x? name a > x renamed",
    "top.v.y? name b > y renamed",
  ],
  [
    "a rename of a register that now states a default value",
    top(reg("a", "field {sw=rw;} f;") + reg("z", byte)),
    top(reg("b", "field {sw=rw; hw=rw;} f;") + reg("z", byte)),
    "top.b? name a > b renamed",
  ],
  [
    "a register file with a new name and another layout",
    top(`regfile {${reg("a @ 0", word)}} old;`),
    top(`regfile {${reg("a @ 4", word)}} new;`),
    "added top.new additive",
    "top.new.a? parent top.old > top.new renamed",
    "top.new.a? address 0 > 4 breaking",
    "removed top.old breaking",
  ],
  [
    "a register that is now a register file",
    top(reg("a") + reg("b")),
    top(`regfile {${reg("c")}} a;` + reg("b")),
    "added top.a additive",
    "added top.a.c additive",
    "removed top.a breaking",
  ],
];
test.each(matches)("matching: %s", (_name, before, after, ...expected) => {
  expect(compareTexts(before, after).sort()).toEqual(expected.sort());
});

test("a reference in an incomplete map can still lead to the same instance", () => {
  const design = (signals: string, gate: string) =>
    top(`${signals} ${reg("q", `field {swwe=${gate};} f;`)}`);
  const compare = (before: string, after: string) =>
    describeChanges(compareMaps(mapOf(before), anyMapOf(after + "<%%>"))).sort();
  const [a, b] = [design("signal {} a;", "a"), design("signal {} b;", "b")];
  expect(compare(a, b)).toEqual([
    "added top.b additive",
    "top.q.f swwe top.a > top.b unknown",
    "undetermined top.a unknown",
  ]);
  // The old target is still there, so the new one is another signal.
  expect(compare(a, design("signal {} a; signal {} b;", "b"))).toEqual([
    "added top.b additive",
    "top.q.f swwe top.a > top.b breaking",
  ]);
  const source = (name: string, on: string) =>
    top(reg(name, `field {} ${on}; field {} g;`) + reg("q") + `q.f->next=${name}.${on};`);
  expect(compare(source("a", "on"), source("a", "en"))).toContain(
    "top.q.f next top.a.on > top.a.en unknown",
  );
  expect(compare(source("a", "on"), source("x", "on"))).toContain(
    "top.q.f next top.a.on > top.x.on unknown",
  );
  const alias = (name: string) => top(`reg t {field {} f;}; t ${name}; alias ${name} t c;`);
  expect(compare(alias("a"), alias("x"))).toContain("top.c aliasTarget top.a > top.x unknown");
});

test("changes follow the new map, and a removed register follows its old siblings", () => {
  const before = top(reg("a", word) + reg("b", byte) + reg("c", word));
  const after = top(reg("x @ 0x40", 'desc="x";' + word) + reg("a @ 0", 'desc="a";' + word));
  expect(compareTexts(before, after)).toEqual([
    "added top.x additive",
    "top.a desc unset > a documentation",
    "removed top.b breaking",
    "removed top.c breaking",
  ]);
});
test("another change inside a run keeps the run together but stays on its own", () => {
  const names = ["a", "b", "c", "d"];
  const registers = (names: string[], reset: number) =>
    names.map((name) => reg(name, `field {reset=${name === "b" ? reset : 0};} f;`)).join("");
  expect(compareTexts(top(registers(names, 0)), top(reg("x", word) + registers(names, 1)))).toEqual(
    [
      "added top.x additive",
      "shifted 4 top.a top.c top.d breaking",
      "top.b address 4 > 8 breaking",
      "top.b.f reset 0 > 1 behaviour",
    ],
  );
});
test("registers with one name are pairs in the order of the map", () => {
  const named = (...registers: string[]) =>
    registers.flatMap((text) => mapOf(top(text)).roots.flatMap((root) => root.children));
  const [first, second] = [reg("a @ 0"), reg("a @ 4", byte)];
  const before = createMap({ roots: named(first, second, reg("b @ 8")), complete: true });
  const after = createMap({ roots: named(reg("x @ 12", word), first, second), complete: true });
  assert.deepEqual(describeChanges(compareMaps(before, after)), [
    "added top.x additive",
    "removed top.b breaking",
  ]);
});
test("an incomplete map leaves missing registers and fields open", () => {
  function partial(text: string) {
    const result = compile(text);
    assert(result.status === "partial");
    return result.map;
  }
  const full = mapOf(top(reg("a", "field {} f; field {} g;") + reg("b")));
  const cut = partial(top(reg("a", "field {} f;") + reg("c", byte)) + "<%%>");
  const forward = compareMaps(full, cut);
  expect(forward.unlisted).toBe("unknown");
  expect(describeChanges(forward).sort()).toEqual([
    "added top.c additive",
    "undetermined top.a.g unknown",
    "undetermined top.b unknown",
  ]);
  const back = compareMaps(cut, full);
  expect(back.unlisted).toBe("unknown");
  expect(describeChanges(back).sort()).toEqual([
    "removed top.c breaking",
    "undetermined top.a.g unknown",
    "undetermined top.b unknown",
  ]);
  const renamed = partial(top(reg("a", "field {} f; field {} g;") + reg("x")) + "<%%>");
  expect(describeChanges(compareMaps(full, renamed)).sort()).toEqual([
    "added top.x additive",
    "undetermined top.b unknown",
  ]);
  expect(compareMaps(cut, cut)).toMatchObject({ unlisted: "unknown", changes: [] });
  const otherTop = partial("addrmap next {" + reg("b") + "};<%%>");
  expect(describeChanges(compareMaps(mapOf(top(reg("b"))), otherTop)).sort()).toEqual([
    "added next additive",
    "added next.b additive",
    "undetermined top unknown",
    "undetermined top.b unknown",
  ]);
});
test("a value that is not available is unknown, even if both maps lack it", () => {
  function partial(reset: string): RegisterMap {
    const result = compile(field(`reset=${reset};`));
    assert(result.status === "partial");
    return result.map;
  }
  const [missing, same] = [partial("none"), partial("none")];
  const known = mapOf(field("reset=1;"));
  expect(describeChanges(compareMaps(missing, same))).toEqual([
    "top.q.f reset unavailable > unavailable unknown",
  ]);
  // One object in both maps, as in two versions of a project.
  expect(describeChanges(compareMaps(missing, missing))).toHaveLength(1);
  expect(describeChanges(compareMaps(missing, known))).toEqual([
    "top.q.f reset unavailable > 1 unknown",
  ]);
});
test("a reserved or new field with a value that is not available is unknown too", () => {
  const reserved = (reset: string) => top(reg("q", `field {reset=${reset};} rsvd[3:0];`));
  const cut = anyMapOf(reserved("none"));
  expect(describeChanges(compareMaps(mapOf(reserved("1")), cut))).toEqual([
    "top.q.rsvd reset 1 > unavailable unknown",
  ]);
  const hidden = describeChanges(
    compareMaps(anyMapOf(field("sw=none;")), mapOf(field("swwe=true;"))),
  );
  expect(hidden).toContain("top.q.f swwe false > true unknown");
  const [narrow, wide] = [field("sw=r; onwrite=none;"), field("sw=rw; onwrite=none;")];
  expect(describeChanges(compareMaps(anyMapOf(narrow), anyMapOf(wide)))).toContain(
    "top.q.f sw r > rw unknown",
  );
  for (const missing of ["reset=none;", "sw=none;", "woclr=none;"]) {
    const added = anyMapOf(top(reg("q", `${free} field {${missing}} f;`)));
    expect(describeChanges(compareMaps(mapOf(top(reg("q", free))), added))).toEqual([
      "added top.q.f unknown",
    ]);
  }
});
test("a map from a caller can have a reset value without a property", () => {
  const map = mapOf(field("reset=1;"));
  const [root, register, data] = [map.roots[0], map.find("top.q"), map.find("top.q.f")];
  assert(root?.kind === "addrmap" && register?.kind === "reg" && data?.kind === "field");
  const withReset = (reset: bigint) =>
    createMap({
      complete: true,
      roots: [
        { ...root, children: [{ ...register, children: [{ ...data, reset, properties: {} }] }] },
      ],
    });
  expect(describeChanges(compareMaps(withReset(1n), withReset(2n)))).toEqual([
    "top.q.f reset 1 > 2 behaviour",
  ]);
});
test("a comparison is frozen and holds the instances of both maps", () => {
  const [before, after] = [field("reset=1;"), field("reset=2;")].map(mapOf);
  assert(before && after);
  const result = compareMaps(before, after);
  const [change] = result.changes;
  assert(change?.status === "changed");
  expect(change.before === before.find("top.q")).toBe(true);
  expect(change.fields[0]?.after === after.find("top.q.f")).toBe(true);
  const pending: unknown[] = [result];
  for (const value of pending) {
    if (!value || typeof value !== "object") continue;
    expect(Object.isFrozen(value)).toBe(true);
    const parts: unknown[] = "path" in value ? [] : Object.values(value);
    pending.push(...parts);
  }
});
