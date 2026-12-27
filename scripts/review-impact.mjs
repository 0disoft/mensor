import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { indexProjectImpact, traceImpact } from "../packages/compiler/dist/src/index.js";

console.log("## Form impact review\n");
console.log("Advisory static analysis. The full check and comparison still run.\n");
for (const name of ["tiny-tasks", "hono-static-tasks", "node-static-rsvp"]) {
  console.log("### " + name + "\n");
  try {
    const root = fileURLToPath(new URL("../fixtures/valid/" + name + "/", import.meta.url));
    const current = await indexProjectImpact({ root });
    if (!current.ok) throw new Error(current.failure.code);
    const baseline = await readFile(new URL("./impact-baselines/" + name + ".json", import.meta.url), "utf8");
    const result = traceImpact(baseline, JSON.stringify(current.index));
    if (!result.ok) throw new Error("Impact indexes cannot be compared.");
    const report = result.value;
    console.log(report.summary.affected + " affected actions, " + report.summary.unknown +
      " uncertain. Current check " + report.currentStatus + ".\n");
    for (const item of report.affected) {
      // Keep application-controlled strings inside indented, single-line code blocks.
      console.log("    " + JSON.stringify(item.reasons));
      for (const revision of ["before", "after"]) {
        const side = item[revision];
        if (!side) continue;
        const trace = side.chain.map(s => s.file + "#" + s.name + ":" + (s.range.start.line + 1));
        if (side.registration) trace.push(side.registration.file + ":" + (side.registration.range.start.line + 1));
        trace.push(side.path, side.key, side.form.file + "#" + side.formId + ":" + (side.form.range.start.line + 1));
        console.log("    " + revision + " " + side.certainty + " " + JSON.stringify(trace));
      }
      console.log("");
    }
  } catch (error) {
    console.log("Impact unavailable. Review this project manually.\n");
    console.error(name + ": " + error.message);
    process.exitCode = 1;
  }
}
