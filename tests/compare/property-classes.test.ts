import { expect, test } from "bun:test";
import { builtinProperties } from "../../src/elaborate/index.js";
import type { Impact } from "../../src/index.js";
import { compareTexts } from "./describe.js";

type Change = [properties: string, before: string, after: string, impact: Impact];
/** The class of a change of each hardware property, from the value `before` to the value `after`. */
const table: Change[] = [
  // Text.
  ["name desc", '"a"', '"b"', "documentation"],
  // An access is gone, or the hardware can discard a software write.
  ["sw hw", "rw", "r", "breaking"],
  ["swwe swwel", "false", "pin_a", "breaking"],
  ["precedence", "sw", "hw", "breaking"],
  // The same read or write now does something else, or reaches other bits.
  ["onread", "rclr", "rset", "breaking"],
  ["onwrite", "woclr", "woset", "breaking"],
  ["rclr rset woclr woset singlepulse", "false", "true", "breaking"],
  ["bigendian littleendian msb0 lsb0", "false", "true", "breaking"],
  ["accesswidth", "32", "16", "breaking"],
  ["memwidth", "32", "16", "breaking"],
  // More of the same.
  ["mementries", "8", "16", "additive"],
  ["fieldwidth", "1", "2", "additive"],
  // Only generated symbols change.
  ["encode", "enum_a", "enum_b", "renamed"],
  // The hardware changes the value of a field in another way or at another time.
  ["reset", "0", "1", "behavior"],
  ["next resetsignal", "pin_a", "pin_b", "behavior"],
  ["we wel hwset hwclr", "false", "true", "behavior"],
  ["hwenable hwmask", "pin_a", "pin_b", "behavior"],
  ["counter sticky stickybit", "false", "true", "behavior"],
  ["incr decr", "pin_a", "pin_b", "behavior"],
  ["incrvalue decrvalue", "1", "2", "behavior"],
  ["incrwidth decrwidth", "1", "2", "behavior"],
  ["saturate incrsaturate decrsaturate", "false", "true", "behavior"],
  // The hardware has another output or interrupt.
  ["threshold incrthreshold decrthreshold overflow underflow", "false", "true", "behavior"],
  ["intr swacc swmod anded ored xored paritycheck", "false", "true", "behavior"],
  ["enable mask haltenable haltmask", "pin_a", "pin_b", "behavior"],
  // The bus, the reset or the free bits of a register behave in another way.
  ["regwidth", "32", "64", "behavior"],
  ["signalwidth", "1", "2", "behavior"],
  ["sync async cpuif_reset field_reset activehigh activelow", "false", "true", "behavior"],
  ["shared errextbus sharedextbus bridge rsvdset rsvdsetX", "false", "true", "behavior"],
  // Tools read these. Each address that they change is also a change of its own.
  ["alignment", "4", "8", "behavior"],
  ["addressing", "regalign", "compact", "behavior"],
  ["donttest dontcompare", "false", "true", "behavior"],
  ["hdl_path hdl_path_gate", '"a"', '"b"', "behavior"],
  ["hdl_path_slice hdl_path_gate_slice", `'{"a"}`, `'{"b"}`, "behavior"],
];
/** The properties that an instance holds as a value of its own, with the text of that change. */
const ownValues: Record<string, string> = {
  regwidth: "regWidth 32 > 64",
  accesswidth: "accessWidth 32 > 16",
  memwidth: "memWidth 32 > 16",
  mementries: "memEntries 8 > 16",
  signalwidth: "signalWidth 1 > 2",
  fieldwidth: "resized 0:0 > 1:0",
};
const names = (properties: string) => properties.split(" ");
const wide = new Set([
  "encode",
  "incrvalue",
  "decrvalue",
  "incrwidth",
  "decrwidth",
  "msb0",
  "lsb0",
]);
/** A map in which each kind of component can hold the property. */
function source(name: string, value: string) {
  const { components = [] } = builtinProperties[name] ?? {};
  const place = ["field", "reg", "mem", "regfile", "addrmap", "signal"].find((kind) =>
    components.some((component) => component === kind),
  );
  const at = (kind: string) => (kind === place ? `${name}=${value};` : "");
  const reset = name === "singlepulse" ? "reset=0;" : "";
  const size = ["mementries=4;", "memwidth=32;"].filter((text) => !text.startsWith(name)).join("");
  const others = `regfile {${at("regfile")} reg {field {} f;} q;} file @ 0x200;
    external mem {${size} ${at("mem")}} memory @ 0x300;`;
  const isBridge = name === "shared" || name === "bridge";
  return `enum enum_a {A=0;}; enum enum_b {A=0;}; signal {} pin_a; signal {} pin_b;
    signal {${at("signal")}} pin_c;
    addrmap view {${name === "errextbus" ? "external " : ""}reg {${at("reg")} field {${reset}${at("field")}} f${wide.has(name) ? "[3:0]" : ""};} q;};
    addrmap top {
      ${name === "shared" ? "bridge;" : at("addrmap")}
      view part @ 0;
      view other @ 0x100;
      ${isBridge ? "" : others}
    };`;
}
for (const [properties, before, after, impact] of table)
  test.each(names(properties))(`%s from ${before} to ${after} is ${impact}`, (name) => {
    const facts = compareTexts(source(name, before), source(name, after));
    const value = (text: string) => text.replace(/^'\{(.*)\}$/u, "[$1]").replaceAll('"', "");
    const change = ownValues[name] ?? `${name} ${value(before)} > ${value(after)}`;
    expect(facts.map((fact) => fact.replace(/^\S+ /u, ""))).toContain(`${change} ${impact}`);
  });
test("the table has each hardware property, except the one that removes an instance", () => {
  const listed = table.flatMap(([properties]) => names(properties));
  expect([...listed, "ispresent"].sort()).toEqual(Object.keys(builtinProperties).sort());
});
