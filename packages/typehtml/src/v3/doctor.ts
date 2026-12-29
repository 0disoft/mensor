import { inspectControls, type HtmlIssue } from '../v2/doctor.ts';
import { resolveField } from '../v2/decode.ts';
import { fieldIndex, type Graph } from './graph.ts';

function reason(kind: string) {
  switch (kind) {
    case 'TARGET_MISMATCH': return 'Check the form URL, method and encoding against the action.';
    case 'NO_ACTION': return 'No form targets a recognized action.';
    case 'DUPLICATE_KEY': return 'Multiple controls submit the same scalar value.';
    case 'MISSING': return 'A required control is missing.';
    case 'ROW_KEY': return 'Add the hidden identity control for this row.';
    case 'PATCH_BUSINESS_FIELD': return 'Submit changes in the patch instead of individual controls.';
    case 'FILE_REQUIRED': return 'The file control must require a selection.';
    case 'FILE_MULTIPLE': return 'The field accepts only one file.';
    case 'TOO_MANY_VALUES': return 'The controls can submit more values than allowed.';
    case 'INTEGER_MAX': return 'The browser can accept integers above the maximum.';
    case 'INTEGER_MIN': return 'The browser can accept integers below the minimum.';
    default: return kind;
  }
}

export async function explainHtml(graph: Graph, html: string) {
  const fields = fieldIndex(graph);
  const warnings: HtmlIssue[] = [];
  const errors: HtmlIssue[] = [];
  const report = await inspectControls(graph.wire, html, issue => {
    (issue.severity === 'warning' ? warnings : errors).push(issue);
  });
  const diagnostics = [...warnings, ...errors].map(({ code, kind, severity, actionId, name, location }) => {
    const plan = actionId && graph.plans[actionId];
    const resolved = plan && name ? resolveField(plan.fields, name) : undefined;
    const leaf = resolved?.address.at(-1);
    const id = leaf && 'field' in leaf ? leaf.field : undefined;
    const field = id ? fields.get(id) : undefined;
    const message = kind === 'CONTROL'
      ? field ? 'The control type does not match the field.' : 'The control name is unknown to this action.'
      : reason(kind);
    const context = [
      actionId && 'action ' + actionId,
      name && 'control ' + JSON.stringify(name),
      field && 'field ' + field.owner + '/' + id + ' (' + field.name + ')',
    ].filter(Boolean);
    return {
      code, kind, severity, actionId, name,
      ...(field && { fieldId: id, owner: field.owner, alias: field.name }),
      ...(location && { source: { line: location.line, column: location.column } }),
      scope: location && field && kind !== 'ROW_KEY' ? 'control' : 'document',
      message: context.length ? message + ' [' + context.join(', ') + ']' : message,
    };
  });
  return { ...report, diagnostics };
}
