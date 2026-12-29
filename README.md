# @lomzem/rdl

Parse, analyze, edit, and export SystemRDL 2.0 in browsers or Node.js 22 and later. The API is synchronous. Your application supplies source strings and saves the resulting files.

```sh
npm install https://github.com/Lomzem/rdl-ts/releases/download/v0.1.0/lomzem-rdl-0.1.0.tgz
```

`bun add` accepts the same URL. The package is not in the npm registry.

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

Addresses, sizes, dimensions, and integer property values are of type `bigint`. Widths and bit positions are of type `number`.

`explicitAddress` of an instance tells whether the source gives its address with `@`, and `explicitStride` whether it gives the stride with `+=`. If not, the layout rules do. `alignment` is the value of its `%=`. All three have the result of macros and parameters. The property `alignment` of an address map or a register file is another thing, because it applies to the instances in that container.

`defaultRegWidth` of an address map, a register file or a memory is the width of a new register at the end of its body, if the register has no `regwidth` of its own. It is `undefined` if the default there has no usable value.

`map.enumsFor(field)` lists the enums that `encode` can name, innermost body first. Use `map.enumsFor(field, "reset")` for a reset. The list uses the scope of the effective assignment. A dynamic override takes precedence over an instance initializer, which takes precedence over a reset in the field body. If the property has only a default or no assignment, the list uses the end of the field body.

`definition` has the name and the members, `source` is the declaration in the source, and `nameRange` is the name in it:

```ts
import { compile } from "@lomzem/rdl";

const text = `enum Mode { off = 0; on = 1; };
  addrmap top { enum State { idle = 0; }; reg { field {} mode; } control; };`;
const analysis = compile(text);
if (analysis.status === "valid")
  for (const field of analysis.map.fields())
    for (const { definition, source } of analysis.map.enumsFor(field) ?? [])
      console.log(definition.name, source.range.start); // State 48, then Mode 0
```

`map.resetMember(field)` identifies the enum member that supplies the reset, including a default. For `Mode::off` it gives `type` of `Mode`, `name` of `off`, and `definition` at the name of the enum declaration. It ignores parentheses around the reference or cast. It recognizes one `bit`, `longint`, or `longint unsigned` cast if the cast preserves the value. It gives `undefined` for other expressions, including arithmetic and nested casts. The number is `field.reset`.

The map answers both queries without another elaboration. The first read of `analysis.references` still requires one.

`analysis.enums` lists every enum of the source with its `name`, `nameRange` and `source`, also in types without an instance and in a failed analysis. It takes much less time than `references`, so use it to find out whether a source has enums at all. The `nameRange` of an enum is the `definition` of each reference to it. Text that the preprocessor leaves out does not count.

The `range` of a diagnostic gives offsets in the text. After `open` or `openSource`, `project.locate(range)` gives a `Result` with the line and the column, which both start at 0. If the parser needs one symbol, the diagnostic has it as `expected`. If a syntax error can be the reason for another error, that error has the range of the syntax error as `cause`.

`RegisterMap.walk()`, `registers()`, and `fields()` iterate over declarations without expanding arrays. Use `find(path)` for an indexed element and `at(address)` for all address hits. Use `parentOf(instance)` and `effectiveProperty(instance, name)` to inspect an instance. `source(instance)`, `definition(instance)`, and `propertySource(instance, name)` give its places in the source. A map returns `undefined` for an instance of another map.

`structuredClone` can copy `map.roots`, for example to send them from a Worker, and `createMap({ complete, roots })` makes a map of the copy. The copy has no places in the source, so `source`, `definition`, `propertySource`, `resetMember` and `enumsFor` give `undefined` for it. Ask the original map for them.

A warning with a code that ends in `.tool-dependent` shows where another tool can give another result. For example, the name of an anonymous component, which is a type in SystemRDL 2.0 (5.1.1), counts only if no type has that name of its own. The codes are:

- `address.tool-dependent`: an address or a size, or a design that `systemrdl-compiler` refuses because of one. There is one exception without a warning: the size of a component that ends with an array whose stride is larger than its element, if no address changes with it.
- `alias.tool-dependent`: an alias that `systemrdl-compiler` refuses.
- `field.tool-dependent`: the bits of a field.
- `property.tool-dependent`: the value of a property, or a property that `systemrdl-compiler` refuses where it stands.
- `type.tool-dependent`: a type name that an anonymous component also has.

If such a warning is about the place of an instance, its `toolDifference` gives the path of the first instance that `systemrdl-compiler` puts at another place, and both values. `toolPlaces` of the analysis lists every instance with another place. Addresses in both are of type `bigint`, which `JSON.stringify` refuses, but `postMessage` accepts.

## Analyze a text again after each change

