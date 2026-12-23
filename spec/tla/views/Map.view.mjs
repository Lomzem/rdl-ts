export const title = "Look up a register array and its alias";
const labels = {
  start: "Analysis ready",
  indexed: "Register paths indexed",
  done: "Query answered",
};
const actions = {
  CreateMap: "index the register array and mirror",
  Find: "look up an element and its parent",
  At: "search for registers at a byte address",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "done") {
    if (s.vector.kind === "find") return "Element and parent found";
    return s.vector.a0 || s.vector.a1 ? "Register and alias found" : "No register at this byte";
  }
  return labels[s.phase];
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
