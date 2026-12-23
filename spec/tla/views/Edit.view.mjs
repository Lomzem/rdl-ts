export const title = "Apply two edits from one snapshot";
const labels = {
  start: "Project open",
  ready: "Both candidates prepared",
  applied: "First edit accepted",
  rejected: "First edit refused",
  done: "Current files returned",
};
const actions = {
  Prepare: "prepare both replacements",
  ReadOnly: "refuse a locked file",
  Apply: "apply the first candidate",
  ApplyOther: "apply the other candidate to the current snapshot",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "done")
    return {
      "stale-candidate": "First edit preserved",
      "read-only": "Files unchanged",
      ok: "Second edit accepted",
    }[s.vector.error];
  return labels[s.phase];
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
