export interface Part {
  readonly text: string;
  readonly breaking: boolean;
}
export interface Row {
  readonly mark: "+" | "-" | "~";
  readonly breaking: boolean;
  readonly subject: string;
  /** The parts of one group belong together, such as all changes of one field. */
  readonly groups: readonly (readonly Part[])[];
}
const styles = { breaking: "1;31", "+": "32", "-": "31", "~": "33", title: "1", quiet: "2" };
export type Style = keyof typeof styles;
const escape = "\u001b";
export const paint = (style: Style, text: string) =>
  `${escape}[${styles[style]}m${text}${escape}[m`;
const styled = new RegExp(`${escape}\\[[\\d;]*m`, "gu");
export const plain = (text: string) => text.replaceAll(styled, "");
/** Text from a source must not control the terminal, or start a line that looks like a patch. */
export const printable = (text: string) =>
  text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return `\\u{${code.toString(16)}}`;
  });

const shownGroups = 8;
const gap = 2;
interface Layout {
  readonly width: number;
  readonly full: boolean;
}
function partsOf({ groups }: Row, full: boolean): readonly Part[] {
  const hidden = full ? [] : groups.slice(shownGroups);
  const alarms = hidden.filter((group) => group.some((part) => part.breaking)).length;
  const more = [
    {
      text: `… ${hidden.length} more field change${hidden.length === 1 ? "" : "s"}${alarms ? `, ${alarms} breaking` : ""}`,
      breaking: alarms > 0,
    },
  ];
  const shown = hidden.length ? [...groups.slice(0, shownGroups), more] : groups;
  return shown.flatMap((group, i) =>
    group.map(({ text, breaking }, k) => {
      const end = i < shown.length - 1 ? ";" : "";
      return { text: printable(text) + (k < group.length - 1 ? "," : end), breaking };
    }),
  );
}
function rowLines(row: Row, column: number, { width, full }: Layout): string[] {
  const { subject } = row;
  const mark = row.breaking ? paint("breaking", "!") : " ";
  const lines: string[] = [];
  const [path = ""] = subject.split(" ");
  const parent = subject.slice(0, path.lastIndexOf(".") + 1);
  const name = subject.slice(parent.length) + " ".repeat(Math.max(0, column - subject.length));
  let line = `${mark} ${paint(row.mark, row.mark)} ${paint("quiet", parent)}${name}`;
  let used = 4 + Math.max(subject.length, column);
  let space = gap;
  for (const { text, breaking } of partsOf(row, full)) {
    if (used + space + text.length > width && used > column + 4) {
      lines.push(line.trimEnd());
      line = " ".repeat(column + 4);
      used = column + 4;
      space = gap;
    }
    line += " ".repeat(space) + (breaking ? paint("breaking", text) : text);
    used += space + text.length;
    space = 1;
  }
  return [...lines, line.trimEnd()];
}
export function layOut(given: readonly Row[], layout: Layout): string[] {
  const rows = given.map((row) => ({ ...row, subject: printable(row.subject) }));
  const longest = rows.reduce((length, row) => Math.max(length, row.subject.length), 0);
  const column = Math.min(longest, Math.floor(layout.width * 0.4));
  return rows.flatMap((row) => rowLines(row, column, layout));
}
