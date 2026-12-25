import { chmodSync } from "node:fs";
import { build, type BuildOptions } from "esbuild";

/** Starts Bun if it is installed, because it needs less time. For JavaScript this is a comment. */
const launcher = `#!/usr/bin/env sh
":" //; if command -v bun >/dev/null 2>&1; then exec bun "$0" "$@"; else exec node "$0" "$@"; fi`;
const options: BuildOptions = {
  bundle: true,
  minify: true,
  platform: "node",
  target: "node22",
  format: "esm",
  logLevel: "error",
};
await Promise.all([
  build({
    ...options,
    entryPoints: ["src/cli/main.ts"],
    outfile: "dist/rdl-diff.js",
    banner: { js: launcher },
  }),
  build({ ...options, entryPoints: ["src/cli/worker.ts"], outfile: "dist/rdl-diff-worker.js" }),
]);
chmodSync("dist/rdl-diff.js", 0o755);
