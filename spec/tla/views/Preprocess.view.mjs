export const title = "Expand a source file";
const labels = {
  start: "Root file",
  include: "Following includes",
  first: "Inside the first branch",
  second: "Inside the alternative",
  last: "Inside the fallback",
  pop: "Back in the outer branch",
  emit: "Writing source segments",
  read: "Reading nested macro calls",
  repeat: "Repeating one line",
  done: "Expansion finished",
};
const actions = {
  Include: "open an include chain",
  Descend: "follow an include",
  Return: "finish or report the depth limit",
  Ifdef: "test the outer and inner macros",
  Elsif: "test the alternative",
  Else: "select the fallback if needed",
  Endif: "close the inner block",
  Close: "close the outer block",
  Process: "scan text with embedded Perl",
  Expand: "scan text with two macro calls",
  Call: "scan text with nested empty macros",
  ReadCall: "read a macro body and its result",
  ReadEnd: "finish or report the work limit",
  Skip: "scan includes of a skipped file",
  Undefined: "scan calls of an undefined macro",
  Repeat: "process the next line",
  RepeatEnd: "finish or report the work limit",
  AppendChunk: "append a segment within budget",
  Finish: "return text and diagnostics",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "done") {
    const v = s.vector;
    if (v.kind === "include")
      return v.rejected ? "Include limit reached" : "Included text returned";
    if (v.kind === "branch") return v.output ? "One branch emitted" : "Outer branch inactive";
    if (v.kind === "macro") return v.length === 7 ? "Macros expanded" : "Text limit reached";
    if (v.kind === "read") return v.complete ? "Nested macros read" : "Work limit reached";
    if (v.kind === "skip") return v.complete ? "Skipped files read" : "Work limit reached";
    if (v.kind === "error") return v.complete ? "Errors reported" : "Work limit reached";
    return "Embedded Perl reported";
  }
  return labels[s.phase];
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
