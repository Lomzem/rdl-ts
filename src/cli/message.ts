import { printable } from "./layout.js";

/** One line. A message can contain a name from the repository. */
export function complain(message: string) {
  process.stderr.write(`rdl-diff: ${printable(message)}\n`);
}
const longest = 60;
/** Keeps the rest of a message visible after a long text of the user. */
export const excerpt = (text: string) =>
  text.length > longest ? `${text.slice(0, longest - 1)}…` : text;
