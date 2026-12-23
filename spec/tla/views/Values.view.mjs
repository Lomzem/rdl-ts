export const title = "Evaluate a SystemRDL expression";
const labels = {
  start: "Expression ready",
  done: "Evaluation returned",
};
const actions = {
  Unary: "evaluate one operand",
  Binary: "evaluate all right operand types",
  Literal: "read a sized literal",
  Cast: "convert an integer",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "done") {
    const v = s.vector;
    if (v.kind === "binary") return "All right operands checked";
    if (v.kind === "unary") return v.verdict === "type" ? "Type error" : "Unary result";
    if (v.kind === "cast") return "Integer converted";
    return {
      ok: "Literal accepted",
      resource: "Work limit reached",
      "literal-overflow": "Literal too large",
    }[v.verdict];
  }
  return labels[s.phase];
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
