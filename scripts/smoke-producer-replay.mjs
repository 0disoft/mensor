import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { installed } from "./lib/installed-consumer.mjs";
import { checkProducerReplay } from "./lib/check-producer-replay.mjs";
import { approvedProducers } from "../packages/compiler/dist/src/static-policy.js";

const [dir] = process.argv.slice(2);
if (!dir || process.argv.length !== 3) throw new Error("Supply the trusted candidate installation directory.");
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const candidate = await installed(dir);
assert.equal(candidate.cli.cliVersion, version);
await checkProducerReplay(candidate.compiler, version, approvedProducers);
console.log(process.version, version, "installed replay passed for", approvedProducers.join(", "));
