import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export async function installed(dir) {
  const folder = name => path.resolve(dir, "node_modules/@0disoft/mensor-" + name);
  const metadata = async name => JSON.parse(await readFile(path.join(folder(name),"package.json"),"utf8"));
  const load = async name => import(pathToFileURL(path.join(folder(name),(await metadata(name)).exports["."].import)));
  const cli = await load("cli");
  return { compiler: await load("compiler"), runtime: await load("reference-runtime"),
    contract: await load("contract"), cli, bin: path.join(folder("cli"), (await metadata("cli")).bin.mensor) };
}
