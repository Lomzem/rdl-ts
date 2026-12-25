import { none } from "../source/index.js";
import type { SyntaxNode } from "../syntax/index.js";
import { builtinProperties, synonymsOf } from "./properties.js";
import { enabled, stringify, type Session } from "./session.js";
import { clearProperty, derivedTrue, setProperty } from "./assignments.js";
import type { Assignment, Draft, Write } from "./types.js";

const NONSTICKY = "nonsticky";
const groups = new Map<string, readonly string[]>();
for (const { group } of Object.values(builtinProperties)) {
  // The values of these two decide whether they exclude each other.
  if (!group || group === "donttest dontcompare") continue;
  const names = group.split(" ");
  for (const name of names) groups.set(name, names);
}
/** `nonsticky intr` competes with `counter`, and with `sticky` and `stickybit` as well. */
const namesOf = ({ property, modifier }: Assignment) =>
  modifier === NONSTICKY ? [property, NONSTICKY] : [property];

/** Reports each assignment that competes with an earlier one for the same component. */
export function reportRivals(run: Session, body: readonly SyntaxNode[]) {
  let seen: Set<string> | undefined;
  run.each(body, (node) => {
    if (node.kind !== "assignment") return;
    const target = node.target ? `${node.target}->` : "",
      place = node.default ? "default " : target;
    for (const name of namesOf(node)) {
      const group = groups.get(name);
      if (!group) continue;
      const rival = seen && group.find((other) => other !== name && seen?.has(place + other));
      if (rival) {
        const message = `One component body cannot assign both '${name}' and '${rival}'.`;
        run.report("property.exclusive", message, node.range);
      }
      (seen ??= new Set()).add(place + name);
    }
  });
}
/** One name that an assignment gives a value. */
interface Setting {
  readonly name: string;
  readonly write: Write;
}
const settingsOf = (writes: readonly Write[]) =>
  writes.flatMap((write) => namesOf(write.node).map((name): Setting => ({ name, write })));
/** A `false` for one of these says the other one. */
const opposites = new Map([
  ["sync", "async"],
  ["async", "sync"],
  ["bigendian", "littleendian"],
  ["littleendian", "bigendian"],
  ["msb0", "lsb0"],
  ["lsb0", "msb0"],
]);
/** What an assignment does. Two assignments in one group can do the same. */
function effectOf({ name, write }: Setting, isInterrupt: boolean) {
  const { value } = write.value;
  if (value.kind === "enum") return value.memberName;
  if (name === NONSTICKY) return "";
  // An interrupt has `stickybit` unless the source says otherwise.
  if (!enabled(value))
    return name === "sticky" && isInterrupt ? "stickybit" : (opposites.get(name) ?? "");
  const [known = name] = synonymsOf(name);
  if (value.kind === "boolean") return known;
  // The width of a number is no part of its meaning.
  return `${known}=${value.kind === "integer" ? value.value : stringify(value)}`;
}
function lastOf(settings: readonly Setting[], group: readonly string[] = []) {
  let last: Setting | undefined;
  for (const setting of settings) if (group.includes(setting.name)) last = setting;
  return last;
}
function effectIn(settings: readonly Setting[], group: readonly string[]) {
  const last = lastOf(settings, group),
    interrupt = lastOf(settings, groups.get("intr"));
  const isInterrupt = interrupt?.name === "intr" && enabled(interrupt.write.value.value);
  return last && effectOf(last, isInterrupt);
}
/**
 * `systemrdl-compiler` first merges the defaults of all bodies. A property keeps the place of its
 * outermost default there, and takes the value of the nearest one.
 */
function mergeDefaults(settings: readonly Setting[]) {
  if (settings.length < 2) return settings;
  const merged = new Map<string, Setting>();
  for (const setting of settings) {
    const name = setting.name === NONSTICKY ? "stickybit" : setting.name;
    if (setting.write.value.origin !== "default") merged.delete(name);
    merged.set(name, setting);
  }
  return [...merged.values()];
}
/** Lets the nearest assignment of each exclusive group win. Gives each one that wins only here. */
function* settle(d: Draft) {
  if (!d.writes) return;
  const settings = settingsOf(d.writes),
    merged = mergeDefaults(settings);
  for (const group of new Set(settings.map(({ name }) => groups.get(name) ?? none))) {
    const winner = lastOf(settings, group),
      other = lastOf(merged, group);
    if (!winner || !other) continue;
    for (const name of group) if (name !== winner.name) clearProperty(d, name);
    const opposite = enabled(winner.write.value.value) ? undefined : opposites.get(winner.name);
    if (opposite) setProperty(d, opposite, derivedTrue);
    if (group.includes(NONSTICKY)) {
      d.nonsticky = winner.name === NONSTICKY;
      const sticks = other.name !== NONSTICKY && enabled(other.write.value.value);
      d.otherStickiness = sticks ? other.name : undefined;
    }
    if (effectIn(settings, group) !== effectIn(merged, group)) yield { winner, other };
  }
}
/** Gives one warning for each default that decides, with the number of instances after the first. */
export function settleRivals(run: Session) {
  const causes = new Map<Assignment, { readonly message: string; later: number }>();
  for (const d of run.paths.values())
    for (const { winner, other } of settle(d)) {
      const cause = causes.get(winner.write.node);
      if (!d.present) continue;
      if (cause) cause.later++;
      else {
        const message =
          `The nearest default of '${d.name}' sets '${winner.name}', but systemrdl-compiler uses ` +
          `the default of '${other.name}'.`;
        causes.set(winner.write.node, { message, later: 0 });
      }
    }
  if (causes.size) run.crosses = true;
  for (const [node, { message, later }] of causes) {
    const more = ` ${later} later instance${later > 1 ? "s differ" : " differs"} with it.`;
    run.warn("property.tool-dependent", later ? message + more : message, node);
  }
}
