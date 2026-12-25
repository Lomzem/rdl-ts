interface Statement {
  /** Two statements are rivals if their names differ. */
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
  /** The reference takes rivals among the defaults of one body, and the specification does not. */
  readonly strict: boolean;
}
const forms = (name: string, values: readonly string[]) =>
  values.map((value) => ({ name, text: name + value }));
const flags = (names: string) =>
  names.split(" ").flatMap((name) => forms(name, ["", "=false", "=(1==0)", "=Y"]));
const numbers = (names: string) =>
  names.split(" ").flatMap((name) => forms(name, ["=1", "=(1+1)"]));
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
interface Bodies {
  readonly defaults?: readonly (readonly Statement[])[];
  readonly own?: readonly Statement[];
  readonly dynamic?: readonly Statement[];
  readonly unused?: boolean;
}
const list = (statements: readonly Statement[], prefix: string) =>
  statements.map(({ text }) => `${prefix}${text};`).join(" ");
function design({ own: extra = "", kind = "field" }: Group, bodies: Bodies): RivalDesign {
  const { defaults = [], own = [], dynamic = [], unused = false } = bodies;
  const [outer = "", middle = "", inner = ""] = defaults.map((body) => list(body, "default "));
  const body = `${kind === "field" ? "sw=rw; hw=rw; " : ""}${extra} ${list(own, "")}`;
  const other = "reg { field {} g; } r1;";
  const subject = {
    field: `reg { ${inner} field { ${body} } x[4]; ${list(dynamic, "x->")} } r0;`,
    signal: `reg { ${inner} signal { ${body} } x; field {} f; ${list(dynamic, "x->")} } r0;`,
    addrmap: `addrmap { ${inner} addrmap { ${body} ${other} } x; ${list(dynamic, "x->")} } r0;`,
  }[kind];
  const block = kind === "addrmap" ? "addrmap" : "regfile";
  const text =
    `addrmap top #(boolean Y=true, onreadtype R=rset, onwritetype O=woclr) { ` +
    `signal { activehigh; } s[4]; signal { activehigh; } u[4]; ${outer} ` +
    (unused
      ? `${block} unused { ${subject} }; ${other} };`
      : `${block} { ${middle} ${subject} } g; };`);
  return { text, strict: defaults.some((statements) => statements.length > 1) };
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
      yield design(group, { defaults: [a, b], own: a });
      if (group.kind !== "addrmap") {
        yield design(group, { dynamic: pair });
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
