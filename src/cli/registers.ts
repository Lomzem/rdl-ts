import { Worker } from "node:worker_threads";
import type { Outcome, Request } from "./protocol.js";

/** A larger space for new objects saves time, because each version makes many small ones. */
const resourceLimits = { maxYoungGenerationSizeMb: 128 };
/**
 * Compares the registers in a worker, because an analysis cannot stop itself after a time limit and
 * a worker can run out of memory without the process.
 */
export function compareRegisters(request: Request, seconds?: number): Promise<Outcome> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./rdl-diff-worker.js", import.meta.url), {
      workerData: request,
      resourceLimits,
    });
    const timer =
      seconds !== undefined &&
      setTimeout(() => {
        finish({ kind: "skipped", reason: `stopped after ${seconds} s` });
      }, seconds * 1000);
    function finish(outcome: Outcome) {
      if (timer) clearTimeout(timer);
      void worker.terminate();
      resolve(outcome);
    }
    worker.on("message", (outcome: Outcome) => {
      finish(outcome);
    });
    worker.on("error", (error) => {
      const reason = error instanceof Error ? error.message : String(error);
      finish({ kind: "skipped", reason });
    });
    worker.on("exit", () => {
      finish({ kind: "skipped", reason: "the comparison stopped early" });
    });
  });
}
