export const title = "Resolve declarations and build the register map";
const labels = {
  start: "Declarations read",
  walk: "Checking references",
  bind: "Constant assignments bound",
  resolve: "Resolving defaults and reset signals",
  report: "Diagnostics collected",
  done: "Analysis returned",
};
const actions = {
  BindConstants: "bind constant assignments early",
  Bind: "apply defaults, other assignments and dynamic overrides",
  Register: "register a field and its defaults",
  Audit: "check the next dependency",
  Build: "stop at a leaf or a cycle",
  Inherit: "select the reset signal",
  Analyze: "check for a root and preprocessing gaps",
  Output: "classify the analysis",
  Done: "keep the result",
};
export const state = ({ s }) =>
  s.phase === "done"
    ? { valid: "Complete map", partial: "Incomplete map", failed: "No map" }[s.vector.status]
    : labels[s.phase];
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
