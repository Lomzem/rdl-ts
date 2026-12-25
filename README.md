# @lomzem/rdl

Parse, analyze, edit, and export SystemRDL 2.0 in browsers or Node.js 22 and later. The API is synchronous. Your application supplies source strings and saves the resulting files.

```sh
npm install @lomzem/rdl
```

## Compile and query a register map

```ts
import { compile, toCHeader, toJson, toMarkdown } from "@lomzem/rdl";

const text = "addrmap top { reg { field {} enable; } control[2] @ 0x20 += 8; };";
const analysis = compile(text);
if (analysis.status === "valid") {
  const { map } = analysis;
  console.log(map.find("top.control[1]"), map.at(0x28n));
  for (const field of map.fields()) console.log(field.path, field.lsb, field.msb);
  console.log(JSON.stringify(toJson(map)));
  const header = toCHeader(map);
  const markdown = toMarkdown(map);
  if (header.ok && markdown.ok) console.log(header.value, markdown.value);
} else {
  console.error(analysis.diagnostics);
}
```

A partial analysis has a map and coverage gaps. A failed analysis has no map. JSON includes the map's `complete` flag and stores integers of type `bigint` as strings. C and Markdown exports require a complete map.

`RegisterMap.walk()`, `registers()`, and `fields()` iterate over declarations without expanding arrays. Use `find(path)` for an indexed element and `at(address)` for all address hits. Use `parentOf(instance)` and `effectiveProperty(instance, name)` to inspect an instance.

## Preview and apply an edit

```ts
import { open, prepare, apply, literal } from "@lomzem/rdl";

const opened = open({
  files: [{ id: "main", text: "addrmap top { reg { field {} enable; } control; };" }],
  configurations: [{ id: "device", roots: ["main"] }],
});
if (opened.ok) {
  const project = opened.value;
  const target = project.documents[0]?.nodes[0];
  if (target?.kind === "component") {
    const preview = prepare(project, [
      { kind: "setProperty", target, property: "desc", expression: literal("Control block") },
    ]);
    if (preview.ok) {
      const candidate = preview.value;
      console.log(candidate.edits, candidate.layoutChanges, candidate.diagnostics);
      if (candidate.analyses.device?.status === "valid") {
        const saved = apply(project, candidate);
        if (saved.ok) console.log(saved.value.serialize());
      }
    } else {
      console.error(preview.error);
    }
  }
}
```

For a single source string, use `openSource(text)` and `project.analyze("default")`. For multiple files, give each configuration its ordered roots and include bindings. Use syntax nodes from `project.documents` for source edits. For dynamic overrides, pass an instance from the project's analysis map to `setInstanceProperty`.

By default, `prepare` analyzes every configuration. To select a subset, pass `{ mode: "configured", configurations: ["device"] }`. Run any application checks on `candidate.analyses` before calling `apply`. Checked application requires every selected analysis to be valid. Use `apply(project, candidate, "draft")` to accept incomplete or invalid results or a preview prepared with `{ mode: "sourceOnly" }`.

Edits apply as a group to the original project. A stale candidate, a read-only change, or overlapping replacements fail. Unchanged text retains its comments and line endings. The application owns file storage and must detect external changes.

## Limits

The library does not execute Perl or evaluate constraints. It reports gaps for unsupported constructs such as indexed array overrides and runtime-dependent references. Use named arguments for instance parameters. Structured edits require reliable physical source ranges. Resource limits bound expansion, syntax depth, expression work, and elaboration. `repeatedCharacters` separately bounds the text that macros and files included more than once add to `expandedCharacters`. It also sets the work limit of the preprocessor, which stops small sources that take a long time to expand. `repeatedInstances` bounds the instances that types multiply a small source into. The parser stops after 1,000 syntax errors and reports a `resource.syntax-errors` error. An analysis reports at most 10,000 address overlaps. If more pairs overlap, it reports a `resource.overlaps` gap.

## Development

```sh
bun install --frozen-lockfile
bun run check
bun run format
bun run test:lint
bun run test:node
bunx playwright install chromium
bun run test:browser
bun run bench --check
```

For the optional compiler comparison, install `systemrdl-compiler==1.32.2` and run `bun run test:reference`. To compare the files of a directory instead, run `bun run test:corpus <directory>`. It lists each design that is not complete here or has another map. Set `RDL_REFERENCE_PYTHON` to select the interpreter. See [third-party notices](THIRD_PARTY_NOTICES.md).
