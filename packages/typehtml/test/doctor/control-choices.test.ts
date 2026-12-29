import { expect, test } from 'bun:test';
import { FormControlChoices } from '../../src/doctor/control-choices.ts';
import { collectFormEntriesWithChoices } from '../../src/doctor/flat-controls.ts';
import { collectFormEntries, findSubmitters, parseHtmlDocument, resolveEffectiveTarget } from '../../src/doctor/html.ts';
import { collectRichFormControls } from '../../src/doctor/rich-controls.ts';

test('shared choice facts keep each activation and redaction policy independent', () => {
  const [form] = parseHtmlDocument(`<form method="post" action="/save">
    <select name="color" required><option value=""></option><option> Blue </option></select>
    <select name="sizes" multiple required>
      <optgroup disabled><option value="hidden" selected>Hidden</option></optgroup>
      <option value="small">Small</option>
    </select>
    <input type="radio" name="delivery" value="fast" required>
    <input type="radio" name="delivery" value="slow" checked disabled>
    <button name="intent" value="save">Save</button>
    <button name="intent" value="preview" formaction="/preview" formnovalidate>Preview</button>
  </form>`, 'https://example.test/edit').forms;
  const shared = new FormControlChoices(form!.controls);
  for (const submitter of findSubmitters(form!)) {
    const { target } = resolveEffectiveTarget(form!, submitter);
    const skipValidation = target!.skipValidation;
    expect(collectFormEntriesWithChoices(form!, submitter, skipValidation, shared))
      .toEqual(collectFormEntries(form!, submitter, skipValidation));
    for (const redacted of [false, true]) {
      const result = collectRichFormControls(form!, submitter, skipValidation, redacted, shared);
      expect(result).toEqual(collectRichFormControls(form!, submitter, skipValidation, redacted));
      expect(result.fields.get('color')?.choices.map(({ value }) => value)).toEqual(skipValidation ? ['', 'Blue'] : ['Blue']);
      expect(result.fields.get('color')?.minimum).toBe(redacted ? 0 : 1);
      expect(result.fields.get('sizes')?.choices.map(({ value }) => value)).toEqual(['small']);
      expect(result.fields.get('delivery')?.minimum).toBe(0);
      expect(result.fields.get('intent')?.choices.map(({ value }) => value)).toEqual([skipValidation ? 'preview' : 'save']);
    }
  }
});
