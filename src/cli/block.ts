/** Lines that setup adds at the end of a file, where they have priority over the lines before them. */
export interface Block {
  /** Other keys can follow in the section that this line starts. */
  readonly section?: string;
  readonly line: string;
  /** The first version of setup wrote no checksum. This is the one of its lines. */
  readonly unsigned: string;
}
/** What else setup had to add. The comment tells it, so that undo can restore each byte. */
const notes = {
  nothing: "",
  lineBreak: ", with the line break before this",
  file: ", with this file",
};
type Note = keyof typeof notes;
/** The start of a block of any version. The checksum tells if the user changed the lines after it. */
const marker =
  /^# Written by "rdl-diff setup"(?: \((?<checksum>[\da-f]{8})\))?(?<note>, with .+)?\n/gmu;

/** The hash FNV-1a. It is only for changes by accident or by a user. */
function checksumOf(text: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}
const sectionLine = ({ section }: Block) => (section === undefined ? "" : `${section}\n`);
function textOf(block: Block, note: Note) {
  const lines = `${sectionLine(block)}${block.line}\n`;
  return `# Written by "rdl-diff setup" (${checksumOf(lines)})${notes[note]}\n${lines}`;
}

interface Found {
  readonly note: string;
  readonly start: number;
  readonly end: number;
  readonly line: string;
}
/** The blocks as setup wrote them, and how many others the user changed since then. */
function findAll(text: string, block: Block) {
  const body = block.section === undefined ? /^.*\n/u : /^.*\n.*\n/u;
  const found: Found[] = [];
  let changed = 0;
  for (const { 0: comment, index: start, groups = {} } of text.matchAll(marker)) {
    const { checksum, note = "" } = groups;
    const [lines = ""] = body.exec(text.slice(start + comment.length)) ?? [];
    const end = start + comment.length + lines.length;
    if (checksumOf(lines) === (checksum ?? block.unsigned))
      found.push({ note, start, end, line: lines.split("\n").at(-2) ?? "" });
    else if (checksum !== undefined) changed += 1;
  }
  return { found, changed };
}
/** The line of the block that setup wrote last, maybe in another version. */
export const ownLine = (text: string | undefined, block: Block) =>
  text === undefined ? undefined : findAll(text, block).found.at(-1)?.line;
export const isChanged = (text: string | undefined, block: Block) =>
  text !== undefined && findAll(text, block).changed > 0;

/** The text is absent if the file does not exist. */
export function addBlock(text: string | undefined, block: Block): string {
  if (text === undefined) return textOf(block, "file");
  if (text === "" || text.endsWith("\n")) return text + textOf(block, "nothing");
  return `${text}\n${textOf(block, "lineBreak")}`;
}
/** True if the text continues a section with a key of the user. */
const continuesSection = (text: string) => /^(?:\s*(?:[#;].*)?\n)*\s*[^\s#;[]/u.test(text);

/**
 * Removes the lines that setup wrote last and keeps each other byte. The result is absent if the
 * file is ours.
 */
export function removeBlock(text: string, block: Block): string | undefined {
  const last = findAll(text, block).found.at(-1);
  if (!last) return text;
  const { note, start, end } = last;
  const rest = text.slice(end);
  if (note === notes.file && text.length === end - start) return undefined;
  const isLast = note === notes.lineBreak && rest === "";
  const before = text.slice(0, isLast ? start - 1 : start);
  const isShared = block.section !== undefined && continuesSection(rest);
  return `${before}${isShared ? sectionLine(block) : ""}${rest}`;
}
