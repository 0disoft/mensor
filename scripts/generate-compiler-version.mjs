import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../packages/compiler/", import.meta.url);
const { version } = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/u.test(version)) {
  throw new Error("Compiler package must declare a semantic version.");
}
const file = new URL("src/producer-version.generated.ts", root);
const content = 'export const defaultProducerVersion = ' + JSON.stringify(version) + ';\n';
const previous = await readFile(file, "utf8").catch(error => {
  if (error.code !== "ENOENT") throw error;
});
if (previous !== content) await writeFile(file, content);
