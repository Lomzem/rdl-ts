const flags =
  "counter intr singlepulse sticky stickybit rclr rset woclr woset swwe swwel swmod swacc we wel anded ored xored hwclr hwset overflow underflow incrthreshold decrthreshold incrsaturate decrsaturate threshold saturate paritycheck donttest dontcompare";
const references =
  "swwe swwel we wel hwclr hwset hwenable hwmask next incr decr incrvalue decrvalue incrthreshold decrthreshold incrsaturate decrsaturate enable mask haltenable haltmask reset resetsignal";
const values =
  "onread=rclr onread=rset onread=ruser onwrite=woset onwrite=woclr onwrite=wot onwrite=wzs onwrite=wzc onwrite=wzt onwrite=wclr onwrite=wset onwrite=wuser incrvalue=1 decrvalue=1 incrwidth=1 decrwidth=1 incrsaturate=1 reset=1 encode=E";
const edges = "posedge negedge bothedge level nonsticky";
const words = (text: string) => text.split(" ");
/** The statements in the body of a field `f`, and those after it. */
type Setting = readonly [body: string, after: string];
const settings: readonly Setting[] = [
  ["", ""],
  ...words(flags).flatMap((name): Setting[] => [
    [`${name};`, ""],
    [`${name}=false;`, ""],
  ]),
  ...words(references).flatMap((name) =>
    ["o", "s"].map((target): Setting => ["", `f->${name}=${target};`]),
  ),
  ...words(values).map((value): Setting => [`${value};`, ""]),
  ...words(edges).map((edge): Setting => [`${edge} intr;`, ""]),
];
const top = (body: string) => `enum E {A=0;};addrmap top {${body}};`;
const field = (access: string, [body, after]: Setting) =>
  top(`signal {activehigh;} s;reg {field {reset=0;} o;field {${access}${body}} f;${after}} x;`);
const accesses = words("rw r w na rw1 w1").flatMap((sw) =>
  words("rw r w na").map((hw) => `sw=${sw};hw=${hw};`),
);
/** Settings that conflict with others also under one access. */
const paired = ["", "hw=r;", "sw=r;hw=w;"].flatMap((access) =>
  words("singlepulse sticky stickybit counter intr").map((name) => `${access}${name};reset=0;`),
);
/** The name of the property in an assignment. */
const nameOf = (text: string) => /^\w*/u.exec(text)?.[0] ?? "";
function* fieldDesigns() {
  for (const access of accesses) for (const setting of settings) yield field(access, setting);
  for (const own of paired)
    for (const [body, after] of settings)
      if (nameOf(body) !== "reset" && !own.includes(`${nameOf(body)};`))
        yield field(own, [body, after]);
}
const plain = "reg {field {} f;} y;";
/** For each kind of component its properties, and the texts with a body for them. */
const components: readonly (readonly [string, (body: string) => readonly string[]])[] = [
  [
    "signalwidth=1 signalwidth=4 signalwidth=0 sync async sync=false cpuif_reset field_reset activehigh activelow activehigh=false",
    (body) => [
      `signal {${body}} s;${plain}`,
      `signal {${body}} s;reg {field {resetsignal=s;} f;field {resetsignal=s;} g;} x;`,
      `signal {${body}} s;reg {field {} f;f->we=s;f->next=s;} x;`,
    ],
  ],
  [
    "regwidth=8 regwidth=64 regwidth=12 accesswidth=8 accesswidth=64 errextbus errextbus=false donttest dontcompare",
    (body) => stored(`reg {${body}field {} f;} x;${plain}`),
  ],
  [
    "alignment=4 alignment=16 alignment=3 sharedextbus errextbus errextbus=false donttest dontcompare",
    (body) => stored(`regfile {${body}${plain}} x;${plain}`),
  ],
  [
    "mementries=0 mementries=8 memwidth=8 memwidth=12 memwidth=0 sw=r sw=w sw=na sw=rw1",
    (body) => [
      ...stored(`mem {${body}} x;${plain}`),
      `external mem {${body}${plain}} x;`,
      `external mem {${body}reg {field {sw=r;} f;} y;} x;`,
      `external mem {${body}reg {field {hw=w;} f;} y;} x;`,
    ],
  ],
  [
    "alignment=4 alignment=6 sharedextbus errextbus bigendian littleendian addressing=compact addressing=fullalign rsvdset rsvdsetX msb0 lsb0 bridge donttest dontcompare",
    (body) =>
      stored(`addrmap {${body}addrmap {${plain}} a;addrmap {${plain}} b;} x;${plain}`).concat(
        `${body}reg {field {} f[3];field {} g[4];} x;`,
      ),
  ],
];
const stored = (text: string) => ["", "external ", "internal "].map((storage) => storage + text);
/** The properties of a component, alone and in pairs. */
function bodiesOf(names: readonly string[]) {
  const pairs = names.flatMap((a, i) =>
    names.slice(i + 1).flatMap((b) => (nameOf(a) === nameOf(b) ? [] : [`${a};${b};`])),
  );
  return ["", ...names.map((name) => `${name};`), ...pairs];
}
export function* propertyDesigns() {
  yield* fieldDesigns();
  for (const [names, texts] of components)
    for (const body of bodiesOf(words(names))) yield* texts(body).map(top);
}
