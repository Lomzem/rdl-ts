import { openSource, apply, prepare, walkSyntax } from "../src/index.js";
export function run() {
  const original =
    "// browser\r\naddrmap top { reg { field { reset = 8'h00; sw = rw; hw = r; } enabled[7:0]; } control; };\n";
  const opened = openSource(original);
  if (!opened.ok) throw Error(opened.error.message);
  const p = opened.value;
  const reset = [...walkSyntax(p.documents[0]?.nodes ?? [])].find(
    (n) => n.kind === "assignment" && n.property === "reset",
  );
  if (!reset) throw Error("Missing browser reset target.");
  const candidate = prepare(p, [{ kind: "replaceExpression", target: reset, expression: "8'h01" }]);
  if (!candidate.ok) throw Error(candidate.error.message);
  const applied = apply(p, candidate.value);
  if (!applied.ok) throw Error(applied.error.message);
  const report = applied.value.analyze("default");
  if (!report.ok || report.value.status !== "valid") throw Error("Browser analysis failed.");
  const field = report.value.map.find("top.control.enabled");
  if (
    field?.kind !== "field" ||
    field.reset !== 1n ||
    p.serialize()[0]?.text !== original ||
    applied.value.serialize()[0]?.text !== original.replace("8'h00", "8'h01")
  )
    throw Error("Browser source preservation failed.");
  return { roots: report.value.map.roots.length, passed: true };
}
