import { compile, compareMaps, type MapComparison, type RegisterMap } from "../src/index.js";
import { adoptMap } from "../src/map/index.js";

interface Design {
  readonly count: number;
  /** Adds one register before this position. */
  readonly insertAt?: number;
  readonly resetOf: (register: number) => number;
}
function source({ count, insertAt, resetOf }: Design) {
  const registers = Array.from({ length: count }, (_, i) => {
    const fields = [0, 1, 2, 3].map(
      (f) =>
        `field { desc="Part ${f} of ${i}"; sw=rw; hw=r; reset=${(resetOf(i) + f) % 256}; } f${f}[${f * 8 + 7}:${f * 8}];`,
    );
    return `reg { ${fields.join(" ")} } r${i};`;
  });
  if (insertAt !== undefined) registers.splice(insertAt, 0, "reg { field {} f; } inserted;");
  return `addrmap top {\n${registers.join("\n")}\n};\n`;
}
function mapOf(design: Design): RegisterMap {
  const result = compile(source(design));
  if (result.status !== "valid") throw Error("The benchmark source is not valid.");
  return result.map;
}
/** The next version of a project after an edit in one register. It shares all the other ones. */
function editedMap(map: RegisterMap, complete: boolean): RegisterMap {
  const [root] = map.roots;
  if (!root) throw Error("The benchmark map is empty.");
  const children = [...root.children];
  const position = children.length >> 1;
  const edited = mapOf({ count: position + 1, resetOf: (i) => same(i) + 1 }).find(
    `top.r${position}`,
  );
  if (edited) children[position] = edited;
  return adoptMap({
    complete,
    roots: [Object.freeze({ ...root, children: Object.freeze(children) })],
  });
}
const same = (register: number) => register % 200;
const scenarios: Record<string, (count: number) => Design> = {
  "no change": (count) => ({ count, resetOf: same }),
  "one change": (count) => ({ count, resetOf: (i) => same(i) + (i === count >> 1 ? 1 : 0) }),
  "one insert": (count) => ({
    count,
    insertAt: Math.max(count - 5000, count >> 1),
    resetOf: same,
  }),
  "all changed": (count) => ({ count, resetOf: (i) => same(i) + 1 }),
};
const expected: Record<string, (result: MapComparison, count: number) => boolean> = {
  "no change": ({ changes }) => changes.length === 0,
  "one change": ({ changes }) => changes.length === 1 && changes[0]?.status === "changed",
  "one insert": ({ changes }, count) => {
    const [added, shift] = changes;
    const moved = Math.min(5000, count - (count >> 1));
    return (
      changes.length === 2 &&
      added?.status === "added" &&
      shift?.status === "shifted" &&
      shift.members.length === moved
    );
  },
  "all changed": ({ changes }, count) => changes.length === count,
};
export interface Timing {
  readonly count: number;
  readonly scenario: string;
  /** Milliseconds of each run, in order. The first run is the cold one. */
  readonly runs: readonly number[];
}
type Check = (result: MapComparison) => boolean;
function timesOf(before: RegisterMap, after: RegisterMap, repeats: number, isRight: Check) {
  return Array.from({ length: repeats }, () => {
    const start = performance.now();
    const result = compareMaps(before, after);
    const time = performance.now() - start;
    if (!isRight(result)) throw Error("The benchmark got a wrong result.");
    return time;
  });
}
export function measure(count: number, repeats: number): Timing[] {
  const before = mapOf({ count, resetOf: same });
  const separate = Object.entries(scenarios).map(([scenario, design]) => {
    const isRight: Check = (result) => expected[scenario]?.(result, count) ?? false;
    const runs = timesOf(before, mapOf(design(count)), repeats, isRight);
    return { count, scenario, runs };
  });
  const shared = [true, false].map((complete) => {
    const isRight: Check = ({ changes }) => changes.length === 1;
    const runs = timesOf(before, editedMap(before, complete), repeats, isRight);
    return { count, scenario: complete ? "one edit" : "one edit, incomplete", runs };
  });
  return [...separate, ...shared];
}
