import { readFileSync, statSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { compareMaps } from "../compare/index.js";
import { adoptMap } from "../map/index.js";
import { DEFAULT_LIMITS, err, ok } from "../source/index.js";
import { loadMap } from "./load.js";
import type { Outcome, Request } from "./protocol.js";
import { reportOf } from "./report.js";

const none = adoptMap({ complete: true, roots: [] });
function sideMap(label: string, path: string | undefined, text: string, request: Request) {
  if (path === undefined) return ok(none);
  const map = loadMap(path, text, request.includes);
  return map.ok ? map : err(`${label} file, ${map.error}`);
}
function outcomeOf(request: Request): Outcome {
  const paths = [request.before, request.after];
  const limit = DEFAULT_LIMITS.expandedCharacters;
  if (paths.some((path) => path !== undefined && statSync(path).size > limit))
    return { kind: "skipped", reason: `a file has more than ${limit / 1_000_000} MB` };
  const [before = "", after = ""] = paths.map((path) =>
    path === undefined ? "" : readFileSync(path, "utf8"),
  );
  const isWhole = !request.includes || !/`include\b/u.test(after);
  if (before === after && isWhole) return { kind: "identical" };
  const old = sideMap("old", request.before, before, request);
  if (!old.ok) return { kind: "skipped", reason: old.error };
  const next = sideMap("new", request.after, after, request);
  if (!next.ok) return { kind: "skipped", reason: next.error };
  const comparison = compareMaps(old.value, next.value);
  const breaking = comparison.counts.breaking > 0;
  return { kind: "compared", report: reportOf(comparison, request), breaking };
}
const isRequest = (value: unknown): value is Request =>
  typeof value === "object" && value !== null && "includes" in value && "width" in value;
const request: unknown = workerData;
if (isRequest(request)) parentPort?.postMessage(outcomeOf(request));
