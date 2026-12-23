import { build } from "esbuild";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const bundle = await build({
  entryPoints: ["scripts/browser-entry.ts"],
  bundle: true,
  minify: true,
  platform: "browser",
  format: "iife",
  globalName: "RDLSmoke",
  write: false,
  target: "es2022",
});
const output = bundle.outputFiles[0];
assert(output);
console.log("Minified smoke bundle " + output.contents.length + " bytes.");
const browser = await chromium.launch({ headless: true });
await browser
  .newPage()
  .then(async (page) => {
    await page.addScriptTag({ content: output.text });
    const result: unknown = await page.evaluate("RDLSmoke.run()");
    assert.deepEqual(result, { roots: 1, passed: true });
    console.log("Chromium browser analysis/edit/save passed.");
  })
  .finally(() => browser.close());
