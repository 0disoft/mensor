import assert from "node:assert/strict";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";

const [base, shape, ...dirs] = process.argv.slice(2);
const root = path.join(base, shape);
const apps = await Promise.all(dirs.map(installed));
assert.deepEqual(apps.map(a => a.cli.cliVersion), ["2.4.0", "2.11.0", "2.12.0"]);
for (const n of [1, 5]) {
  for (let repeats = 0; repeats <= n; repeats++) {
    const file = n + "-" + repeats + ".json";
    const output = file + ".pack";
    const result = await apps[2].compiler.packReview(root, file, output);
    const bytes = await readFile(path.join(root, output));
    for (const { compiler, cli } of apps.slice(0, 2)) {
      const other = output + "." + cli.cliVersion;
      const prior = await compiler.packReview(root, file, other);
      try {
        assert.deepEqual(result, prior);
        assert.ok(bytes.equals(await readFile(path.join(root, other))), "Pack bytes differ for " + file);
      } finally {
        await unlink(path.join(root, other));
      }
    }
    console.log(shape, file, result.bytes, result.digest);
  }
}
