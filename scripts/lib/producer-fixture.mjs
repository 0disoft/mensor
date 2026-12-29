import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createPerformanceProject } from "./performance-projects.mjs";

export async function producerFixture(root) {
  await createPerformanceProject(root, { features: 1, actions: 1, modules: 1 });
  const file = path.join(root, "src/features/feature000/feature.mensor.jsonc");
  const source = JSON.parse(await readFile(file, "utf8"));
  source.version = 2;
  source.actions[0].persistentId = "act_consumer0";
  source.actions[0].form.documentPath = "/page0";
  const action = source.actions[0];
  const html = '<form id="' + action.form.id + '" method="post" action="' + action.route.path + '">' +
    '<input type="hidden" name="count" value="1"><input type="hidden" name="title" value="x">' +
    '<input type="checkbox" name="done" value="on"></form>';
  await writeFile(path.join(path.dirname(file), action.form.template), html);
  await writeFile(file, JSON.stringify(source));
}
