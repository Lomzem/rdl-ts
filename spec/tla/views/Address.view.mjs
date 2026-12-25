export const title = "Assign an address to an array without one";
const labels = { start: "Components ready", open: "Component entered", done: "Array placed" };
const actions = {
  Open: "take the alignment from the map around it",
  Place: "align after the previous register",
  Done: "keep the address",
};
export const state = ({ s }) => labels[s.phase];
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
