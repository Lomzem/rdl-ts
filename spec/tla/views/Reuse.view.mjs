export const title = "Reuse what an edit does not affect";
const labels = {
  start: "Text ready",
  open: "First text analyzed",
  edited: "First edit made",
  analyzed: "Second edit analyzed",
  done: "Values recorded",
};
const actions = {
  Open: "analyze the first text",
  FirstEdit: "edit one declaration, with or without an analysis",
  SecondEdit: "edit one declaration, from the last project or the first one",
  Finish: "record the values",
  Done: "keep the values",
};
export const state = ({ s }) => labels[s.phase];
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
