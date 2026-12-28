import { registerHooks } from "node:module";
import { installed } from "./lib/installed-consumer.mjs";
import assert from "node:assert/strict";

const [installation, root, context, mode] = process.argv.slice(2);
assert.ok(["write", "read"].includes(mode), "Pass installation, fixture directory, context and write or read.");
const samples = [];
globalThis.samplePack = (phase, bytes) => {
  const { heapUsed, external, rss } = process.memoryUsage();
  samples.push({ phase, bytes, heapUsed, external, rss, peakKiB: process.resourceUsage().maxRSS });
};
// Probe only the pinned 2.11 distribution. Keep sampling out of timed workers.
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith("/packed-review.js")) return result;
    let code = Buffer.from(result.source).toString("utf8");
    for (const [needle, phase, size] of [
      ["const header = {", "producer records", "releases.reduce((n,s)=>n+Buffer.byteLength(s),0)"],
      ["await unpack(root, text);", "producer joined", "Buffer.byteLength(text)"],
      ["const lines = text.split", "transport", "Buffer.byteLength(text)"],
      ["const header = object", "split", "Buffer.byteLength(lines[0])"],
      ["const result = await reviewInputs", "header indexed"],
      ["const row = object(record", "body start", "Buffer.byteLength(lines[0])"],
      ["const revision = assemble", "body parsed"],
      ["return revision;", "reassembled"],
      ["return result;", "reviewed"]
    ]) {
      assert.ok(code.includes(needle), needle);
      code = code.replace(needle, 'globalThis.samplePack("' + phase + '",' + size + '); ' + needle);
    }
    return { ...result, source: code };
  }
});
const { compiler, cli } = await installed(installation);
assert.equal(cli.cliVersion, "2.11.0");
globalThis.samplePack("start");
if (mode === "write") await compiler.packReview(root, context, context + ".profile");
else await compiler.preparePackedReview(root, context + ".profile");
console.log(JSON.stringify(samples));
