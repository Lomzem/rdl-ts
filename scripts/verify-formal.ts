import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const dir = "spec/tla";
const specs = [
  "Source",
  "Preprocess",
  "Syntax",
  "Values",
  "Map",
  "Elaborate",
  "Layout",
  "Project",
  "Edit",
  "Export",
];
const java =
  process.env.JAVA ??
  join(homedir(), ".local/share/mise/installs/java/temurin-25.0.5.1+2.0.LTS/bin/java");
const jar = resolve(
  process.env.TLA2TOOLS ?? join(homedir(), ".cache/tla2tools/tla2tools-v1.8.0.jar"),
);
const sha256 = "b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7";
assert.equal(
  createHash("sha256").update(readFileSync(jar)).digest("hex"),
  sha256,
  "Expected tla2tools v1.8.0",
);
const update = process.argv.includes("--update-vectors");
const tmp = resolve(process.env.TMPDIR ?? join(homedir(), ".cache/rdl-ts-tmp"));
mkdirSync(tmp, { recursive: true });
const workspace = mkdtempSync(join(tmp, "tlc-meta-"));
process.on("exit", () => rmSync(workspace, { recursive: true, force: true }));

function run(spec: string, invariant?: string) {
  const config = invariant ? "mutants/" + spec + "_" + invariant : spec;
  const args = invariant ? [] : ["-coverage", "1", "-dump", join(workspace, spec)];
  const proc = spawnSync(
    java,
    [
      "-Djava.io.tmpdir=" + tmp,
      "-XX:+UseParallelGC",
      "-XX:TieredStopAtLevel=1",
      "-Xmx256m",
      "-cp",
      jar,
      "tlc2.TLC",
      "-workers",
      "1",
      "-fp",
      "0",
      "-noGenerateSpecTE",
      "-metadir",
      join(workspace, "states"),
      "-config",
      config + ".cfg",
      ...args,
      spec,
    ],
    { cwd: dir, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 30000 },
  );
  if (proc.error) throw proc.error;
  const log = proc.stdout + proc.stderr;
  const failure = config + "\n" + log.slice(-4000);
  if (invariant) {
    assert.equal(proc.status, 12, failure);
    assert.deepEqual(
      log.match(/^Error: .+$/gm),
      [
        "Error: Invariant " + invariant + " is violated.",
        "Error: The behavior up to this point is:",
      ],
      failure,
    );
  } else {
    assert.equal(proc.status, 0, failure);
    assert(
      log.includes("Model checking completed. No error has been found.") && !log.includes("Error:"),
      failure,
    );
  }
  return log;
}

function coverage(spec: string, log: string) {
  const source = readFileSync(join(dir, spec + ".tla"), "utf8");
  const next = /^Next == (.+)$/m.exec(source)?.[1];
  assert(next, spec + " needs named Next actions");
  const actions = next.split(" \\/ ");
  assert(actions.includes("Done") && actions.length > 1);
  for (const action of actions) {
    const counts = [
      ...log.matchAll(new RegExp("^<" + action + " line [^>]+>: \\d+:(\\d+)$", "gm")),
    ];
    assert(counts.length && counts.every((m) => Number(m[1]) > 0), spec + " never fired " + action);
  }
  const states = Number(/(\d+) distinct states found/.exec(log)?.[1]);
  assert(states > 0 && states <= 500, spec + " state count " + states);
  return states;
}

// TLC's plain state dump represents records as [field |-> value]. Only terminal
// vectors cross this boundary. They contain records, strings, booleans and integers.
function record(input: string) {
  const json = input.replace(
    /"(?:[^"\\]|\\.)*"|(\w+)\s*\|->|\[|\]|\bTRUE\b|\bFALSE\b/gu,
    (token: string, key?: string) => {
      if (key) return JSON.stringify(key) + ":";
      if (token.startsWith('"')) return token;
      if (token === "[") return "{";
      if (token === "]") return "}";
      return token.toLowerCase();
    },
  );
  const data: unknown = JSON.parse(json);
  assert(data && typeof data === "object" && !Array.isArray(data));
  return JSON.stringify(data, (_key: string, value: unknown) => {
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b, "en")));
  });
}

function vectors(spec: string, states: number) {
  const dump = readFileSync(join(workspace, spec + ".dump"), "utf8")
    .split(/^State \d+:\s*/gm)
    .slice(1);
  assert.equal(dump.length, states);
  const rows: string[] = [];
  for (const state of dump) {
    if (!/phase\s*\|->\s*"done"/u.test(state)) continue;
    const vector = /vector\s*\|->\s*(\[[\s\S]*\])\s*\]\s*$/u.exec(state)?.[1];
    assert(vector, state);
    rows.push(record(vector));
  }
  assert(rows.length > 0);
  assert.equal(new Set(rows).size, rows.length);
  const file = join(dir, "vectors", spec + ".json");
  const formatted = spawnSync("oxfmt", ["--stdin-filepath", file], {
    input: "[" + rows.sort().join(",") + "]",
    encoding: "utf8",
  });
  assert.equal(formatted.status, 0, formatted.stderr);
  if (update) writeFileSync(file, formatted.stdout);
  else
    assert(
      readFileSync(file, "utf8") === formatted.stdout,
      file + " differs from TLC. Review before using --update-vectors.",
    );
  return rows.length;
}

const mutants = new Set(readdirSync(join(dir, "mutants")).filter((f) => f.endsWith(".cfg")));
function verify(spec: string) {
  const start = performance.now();
  const cfg = readFileSync(join(dir, spec + ".cfg"), "utf8");
  const rules = [...cfg.matchAll(/^INVARIANT (\w+)$/gm)].map((m) => m[1]);
  assert(rules.length > 0);
  const log = run(spec);
  const states = coverage(spec, log);
  for (const rule of rules) {
    assert(
      rule && mutants.delete(spec + "_" + rule + ".cfg"),
      "Missing mutant for " + spec + "." + rule,
    );
    const mutant = readFileSync(join(dir, "mutants", spec + "_" + rule + ".cfg"), "utf8");
    assert.equal(mutant, cfg.replace('Mutant = ""', 'Mutant = "' + rule + '"'));
    run(spec, rule);
  }
  const count = vectors(spec, states);
  return {
    spec,
    states,
    invariants: rules.length,
    caught: rules.length,
    vectors: count,
    ms: Math.round(performance.now() - start),
  };
}

assert.deepEqual(
  readdirSync(dir)
    .filter((f) => f.endsWith(".tla"))
    .sort(),
  specs.map((name) => name + ".tla").sort(),
);
console.table(specs.map(verify));
assert.deepEqual([...mutants], []);

const replay = spawnSync(process.execPath, ["test", "tests/formal/tla-replay.test.ts"], {
  stdio: "inherit",
});
assert.equal(replay.status, 0, "Facade replay failed");
