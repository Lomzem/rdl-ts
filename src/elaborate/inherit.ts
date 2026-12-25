import { builtin, flag, pathTo, type Session } from "./session.js";
import { derivedTrue, setProperty } from "./assignments.js";
import { NONSTICKY } from "./rivals.js";
import type { Draft } from "./types.js";

type Signals = Map<Draft | undefined, Draft>;
function resetSignal(d: Draft, signals: Signals) {
  for (let s = d.scope.parent; s; s = s.parent) {
    const found = signals.get(s.owner);
    if (found) return found;
  }
  for (let p = d.parent; p; p = p.parent) {
    const found = signals.get(p);
    if (found) return found;
  }
  return signals.get(undefined);
}
function collect(run: Session, marker: string) {
  const signals: Signals = new Map();
  for (const d of run.paths.values()) {
    if (d.kind !== "signal" || !flag(d, marker) || !d.present) continue;
    if (signals.has(d.parent))
      run.report("signal.reset-duplicate", `Duplicate ${marker} in one body.`, d.syntax.range);
    signals.set(d.parent, d);
  }
  return signals;
}
export function inherit(run: Session) {
  for (const d of run.paths.values())
    d.present = flag(d, "ispresent") && d.parent?.present !== false;
  const signals = collect(run, "field_reset");
  collect(run, "cpuif_reset");
  for (const d of run.paths.values()) {
    if (d.kind === "signal" && !flag(d, "async") && !flag(d, "sync"))
      setProperty(d, "sync", derivedTrue);
    if (d.kind !== "field") continue;
    const memory = d.parent?.parent,
      sw = memory?.properties.sw;
    if (memory?.kind === "mem" && sw?.state === "known" && builtin(d, "sw"))
      setProperty(d, "sw", { ...sw, origin: "default" });
    const reset = signals.size ? resetSignal(d, signals) : undefined;
    if (reset && d.properties.resetsignal?.state === "unset")
      setProperty(d, "resetsignal", {
        state: "known",
        origin: "default",
        value: { kind: "reference", path: pathTo(run, reset.parent, reset.name) },
      });
    if (flag(d, "intr")) {
      d.interruptType ??= "level";
      const byDefault = d.setters?.get(NONSTICKY)?.origin === "default";
      if (d.nonsticky && byDefault && (flag(d, "sticky") || flag(d, "stickybit")))
        run.report(
          "interrupt.sticky",
          "nonsticky conflicts with sticky or stickybit.",
          d.syntax.range,
        );
      if (!d.nonsticky && !flag(d, "sticky") && builtin(d, "stickybit"))
        setProperty(d, "stickybit", derivedTrue);
    } else {
      d.interruptType = undefined;
      d.nonsticky = false;
    }
  }
}
