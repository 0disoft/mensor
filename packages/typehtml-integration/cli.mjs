#!/usr/bin/env node
import { defineForm } from "@0disoft/typehtml/v4";
import { readArtifact } from "@0disoft/mensor-compiler";
import { createLink, inspectProject, strictData } from "./dist/index.js";

const [command,root,file,artifact,...extra] = process.argv.slice(2);
if (!root || !file || extra.length || !(command==="link" && !artifact || command==="check" && artifact)) {
  console.error("Usage: mensor-typehtml link ROOT INPUT.json | check ROOT INPUT.json LINK.json");
  process.exitCode=3;
} else {
  try {
    const input = strictData(await readArtifact(root,file));
    if (!input || input.format!=="mensor-typehtml-input/1" ||
        Object.keys(input).sort().join(",")!=="build,definition,format,mapping") throw new Error("Invalid request");
    const {build,mapping,definition} = input;
    const graph = await defineForm(definition);
    const result = command==="link" ? createLink(graph,build,mapping)
      : await inspectProject({root,graph,build,mapping,artifact:await readArtifact(root,artifact)});
    console.log(JSON.stringify(result,null,2));
    process.exitCode = command==="link" ? (result.actions.some(a=>a.reasons.length) ? 2 : 0)
      : result.status==="checked" ? 0 : result.status==="blocked" ? 1 : 2;
  } catch {
    console.error("Invalid input or analysis failed. Check the project, definition, build, IDs and generated link.");
    process.exitCode=3;
  }
}