```ts
import { openSource } from "@lomzem/rdl";

const text = "addrmap top { reg { field {} enable; } control; reg { field {} busy; } status; };";
const first = openSource(text);
if (first.ok) {
  const before = first.value.analyze("default");
  const next = openSource(text.replace("enable", "start"), { previous: first.value });
  const after = next.ok && next.value.analyze("default");
  if (before.ok && after && after.ok) console.log(before.value.status, after.value.status);
}
```

Give the last project to `openSource` or `open` as the option `previous`. The analysis is equal to one without `previous`. If only the body of the top address map changed, the analysis elaborates only the statements that the change can affect. An instance that did not change is the same object in both maps. A change outside the body of the top, or one that affects many statements, such as a change to a default, takes as long as a new analysis.

In a Worker, keep the last project between two messages, and analyze it before you open the next one. Only its finished analyses can be reused:

```js
let project;
onmessage = ({ data: text }) => {
  const opened = openSource(text, { previous: project });
  if (!opened.ok) return;
  project = opened.value;
  const analysis = project.analyze("default");
  if (analysis.ok) postMessage({ diagnostics: analysis.value.diagnostics });
};
```

A map has functions, so a message cannot contain it. Keep it in the Worker and send the results of its queries.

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

The commands are:

- `insertComponent` and `insertInstance` add a statement `before` or `after` another one, or at the end of the `parent` or the file.
- `delete`, `duplicate`, and `rename` change a declaration or an instance. A new name that is a reserved word needs its escape, such as `\rw`.
- `replaceExpression` changes a value, a dimension, a parameter, an argument, or a `slot` of an instance: `reset`, `address`, `stride`, or `alignment`. If the instance does not have the slot, the command adds it. `removeExpression` removes it.
- `setBitRange` sets the bits of a field.
- `setProperty` and `removeProperty` change an assignment in the body of a component. `setInstanceProperty` and `removeInstanceProperty` change the dynamic assignment to one instance.
- `declareProperty` and `editPropertyDeclaration` change the declaration of a user-defined property.
- `createDocument` adds a file.

There is no command for a move. To move a statement, use `delete` and an insertion in the same group. `layoutChanges` then gives a removal and an addition.

`candidate.layoutChanges` lists each instance that gets another address or size, also one that only moves because the statement before it is new or gone. If a refusal has a place in the source, `ranges` of the error gives it, for example the names that a `rename` cannot decide. With `partial: true`, `rename` leaves these names as they are and gives a warning for each one.

By default, `prepare` analyzes every configuration. To select a subset, pass `{ mode: "configured", configurations: ["device"] }`. Run any application checks on `candidate.analyses` before calling `apply`. Checked application requires every selected analysis to be valid. Use `apply(project, candidate, "draft")` to accept incomplete or invalid results or a preview prepared with `{ mode: "sourceOnly" }`.

Edits apply as a group to the original project. A stale candidate, a read-only change, or overlapping replacements fail. Unchanged text retains its comments and line endings. The application owns file storage and must detect external changes.

## Compare two versions

```ts
import { compareMaps, compile } from "@lomzem/rdl";

const design = (registers: string) => compile(`addrmap top { ${registers} };`);
const control = "reg { field {} enable; } control;";
const count = (reset: number) => `reg { field {} value[8] = ${reset}; } count;`;
const before = design(control + count(0));
const after = design(control + "reg { field {} busy; } status;" + count(1));
if (before.status !== "failed" && after.status !== "failed") {
  const { unlisted, changes, counts } = compareMaps(before.map, after.map);
  console.log(unlisted, counts.additive, counts.breaking);
  for (const change of changes) console.log(change.status, change.impact, change);
}
```

`compareMaps` lists each register, register file, memory, address map, and signal that changed. A property with two names, such as `saturate` and `incrsaturate`, or `rclr` and `onread=rclr`, is one property. An array is one item. A register includes the changes of its fields. Each change has both instances, the values before and after, and an `impact`. In ascending order, the impacts are `documentation`, `additive`, `renamed`, `behavior`, `unknown`, and `breaking`. The impact of an item is the highest one of its differences and its fields. `counts` has the number of items for each impact.

Bits that only a reserved field covers count as free. A field is reserved if its whole name is `rsvd`, `reserved`, `unused`, `undefined`, or `unimplemented`, or one of these with bit numbers, such as `_reserved_31_8`. Case and an underscore at the start have no effect. A change of the reserved field itself is `documentation`.

