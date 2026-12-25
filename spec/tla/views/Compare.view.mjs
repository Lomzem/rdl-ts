export const title = "Pair the registers of two maps";
const labels = {
  start: "Two maps ready",
  path: "No register has a pair",
  rest: "Equal paths are pairs",
};
const actions = {
  Choose: "take an old and a new map",
  MatchPath: "pair registers with the same path",
  MatchPlace: "pair the only equal registers at an address",
  MatchContent: "pair the only registers with equal content",
  Finish: "find no other pair",
  Done: "keep the result",
};
export function state({ s }) {
  if (s.phase === "rest" && s.inferred.length) return "Equal registers are pairs";
  if (s.phase !== "done") return labels[s.phase];
  const { whole, complete, old } = s.vector;
  if (!whole || !complete) return "A register can be missing";
  if ([old.a, old.b].some((text) => text.endsWith("inferred"))) return "Some pairs are inferred";
  return "All pairs come from paths";
}
export const step = (action) => actions[action];
export const group = ({ s }) => (s.phase === "done" ? "result" : "working");
export const colors = { working: "blue", result: "teal" };
