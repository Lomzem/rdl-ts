import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { removeFolders, Repository } from "./repository.js";

afterAll(removeFolders);
const slow = 60_000;
const design = (reset: number) =>
  `addrmap top {\n  reg {\n    field { reset=${reset}; } f[7:0];\n  } a;\n};\n`;
const contents = {
  lf: design(0),
  crlf: design(0).replaceAll("\n", "\r\n"),
  mixed: design(0).replace("\n", "\r\n"),
};
const rules = ["", "text=auto", "text", "text eol=crlf", "eol=lf", "-text"];
const files = ["staged", "unstaged", "both"].flatMap((edit) =>
  rules.flatMap((_, rule) =>
    Object.entries(contents).map(([ends, content]) => {
      return { name: `${ends}-${rule}-${edit}.rdl`, content, edit };
    }),
  ),
);
/** The driver without its program, because the line ends are a task of the shell part. */
test.each(["core.autocrlf=false", "core.autocrlf=true", "core.autocrlf=input", "core.eol=crlf"])(
  "line ends with %s are the same as without the driver",
  (setting) => {
    const repository = new Repository();
    repository.tool("setup");
    rmSync(join(repository.bin, "rdl-diff"));
    for (const { name, content } of files) repository.write(name, content);
    repository.commit();
    repository.write(".gitattributes", rules.map((rule, i) => `*-${i}-*.rdl ${rule}\n`).join(""));
    const change = (excluded: string, reset: number) => {
      for (const { name, content, edit } of files)
        if (edit !== excluded) repository.write(name, content.replace("reset=0", `reset=${reset}`));
    };
    change("unstaged", 1);
    repository.git("-c", setting, "-c", "core.safecrlf=false", "add", "-u");
    change("staged", 2);
    const diff = (...args: readonly string[]) => repository.git("-c", setting, "diff", ...args);
    expect(diff()).toContain("+    field { reset=2; } f[7:0];");
    for (const args of [[], ["HEAD"], ["--cached"]])
      expect(diff(...args)).toBe(diff("--no-ext-diff", ...args));
  },
  slow,
);
