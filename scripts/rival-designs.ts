interface Statement {
  /** Two statements are rivals if their names differ, apart from `intr` and `nonsticky`. */
  readonly name: string;
  readonly text: string;
}
interface Group {
  readonly statements: readonly Statement[];
  /** What the component has besides its rivals. */
  readonly own?: string;
  readonly kind?: "field" | "signal" | "addrmap";
}
export interface RivalDesign {
  readonly text: string;
  /** One body has two rivals, so an error has to say this. The reference accepts some of them. */
  readonly exclusive: boolean;
}
const forms = (name: string, values: readonly string[]) =>
  values.map((value) => ({ name, text: name + value }));
const areRivals = ({ name }: Statement, other: Statement) =>
  name !== other.name && [name, other.name].sort().join(" ") !== "intr nonsticky";
const flags = (names: string) =>
  names.split(" ").flatMap((name) => forms(name, ["", "=false", "=(1==0)", "=Y"]));
const numbers = (names: string) =>
  names.split(" ").flatMap((name) => forms(name, ["=1", "=4'd1", "=(1+1)"]));
const effects = (name: string, first: string, second: string, parameter: string) =>
  forms(name, [`=${first}`, `=${second}`, `=((1==1)?${first}:${second})`, `=${parameter}`]);
const interrupts = ["posedge", "level"].map((modifier) => ({
  name: "intr",
  text: `${modifier} intr`,
}));
const persistence = [...flags("sticky stickybit"), { name: "nonsticky", text: "nonsticky intr" }];
const references = (names: string) => names.split(" ").flatMap((name) => forms(name, ["=s", "=u"]));
const groups: readonly Group[] = [
  { statements: [...flags("rclr rset"), ...effects("onread", "rclr", "rset", "R")] },
  { statements: [...flags("woclr woset"), ...effects("onwrite", "woset", "wzc", "O")] },
  {
    statements: [
      ...flags("counter intr"),
      ...interrupts,
      { name: "nonsticky", text: "nonsticky intr" },
    ],
  },
  { statements: persistence },
  { statements: persistence, own: "intr;" },
  { statements: persistence, own: "posedge intr;" },
  { statements: persistence, own: "we;" },
  { statements: flags("we wel") },
  { statements: flags("swwe swwel") },
  {
    statements: [...flags("saturate incrsaturate"), ...numbers("saturate incrsaturate")],
    own: "counter;",
  },
  { statements: flags("saturate incrsaturate"), own: "counter; overflow;" },
  {
    statements: [...flags("threshold incrthreshold"), ...numbers("threshold incrthreshold")],
    own: "counter;",
  },
  { statements: numbers("incrvalue incrwidth"), own: "counter;" },
  { statements: numbers("decrvalue decrwidth"), own: "counter;" },
  { statements: references("hwenable hwmask") },
  { statements: references("enable mask"), own: "intr;" },
  { statements: references("haltenable haltmask"), own: "intr;" },
  { statements: flags("sync async"), kind: "signal" },
  { statements: flags("activehigh activelow"), kind: "signal" },
  ...["bigendian littleendian", "msb0 lsb0", "rsvdset rsvdsetX"].map((names): Group => ({
    statements: flags(names),
    kind: "addrmap",
  })),
];
/** The grammar has no dynamic assignment with a modifier. */
const isDynamic = (statements: readonly Statement[]) =>
  statements.every(({ text }) => !text.includes(" "));
interface Bodies {
  readonly defaults?: readonly (readonly Statement[])[];
  readonly own?: readonly Statement[];
  readonly dynamic?: readonly Statement[];
  readonly unused?: boolean;
  readonly absent?: boolean;
}
const list = (statements: readonly Statement[], prefix: string) =>
  statements.map(({ text }) => `${prefix}${text};`).join(" ");
function design({ own: extra = "", kind = "field" }: Group, bodies: Bodies): RivalDesign {
  const { defaults = [], own = [], dynamic = [], unused = false, absent = false } = bodies;
  const [outer = "", middle = "", inner = ""] = defaults.map((body) => list(body, "default "));
  const access = `${kind === "field" ? "sw=rw; hw=rw; " : ""}${absent ? "ispresent=false; " : ""}`;
  const body = `${access}${extra} ${list(own, "")}`;
  const other = "reg { field {} g; } r1;";
  const subject = {
    field: `reg { ${inner} field { ${body} } x[4]; ${absent ? `field { ${extra} ${list(defaults.at(-1) ?? [], "")} } y[4]; ` : ""}${list(dynamic, "x->")} } r0;`,
    signal: `reg { ${inner} signal { ${body} } x; field {} f; ${list(dynamic, "x->")} } r0;`,
    addrmap: `addrmap { ${inner} addrmap { ${body} ${other} } x; ${absent ? other : ""} ${list(dynamic, "x->")} } r0;`,
  }[kind];
  const block = kind === "addrmap" ? "addrmap" : "regfile";
  const text =
    `addrmap top #(boolean Y=true, onreadtype R=rset, onwritetype O=woclr) { ` +
    `signal { activehigh; } s[4]; signal { activehigh; } u[4]; ${outer} ` +
    (unused
      ? `${block} unused { ${subject} }; ${other} };`
      : `${block} { ${middle} ${subject} } g; };`);
  const exclusive = [...defaults, own, dynamic].some(
    ([first, second]) => first && second && areRivals(first, second),
  );
  return { text, exclusive };
}
function* pairs({ statements }: Group) {
  for (const a of statements) for (const b of statements) if (a.name !== b.name) yield [a, b];
}
/** Every pair of rivals in every group, in every place where two of them can meet. */
export function* rivalDesigns(): Generator<RivalDesign> {
  for (const group of groups) {
    const { statements } = group;
    for (const pair of pairs(group)) {
      const a = pair.slice(0, 1),
        b = pair.slice(1);
      yield design(group, { own: pair });
      yield design(group, { defaults: [pair] });
      yield design(group, { defaults: [pair, a] });
      yield design(group, { defaults: [pair], own: a });
      yield design(group, { defaults: [a, b] });
      yield design(group, { defaults: [a], own: b });
      yield design(group, { defaults: [a, b, a], absent: true });
      yield design(group, { defaults: [a, b], own: a });
      const hasDynamic = group.kind !== "addrmap" && isDynamic(b);
      if (hasDynamic && isDynamic(a)) yield design(group, { dynamic: pair });
      if (hasDynamic) {
        yield design(group, { own: a, dynamic: b });
        yield design(group, { defaults: [a], dynamic: b });
      }
      yield design(group, { own: pair, unused: true });
      yield design(group, { defaults: [pair], unused: true });
    }
    // Only its place can matter for the outermost of three, so one value of it is enough.
    const outermost = statements.filter(
      ({ name }, i) => statements.findIndex((other) => other.name === name) === i,
    );
    for (const outer of outermost)
      for (const [middle = outer, inner = outer] of pairs(group))
        yield design(group, { defaults: [[outer], [middle], [inner]] });
  }
}
