import { builtin, flag, type Session } from "./session.js";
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
  const domains = new Set<Draft | undefined>(),
    signals: Signals = new Map();
  for (const d of run.paths.values()) {
    if (d.kind !== "signal" || !flag(d, marker) || !flag(d, "ispresent")) continue;
    let domain = d.parent;
    while (domain && domain.kind !== "addrmap") domain = domain.parent;
    if (domains.has(domain))
      run.report(
        "signal.reset-duplicate",
        "Duplicate " + marker + " in address map domain.",
        d.syntax.range,
      );
    domains.add(domain);
    signals.set(d.parent, d);
  }
  return signals;
}
export function inherit(run: Session) {
  const signals = collect(run, "field_reset");
  collect(run, "cpuif_reset");
  for (const d of run.paths.values()) {
    if (d.kind === "signal" && !flag(d, "async") && !flag(d, "sync"))
      d.properties.sync = {
        state: "known",
        origin: "derived",
        value: { kind: "boolean", value: true },
      };
    if (d.kind !== "field") continue;
    const memory = d.parent?.parent,
      sw = memory?.properties.sw;
    if (memory?.kind === "mem" && sw?.state === "known" && builtin(d, "sw"))
      d.properties.sw = { ...sw, origin: "default" };
    const reset = resetSignal(d, signals);
    if (reset && d.properties.resetsignal?.state === "unset")
      d.properties.resetsignal = {
        state: "known",
        origin: "default",
        value: { kind: "reference", path: reset.path.split(".").map((name) => ({ name })) },
      };
    if (flag(d, "intr")) {
      d.interruptType ??= "level";
      if (d.nonsticky && (flag(d, "sticky") || flag(d, "stickybit")))
        run.report(
          "interrupt.sticky",
          "nonsticky conflicts with sticky or stickybit.",
          d.syntax.range,
        );
      if (!d.nonsticky && !flag(d, "sticky") && builtin(d, "stickybit"))
        d.properties.stickybit = {
          state: "known",
          origin: "derived",
          value: { kind: "boolean", value: true },
        };
    } else if (d.interruptType || d.nonsticky)
      run.report("interrupt.modifier", "Interrupt modifiers require intr=true.", d.syntax.range);
  }
}
