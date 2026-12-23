export const title = "Parse assignments in an address map";
const labels = {
  start: "Source text",
  scan: "Checking parentheses",
  item: "Reading assignments",
  done: "Document returned",
};
const actions = {
  Scan: "read opening brace",
  Open: "count nested parentheses",
  Stop: "reject excessive nesting",
  Recognize: "accept the nesting depth",
  Recover: "skip the missing expression and consume its semicolon",
  Records: "record both assignments",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "done") {
    if (s.vector.blocked) return "Nesting limit reached";
    return s.vector.recovered ? "First assignment recovered" : "Both assignments complete";
  }
  return labels[s.phase];
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
