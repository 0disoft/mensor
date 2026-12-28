import type { FormInspection } from "@0disoft/mensor-compiler/migration-v1";

export function formatFormInspection(report: FormInspection): string {
  const lines = ["Static HTML forms in " + JSON.stringify(report.source)];
  if (!report.forms.length) lines.push("No static forms found.");
  for (const form of report.forms) {
    const id = form.id === null ? "[missing id]" : JSON.stringify(form.id);
    const issue = form.identity === "duplicate" ? " [duplicate id]" : "";
    const method = form.method === null ? "GET (default)" : JSON.stringify(form.method.toUpperCase());
    const action = form.action === null ? "[current document]" : JSON.stringify(form.action);
    lines.push("", (form.range.start.line + 1) + ":" + (form.range.start.character + 1) +
      "  " + id + issue + "  " + method + " → " + action);
    if (!form.controls.length) lines.push("  No named fields or unsupported controls.");
    for (const field of form.controls) {
      const label = field.name === null ? "[unnamed]" : JSON.stringify(field.name);
      const detail = field.unsupported ? "unsupported: " + field.unsupported : field.multiplicity;
      lines.push("  " + (field.range.start.line + 1) + ":" + (field.range.start.character + 1) +
        "  " + label + "  " + detail);
    }
  }
  return lines.join("\n") + "\n";
}
