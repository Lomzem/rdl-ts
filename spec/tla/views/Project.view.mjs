export const title = "Analyze immutable project revisions";
const labels = {
  start: "Input files ready",
  open: "Project snapshot",
  done: "Last result recorded",
};
const actions = {
  Open: "capture the original files",
  Analyze: "analyze the current revision",
  Unknown: "request an unknown configuration",
  OpenWithCache: "open a revision with the previous parse cache",
  Finish: "record the last result",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "open" && s.last === 2) return "Unknown configuration";
  if (s.phase === "open" && s.cache !== -1) return "Analysis cached";
  return labels[s.phase];
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
