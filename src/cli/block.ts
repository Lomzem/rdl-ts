/** Lines that setup adds at the end of a file, where they have priority over the lines before them. */
export interface Block {
  /** Other keys can follow in the section that this line starts. */
  readonly section?: string;
  readonly line: string;
}
const comment = '# Written by "rdl-diff setup"';
/** What else setup had to add. The comment tells it, so that undo can restore each byte. */
const notes = {
  nothing: "",
  lineBreak: ", with the line break before this",
  file: ", with this file",
};
type Note = keyof typeof notes;
const allNotes: readonly Note[] = ["nothing", "lineBreak", "file"];

function textOf({ section, line }: Block, note: Note) {
  return `${comment}${notes[note]}\n${section === undefined ? "" : `${section}\n`}${line}\n`;
}
/** The last one, because setup adds its lines at the end. */
function find(text: string, block: Block) {
  let last: { readonly note: Note; readonly start: number; readonly end: number } | undefined;
  for (const note of allNotes) {
    const own = textOf(block, note);
    const start = text.lastIndexOf(own);
    const isWhole = start === 0 || text[start - 1] === "\n";
    if (isWhole && start > (last?.start ?? -1)) last = { note, start, end: start + own.length };
  }
  return last;
}
export const hasBlock = (text: string | undefined, block: Block) =>
  text !== undefined && find(text, block) !== undefined;

/** The text is absent if the file does not exist. */
export function addBlock(text: string | undefined, block: Block): string {
  if (text === undefined) return textOf(block, "file");
  if (text === "" || text.endsWith("\n")) return text + textOf(block, "nothing");
  return `${text}\n${textOf(block, "lineBreak")}`;
}
/** True if the text continues a section with a key of the user. */
const continuesSection = (text: string) => /^(?:\s*(?:[#;].*)?\n)*\s*[^\s#;[]/u.test(text);

/** Removes the lines of setup and keeps each other byte. The result is absent if the file is ours. */
export function removeBlock(text: string, block: Block): string | undefined {
  const found = find(text, block);
  if (!found) return text;
  const { note, start, end } = found;
  const rest = text.slice(end);
  if (note === "file" && text.length === end - start) return undefined;
  const isLast = note === "lineBreak" && rest === "";
  const before = text.slice(0, isLast ? start - 1 : start);
  const isShared = block.section !== undefined && continuesSection(rest);
  return `${before}${isShared ? `${block.section}\n` : ""}${rest}`;
}
