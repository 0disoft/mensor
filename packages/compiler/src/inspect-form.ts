import type { SourceRange } from "@0disoft/mensor-contract";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
import { extractStaticHtmlFormDocument } from "./html-forms.js";
import { InputFailure } from "./paths.js";
import type { CheckProjectFailure } from "./types.js";

export interface FormInspection {
  readonly schemaVersion: 1;
  readonly source: string;
  readonly forms: readonly {
    readonly id: string | null;
    readonly identity: "missing" | "duplicate" | "unique";
    readonly method: string | null;
    readonly action: string | null;
    readonly range: SourceRange;
    readonly controls: readonly {
      readonly name: string | null;
      readonly multiplicity: "mutually-exclusive" | "repeated" | "scalar" | null;
      readonly unsupported: string | null;
      readonly range: SourceRange;
    }[];
  }[];
}

export type FormInspectionResult = { readonly ok: true; readonly report: FormInspection } | CheckProjectFailure;

function actionPath(action: string): string {
  // URL parsing removes leading C0 controls and embedded ASCII tabs and newlines.
  const path = action.replace(/^[\u0000-\u0020]+/u, "").replace(/[\t\r\n]/gu, "").trim().split(/[?#]/u, 1)[0] ?? "";
  // Never print credentials or payloads embedded in non-local targets.
  if (/^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/iu.test(path)) return "[external]";
  return path || "[current document]";
}

export async function inspectForm(options: { readonly root: string; readonly source: string }): Promise<FormInspectionResult> {
  try {
    const root = await assertProjectRoot(options.root);
    const source = options.source;
    const html = await readProjectFile(root, source, 1_048_576);
    const document = extractStaticHtmlFormDocument(source, html);
    const counts = new Map<string, number>();
    for (const { identity } of document.forms) {
      if (identity.state === "known") counts.set(identity.value, (counts.get(identity.value) ?? 0) + 1);
    }
    const forms: FormInspection["forms"] = document.forms.map(form => {
      const id = form.identity.state === "known" ? form.identity.value : null;
      return {
        id,
        identity: id === null ? "missing" : counts.get(id) === 1 ? "unique" : "duplicate",
        method: form.method.state === "known" ? form.method.value : null,
        action: form.action.state === "known" ? actionPath(form.action.value) : null,
        range: form.range,
        controls: form.controls.flatMap(control => {
          const name = control.name.state === "known" ? control.name.value : null;
          const state = control.successful;
          const unsupported = state.state === "unsupported" ? state.reason : null;
          if (!unsupported && (!name || state.state !== "known" || !state.value)) return [];
          return [{
            name,
            multiplicity: !unsupported && control.multiplicity.state === "known" ? control.multiplicity.value : null,
            unsupported,
            range: control.range,
          }];
        }),
      };
    });
    return { ok: true, report: { schemaVersion: 1, source, forms } };
  } catch (error) {
    if (error instanceof InputFailure) return { ok: false, failure: {
      kind: error.kind, code: error.code, message: error.message,
      ...(error.file === undefined ? {} : { file: error.file }),
    } };
    return { ok: false, failure: { kind: "internal", code: "inspect_form.failed", message: "Cannot inspect static HTML forms." } };
  }
}
