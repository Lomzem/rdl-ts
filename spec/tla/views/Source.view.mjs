export const title = "Find a character in the source";
const labels = {
  start: "Source text",
  search: "Line starts indexed",
  done: "Position and origin found",
};
const actions = {
  CreateLineIndex: "scan line endings",
  LocateOffset: "find the line and source segment",
  Done: "keep the result",
};
export const state = ({ s }) => labels[s.phase];
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
