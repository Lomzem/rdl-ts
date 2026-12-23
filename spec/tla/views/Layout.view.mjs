export const title = "Assign addresses and check register spans";
const labels = {
  start: "Components ready",
  sweep: "Checking addresses in order",
  done: "Layout checked",
};
const actions = {
  Container: "align a two element array",
  Position: "place a writable field",
  Memory: "check a virtual array",
  CheckAddresses: "sort registers by address",
  Sweep: "check active spans for aliases and complementary access",
  Report: "return overlapping pairs",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "sweep" && !s.queue[1]) return "All addresses compared";
  if (s.phase === "done") {
    const v = s.vector;
    if (v.kind === "align") return "Array placed";
    if (v.kind === "pairs") return v.ab || v.ac || v.bc ? "Overlap reported" : "No illegal overlap";
    return v.error ? "Boundary violation" : "Within bounds";
  }
  return labels[s.phase];
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
