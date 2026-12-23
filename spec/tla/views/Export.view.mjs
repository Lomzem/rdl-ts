export const title = "Write the register map";
const labels = {
  start: "Map ready",
  json: "JSON available",
  emit: "Writing register definitions",
  done: "Exports returned",
};
const actions = {
  ToJson: "serialize the map",
  Reject: "refuse an incomplete map",
  Header: "start the header and tables",
  Define: "assign unique names and write offsets",
  Markdown: "return the header and Markdown",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "done" && !s.vector.complete) return "Only JSON available";
  if (s.phase === "emit" && s.names[2]) return "Both register names assigned";
  if (s.phase === "emit" && s.names[1]) return "First register named";
  return labels[s.phase];
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