Two instances with the same path are a pair. Without a path match, the comparison pairs two instances only if their content is equal and no other candidate exists. Their text, such as `desc`, can differ if they are at the same place. If both maps are complete and each has one top address map, these two are a pair even if their names differ. A signal has no place, so two signals need the same parent and the same text. Each pair without a path match has `inferred: true`. A reference that follows such a pair, for example in `next` or `swwe`, is listed with both paths as `renamed`. It is not listed if only a container that holds both ends has another path. If the target has no counterpart, the reference has the class of its property. Two or more items that only moved, next to each other and by the same distance, are one `shifted` change with all pairs in `members`.

If a map is incomplete, an item that it lacks can still exist. The comparison then reports `undetermined` instead of `removed` or `added`, infers no pairs, and sets `unlisted` to `"unknown"`. A reference that moves from one such item to another is `unknown`. In all other cases, an item that is not in `changes` did not change.

## Show register changes in `git diff`

The package has a command for Node.js and Bun. Install the tarball of a [release](https://github.com/Lomzem/rdl-ts/releases), and set up each repository once:

```sh
npm install -g <tarball URL>   # or: bun add -g <tarball URL>
cd <repository>
rdl-diff setup
```

`git diff` then shows the changed registers of each `.rdl` file in front of its text diff:

```text
registers in dma.rdl
! ~ dma.ctrl             mode: sw rw → r, bits [1:0] → [2:0]; +burst[7:4]
! ~ dma.status … count7  9 registers moved by +0x4
  ~ dma.version ≈        name id → version
  + dma.limit            at 0x8
12 components changed; 10 breaking; 1 renamed; 1 additive
```

`!` marks a breaking change, `+` an added, `-` a removed, and `~` a changed component. `≈` marks a pair that the comparison inferred. The most severe changes come first. The words in the last row are the impacts of [`compareMaps`](#compare-two-versions).

`setup` writes only to `.git/config` and `.git/info/attributes`, so it has no effect on other people. It refuses if a setting or an attribute rule can give `.rdl` files another driver, unless you add `--force`. It adds its lines at the end and changes no other line, so `rdl-diff setup --undo` restores both files byte for byte. If you edited the files after setup, `--undo` removes only the lines of setup. If you edited these lines, it removes nothing and says so. After an update of this package, run `rdl-diff setup` again.

`git apply` accepts the output of `git diff`, with or without `--binary`. If `rdl-diff` is not installed, `git diff` shows the text diff of git.

- `git log -p` and `git show` use the command only with `--ext-diff`. `git add -p` and `git format-patch` never use it.
- `git difftool` starts your tool as before. A program in the variable `GIT_EXTERNAL_DIFF` has priority over `rdl-diff`, but the setting `diff.external` has not. `GIT_EXTERNAL_DIFF_TRUST_EXIT_CODE` has no effect on `.rdl` files.
- Git does not tell a driver about options such as `-w`, `-U10`, `--word-diff`, or `--color`. For these, use `git diff --no-ext-diff`, which shows only the text diff. Git also ignores `--output` for a file with a driver.
- Git gives a driver only one file. If a file needs an include or a component from another file, does not compile, or takes more than 10 seconds, then you get the text diff and one line with the reason. `RDL_DIFF_TIMEOUT` sets another number of seconds, and `Infinity` means no limit.

Without git, `rdl-diff old.rdl new.rdl` compares two files. It also reads the includes next to each file. In front of the text diff, long rows and reports are cut. `--registers` shows only the registers, in full. Put `--` before a file name that starts with `-`. With `--exit-code`, the command exits with 3 for a breaking change, with 2 if it cannot compare the files, and with 0 for all else:

```sh
git show HEAD:dma.rdl | rdl-diff --registers --exit-code /dev/stdin dma.rdl
```

## Limits

The library does not execute Perl or evaluate constraints. It reports gaps for unsupported constructs such as indexed array overrides and runtime-dependent references. Use named arguments for instance parameters. Structured edits require reliable physical source ranges. Resource limits bound expansion, syntax depth, expression work, and elaboration. `repeatedCharacters` separately bounds the text that macros and files included more than once add to `expandedCharacters`. It also sets the work limit of the preprocessor, which stops small sources that take a long time to expand. `repeatedInstances` bounds the instances that types multiply a small source into. The parser stops after 1,000 syntax errors and reports a `resource.syntax-errors` error. An analysis reports at most 10,000 address overlaps. If more pairs overlap, it reports a `resource.overlaps` gap.

## Development

```sh
bun install --frozen-lockfile
bun run check
bun run format
bun run test:lint
bun run test:node
bun run test:install
bunx playwright install chromium
bun run test:browser
bun run bench --check
bun run bench:compare
```

For the optional compiler comparison, install `systemrdl-compiler==1.32.2` and run `bun run test:reference`. To compare the files of a directory instead, run `bun run test:corpus <directory>`. It lists each design that is not complete here or has another map. Set `RDL_REFERENCE_PYTHON` to select the interpreter. See [third-party notices](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)
